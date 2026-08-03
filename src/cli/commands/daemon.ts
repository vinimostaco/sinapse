import { DaemonClient } from "../../daemon/client.js";
import { readLog, LOG_PATH } from "../../daemon/log.js";
import { isDaemonRunning } from "../../daemon/socket.js";
import {
  installLaunchAgent,
  installSystemdUnit,
  launchdAvailable,
  spawnDetachedDaemon,
  systemdAvailable,
  UNIT_NAME,
} from "../../daemon/supervisor.js";
import type { DaemonStatus } from "../../daemon/protocol.js";

async function withClient<T>(fn: (client: DaemonClient) => Promise<T>): Promise<T | null> {
  if (!(await isDaemonRunning())) {
    console.error("Daemon nao esta rodando. Inicie com `sinapse daemon start`.");
    process.exitCode = 1;
    return null;
  }
  const client = new DaemonClient();
  await client.connect();
  try {
    return await fn(client);
  } finally {
    client.close();
  }
}

async function waitForDaemon(timeoutMs = 10_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isDaemonRunning()) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

export async function daemonStart(): Promise<void> {
  if (await isDaemonRunning()) {
    console.log("Daemon ja esta rodando.");
    return;
  }
  const pid = await spawnDetachedDaemon();
  if (await waitForDaemon()) {
    console.log(`Daemon iniciado (pid ${pid}).`);
    return;
  }
  console.error(`Daemon nao respondeu a tempo. Verifique os logs: ${LOG_PATH}`);
  process.exitCode = 1;
}

export async function daemonStop(): Promise<void> {
  await withClient(async (client) => {
    console.log(await client.shutdown());
  });
}

function formatStatus(status: DaemonStatus): string {
  const lines: string[] = [];
  lines.push(`pid ${status.pid} · iniciado em ${status.startedAt}${status.paused ? " · PAUSADO" : ""}`);
  lines.push(`vault: ${status.vaultPath}`);
  lines.push(`motor de IA: ${status.aiEngineId}`);
  lines.push(`chamadas na ultima hora: ${status.rateLimit.used}/${status.rateLimit.max}`);
  lines.push(`fila: ${status.queue.pending.length} pendente(s), ${status.queue.running.length} em execucao`);
  if (status.conflicts > 0) {
    lines.push(`conflitos aguardando revisao: ${status.conflicts} (rode \`sinapse review\`)`);
  }
  lines.push("");
  lines.push("projetos:");
  for (const p of status.projects) {
    const flags = p.polling ? " [polling]" : "";
    const detail = p.lastError ? `erro: ${p.lastError}` : (p.lastResult ?? "aguardando");
    lines.push(`  ${p.name}${flags} — ${detail}`);
  }
  return lines.join("\n");
}

export async function daemonStatus(): Promise<void> {
  await withClient(async (client) => {
    console.log(formatStatus(await client.status()));
  });
}

export async function daemonScan(projectId?: string): Promise<void> {
  await withClient(async (client) => {
    console.log(await client.scan(projectId));
  });
}

export async function daemonPause(): Promise<void> {
  await withClient(async (client) => console.log(await client.pause()));
}

export async function daemonResume(): Promise<void> {
  await withClient(async (client) => console.log(await client.resume()));
}

export function daemonLogs(lines = 50): void {
  console.log(readLog(lines));
}

export async function daemonInstall(): Promise<void> {
  if (launchdAvailable()) {
    try {
      const plistPath = await installLaunchAgent();
      console.log(`LaunchAgent instalado em ${plistPath} e habilitado no login da sessao.`);
      console.log("launchctl bootstrap tambem inicia o job agora, entao o daemon ja deve estar rodando.");
      console.log(
        "Nao verificado em maquina macOS real nesta sessao: se `daemon status` nao mostrar o daemon " +
          "rodando, use `sinapse daemon start` manualmente e reporte o problema.",
      );
    } catch (err) {
      console.error(`Falha ao instalar o LaunchAgent: ${(err as Error).message}`);
      console.log("Use `sinapse daemon start` para rodar em background sem launchd.");
      process.exitCode = 1;
    }
    return;
  }

  if (!(await systemdAvailable())) {
    console.log("systemd --user nao disponivel nesta maquina.");
    console.log("Use `sinapse daemon start` para rodar em background sem systemd,");
    console.log("ou adicione esse comando ao autostart da sua sessao.");
    return;
  }
  const unitPath = await installSystemdUnit();
  console.log(`Unit instalada em ${unitPath} e habilitada no boot da sessao.`);
  console.log(`Inicie agora com: systemctl --user start ${UNIT_NAME}`);
}
