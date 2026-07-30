import React, { useEffect, useState } from "react";
import { Box, Text, useApp, useInput } from "ink";
import { Header } from "./components/Header.js";
import { Panel } from "./components/Panel.js";
import { HelpBar } from "./components/HelpBar.js";
import { StatusDot } from "./components/StatusDot.js";
import { ACCENT, COLORS } from "./theme.js";
import { DaemonClient } from "../daemon/client.js";
import type { DaemonEvent, DaemonStatus } from "../daemon/protocol.js";

const MAX_FEED = 12;

const DASHBOARD_KEYS = [
  { key: "s", label: "escanear agora" },
  { key: "p", label: "pausar/retomar" },
  { key: "q", label: "sair" },
];

function projectDotColor(p: DaemonStatus["projects"][number], running: boolean): string {
  if (p.lastError) return COLORS.error;
  if (running) return ACCENT;
  if (p.lastResult?.includes("conflict")) return COLORS.warn;
  if (p.lastResult) return COLORS.ok;
  return COLORS.dim;
}

export function DashboardApp(): React.ReactElement {
  const { exit } = useApp();
  const [status, setStatus] = useState<DaemonStatus | null>(null);
  const [feed, setFeed] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [client] = useState(() => new DaemonClient());

  useEffect(() => {
    let cancelled = false;
    let timer: NodeJS.Timeout;

    const push = (line: string) =>
      setFeed((prev) => [...prev.slice(-(MAX_FEED - 1)), `${new Date().toLocaleTimeString()} ${line}`]);

    const describe = (event: DaemonEvent): string | null => {
      if (event.kind === "watch") return `alteracao em ${event.changedPath}`;
      if (event.kind === "log") return event.message;
      switch (event.type) {
        case "enqueued":
          return `enfileirado (${event.reason})`;
        case "started":
          return "analisando...";
        case "finished":
          return `concluido: ${event.detail}`;
        case "failed":
          return `falhou: ${event.error}${event.willRetry ? " (vai tentar de novo)" : ""}`;
        case "throttled":
          return `limite de chamadas atingido, aguardando ${Math.round(event.msUntilNextSlot / 1000)}s`;
      }
    };

    const refresh = async () => {
      try {
        const next = await client.status();
        if (!cancelled) setStatus(next);
      } catch (err) {
        if (!cancelled) setError((err as Error).message);
      }
    };

    client
      .connect()
      .then(async () => {
        await client.subscribe((event) => {
          const line = describe(event);
          if (line) push(line);
          void refresh();
        });
        await refresh();
        // The component may already have unmounted while this async chain was
        // in flight; installing the interval then would outlive the cleanup and
        // keep the process alive with no UI.
        if (cancelled) return;
        timer = setInterval(refresh, 3000);
      })
      .catch((err) => {
        if (!cancelled) setError(`${(err as Error).message} — o daemon esta rodando?`);
      });

    return () => {
      cancelled = true;
      clearInterval(timer);
      client.close();
    };
  }, [client]);

  useInput((input, key) => {
    if (input === "q" || key.escape) {
      client.close();
      exit();
    }
    if (input === "s") void client.scan().catch(() => {});
    if (input === "p") void (status?.paused ? client.resume() : client.pause()).catch(() => {});
  });

  const subtitle = status
    ? `pid ${status.pid} · ${status.paused ? "pausado" : "ativo"} · vault ${status.vaultPath}`
    : undefined;

  return (
    <Box flexDirection="column">
      <Header subtitle={subtitle} />
      {error ? (
        <Panel title="Erro" color="red">
          <Text color="red">{error}</Text>
        </Panel>
      ) : null}
      {!status && !error ? (
        <Panel title="Dashboard">
          <Text color={ACCENT}>Conectando ao daemon...</Text>
        </Panel>
      ) : null}

      {status ? (
        <Box flexDirection="column">
          <Panel title="Estado">
            <Box flexDirection="row">
              <Box flexDirection="column" flexBasis="50%" flexGrow={1}>
                <Text>
                  <Text dimColor>motor      </Text>
                  {status.aiEngineId}
                </Text>
                <Text>
                  <Text dimColor>chamadas/h </Text>
                  {status.rateLimit.used}/{status.rateLimit.max}
                </Text>
              </Box>
              <Box flexDirection="column" flexBasis="50%" flexGrow={1}>
                <Text>
                  <Text dimColor>fila       </Text>
                  {status.queue.pending.length} pendente(s)
                </Text>
                <Text>
                  <Text dimColor>rodando    </Text>
                  {status.queue.running.length}
                </Text>
              </Box>
            </Box>
            {status.conflicts > 0 ? (
              <Box marginTop={1}>
                <Text color="yellow">
                  {status.conflicts} conflito(s) aguardando revisao — rode `sinapse review`
                </Text>
              </Box>
            ) : null}
          </Panel>

          <Box flexDirection="row" marginTop={1}>
            <Box flexBasis="55%" flexGrow={1} marginRight={1}>
              <Panel title="Projetos">
                <Box flexDirection="column">
                  {status.projects.map((p) => {
                    const running = status.queue.running.includes(p.id);
                    return (
                      <Text key={p.id}>
                        <StatusDot color={projectDotColor(p, running)} /> {p.name}
                        {p.polling ? <Text dimColor> [polling]</Text> : null}
                        {"  "}
                        {p.lastError ? (
                          <Text color="red">{p.lastError}</Text>
                        ) : (
                          <Text dimColor>{running ? "analisando..." : (p.lastResult ?? "aguardando")}</Text>
                        )}
                      </Text>
                    );
                  })}
                </Box>
              </Panel>
            </Box>

            <Box flexBasis="45%" flexGrow={1}>
              <Panel title="Atividade">
                <Box flexDirection="column">
                  {feed.length === 0 ? (
                    <Text dimColor>(sem eventos ainda)</Text>
                  ) : (
                    feed.map((line, i) => (
                      <Text key={i} dimColor>
                        {line}
                      </Text>
                    ))
                  )}
                </Box>
              </Panel>
            </Box>
          </Box>

          <Box marginTop={1}>
            <HelpBar keys={DASHBOARD_KEYS} />
          </Box>
        </Box>
      ) : null}
    </Box>
  );
}
