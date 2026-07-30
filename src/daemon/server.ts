import fs from "node:fs/promises";
import net from "node:net";
import { resolveEngineAdapter } from "../adapters/registry.js";
import { analyzeProject } from "../core/analyzeProject.js";
import { ensureSinapseHome, loadConfig, loadProjects, saveProjects } from "../core/config.js";
import { DAEMON_PID_PATH, DAEMON_SOCKET_PATH } from "../core/paths.js";
import { DAEMON_DEFAULTS, type ProjectRecord } from "../core/types.js";
import { listConflicts } from "../vault/review.js";
import { ObsidianVaultBackend } from "../vault/obsidian.js";
import { log } from "./log.js";
import {
  createLineReader,
  encodeMessage,
  type DaemonEvent,
  type DaemonRequest,
  type DaemonStatus,
} from "./protocol.js";
import { ScanQueue } from "./queue.js";
import { RateLimiter } from "./rateLimiter.js";
import { clearStaleSocket, isDaemonRunning } from "./socket.js";
import { ProjectWatcher, needsPolling } from "./watcher.js";

const DRAIN_TIMEOUT_MS = 30_000;
const ANALYSIS_TIMEOUT_MS = 5 * 60_000;

interface ProjectRuntime {
  record: ProjectRecord;
  lastResult: string | null;
  lastError: string | null;
}

export async function runDaemon(): Promise<void> {
  if (await isDaemonRunning()) {
    console.error("Daemon ja esta rodando. Use `sinapse daemon status`.");
    process.exitCode = 1;
    return;
  }
  await clearStaleSocket();
  await ensureSinapseHome();

  const config = await loadConfig();
  if (!config) throw new Error("Nenhuma configuracao encontrada. Rode `sinapse` primeiro.");

  const adapter = resolveEngineAdapter(config.aiEngine);
  if (!adapter) throw new Error(`Motor de IA '${config.aiEngine.adapterId}' nao encontrado.`);

  const projects = await loadProjects();
  if (projects.length === 0) throw new Error("Nenhum projeto habilitado.");

  const vault = new ObsidianVaultBackend(config.vault.path);
  await vault.init();

  const runtimes = new Map<string, ProjectRuntime>(
    projects.map((p) => [p.id, { record: p, lastResult: null, lastError: null }]),
  );

  // Consent is per-project and opt-in (spec.md) — the daemon only watches and
  // enqueues work for projects the user explicitly agreed to send to the AI
  // engine. Unconsented projects still show up in status, so their pending
  // consent is visible rather than silently doing nothing.
  const consentedProjects = projects.filter((p) => p.consented);
  const unconsentedCount = projects.length - consentedProjects.length;
  if (unconsentedCount > 0) {
    log(
      "info",
      `${unconsentedCount} projeto(s) sem consentimento nao serao observados — rode \`sinapse projects consent\`.`,
    );
  }

  const startedAt = new Date().toISOString();
  const subscribers = new Set<net.Socket>();

  const emit = (event: DaemonEvent): void => {
    const payload = encodeMessage({ event });
    for (const sub of subscribers) sub.write(payload);
  };

  const rateLimiter = new RateLimiter(
    config.daemon?.maxInvocationsPerHour ?? DAEMON_DEFAULTS.maxInvocationsPerHour,
  );

  const queue = new ScanQueue({
    concurrency: config.concurrency || 1,
    debounceMs: config.daemon?.debounceMs ?? DAEMON_DEFAULTS.debounceMs,
    rateLimiter,
    onEvent: (event) => {
      emit({ kind: "queue", ...event });
      if (event.type === "failed") log("error", `${event.projectId}: ${event.error}`);
    },
    process: async (item) => {
      const runtime = runtimes.get(item.projectId);
      if (!runtime) return "projeto desconhecido";
      if (!runtime.record.consented) {
        // Defense in depth: the watcher already excludes unconsented projects,
        // but nothing here should ever reach the AI engine for one regardless of
        // how the item was enqueued.
        return "sem consentimento — pulado";
      }

      try {
        const outcome = await analyzeProject({
          project: runtime.record,
          adapter,
          vault,
          reconcileStrategy: config.reconcileStrategy,
          force: item.reason === "manual",
          timeoutMs: ANALYSIS_TIMEOUT_MS,
        });

        const detail =
          outcome.kind === "skipped"
            ? `sem mudancas (${outcome.reason})`
            : `${outcome.status}${outcome.wrote ? " (atualizado)" : ""}` +
              ` · ${outcome.modulesAnalyzed}/${outcome.modulesTotal} modulo(s)` +
              (outcome.sourceTruncated ? " · fingerprint truncado" : "");

        runtime.lastResult = detail;
        runtime.lastError = null;
        if (outcome.kind === "written") {
          runtime.record.lastFullScan = new Date().toISOString();
          await saveProjects([...runtimes.values()].map((r) => r.record));
        }
        log("info", `${runtime.record.name}: ${detail}`);
        return detail;
      } catch (err) {
        runtime.lastError = (err as Error).message;
        throw err;
      }
    },
  });

  const restored = await queue.restore();
  if (restored > 0) log("info", `${restored} item(ns) restaurados da fila`);

  const watcher = new ProjectWatcher({
    projects: consentedProjects,
    vaultPath: config.vault.path,
    onChange: (projectId, changedPath) => {
      queue.enqueue(projectId, "watch", changedPath);
      emit({ kind: "watch", projectId, changedPath });
    },
    onError: (err) => log("error", `watcher: ${err.message}`),
  });

  const { watched, polling } = await watcher.start();
  log("info", `observando ${watched} projeto(s)` + (polling.length ? `; polling: ${polling.join(", ")}` : ""));

  const ticker = setInterval(() => {
    void queue.tick().catch((err) => log("error", `tick: ${(err as Error).message}`));
  }, DAEMON_DEFAULTS.tickIntervalMs);

  const buildStatus = async (): Promise<DaemonStatus> => {
    const snapshot = queue.snapshot();
    const conflicts = await listConflicts(config.vault.path).catch(() => []);
    return {
      pid: process.pid,
      startedAt,
      paused: snapshot.paused,
      vaultPath: config.vault.path,
      aiEngineId: adapter.id,
      projects: [...runtimes.values()].map((r) => ({
        id: r.record.id,
        name: r.record.name,
        path: r.record.path,
        polling: needsPolling(r.record.path),
        lastResult: r.lastResult,
        lastError: r.lastError,
      })),
      queue: { pending: snapshot.pending, running: snapshot.running },
      rateLimit: rateLimiter.usage(),
      conflicts: conflicts.length,
    };
  };

  let shuttingDown = false;
  const shutdown = async (reason: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    log("info", `encerrando (${reason})`);
    clearInterval(ticker);
    await watcher.stop();
    queue.pause();

    // Drain before releasing the socket and pid file. Those two files are how
    // `daemon start` decides a daemon is already running, so publishing "gone"
    // while an analysis is still writing to the vault invites a second daemon
    // to start and race the first one on the same note.
    const drainDeadline = Date.now() + DRAIN_TIMEOUT_MS;
    while (queue.snapshot().running.length > 0 && Date.now() < drainDeadline) {
      await new Promise((r) => setTimeout(r, 200));
    }
    const stillRunning = queue.snapshot().running;
    if (stillRunning.length > 0) {
      log("warn", `encerrando com ${stillRunning.length} analise(s) ainda em andamento`);
    }

    server.close();
    for (const sub of subscribers) sub.destroy();
    await fs.unlink(DAEMON_SOCKET_PATH).catch(() => {});
    await fs.unlink(DAEMON_PID_PATH).catch(() => {});
  };

  const server = net.createServer((socket) => {
    const feed = createLineReader((line) => {
      // The reader discards the returned promise, so any throw in here would
      // surface as an unhandled rejection and take the whole daemon down —
      // `null\n` alone was enough. Contain every failure to its own request.
      void handleLine(line).catch((err) => {
        log("error", `ipc: ${(err as Error).message}`);
      });
    });

    const handleLine = async (line: string): Promise<void> => {
      let req: DaemonRequest;
      try {
        const parsed: unknown = JSON.parse(line);
        if (!parsed || typeof parsed !== "object" || typeof (parsed as DaemonRequest).method !== "string") {
          socket.write(encodeMessage({ id: 0, ok: false, error: "requisicao invalida" }));
          return;
        }
        req = parsed as DaemonRequest;
      } catch {
        socket.write(encodeMessage({ id: 0, ok: false, error: "JSON invalido" }));
        return;
      }

      const reply = (result: unknown) => socket.write(encodeMessage({ id: req.id, ok: true, result }));

      switch (req.method) {
        case "ping":
          reply("pong");
          break;
        case "status":
          reply(await buildStatus());
          break;
        case "pause":
          queue.pause();
          reply("pausado");
          break;
        case "resume":
          queue.resume();
          reply("retomado");
          break;
        case "scan": {
          const candidates = req.params?.projectId
            ? [req.params.projectId].filter((id) => runtimes.has(id))
            : [...runtimes.keys()];
          const targets = candidates.filter((id) => runtimes.get(id)?.record.consented);
          const skipped = candidates.length - targets.length;
          for (const id of targets) queue.enqueue(id, "manual");
          reply(
            `${targets.length} projeto(s) enfileirado(s)` +
              (skipped > 0 ? ` (${skipped} sem consentimento, pulado(s))` : ""),
          );
          break;
        }
        case "subscribe":
          subscribers.add(socket);
          reply("inscrito");
          break;
        case "shutdown":
          reply("encerrando");
          setTimeout(() => void shutdown("comando").then(() => process.exit(0)), 50);
          break;
        default:
          socket.write(encodeMessage({ id: (req as { id: number }).id, ok: false, error: "metodo desconhecido" }));
      }
    };

    socket.setEncoding("utf8");
    socket.on("data", feed);
    socket.on("close", () => subscribers.delete(socket));
    socket.on("error", () => subscribers.delete(socket));
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(DAEMON_SOCKET_PATH, resolve);
  });
  // Single-user local tool: file permissions are the whole access-control story.
  await fs.chmod(DAEMON_SOCKET_PATH, 0o600);
  await fs.writeFile(DAEMON_PID_PATH, String(process.pid), "utf8");

  log("info", `daemon iniciado (pid ${process.pid}) em ${DAEMON_SOCKET_PATH}`);

  for (const p of consentedProjects) queue.enqueue(p.id, "startup");

  process.on("SIGINT", () => void shutdown("SIGINT").then(() => process.exit(0)));
  process.on("SIGTERM", () => void shutdown("SIGTERM").then(() => process.exit(0)));
}
