import React, { useEffect, useState } from "react";
import { Box, Text, useApp, useInput } from "ink";
import { Header } from "./components/Header.js";
import { DaemonClient } from "../daemon/client.js";
import type { DaemonEvent, DaemonStatus } from "../daemon/protocol.js";

const MAX_FEED = 12;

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

  return (
    <Box flexDirection="column">
      <Header />
      {error ? <Text color="red">Erro: {error}</Text> : null}
      {!status && !error ? <Text color="cyan">Conectando ao daemon...</Text> : null}

      {status ? (
        <Box flexDirection="column">
          <Text>
            pid {status.pid} · motor {status.aiEngineId} ·{" "}
            {status.paused ? <Text color="yellow">PAUSADO</Text> : <Text color="green">ativo</Text>}
          </Text>
          <Text dimColor>vault: {status.vaultPath}</Text>
          <Text>
            chamadas na ultima hora: {status.rateLimit.used}/{status.rateLimit.max} · fila:{" "}
            {status.queue.pending.length} pendente(s), {status.queue.running.length} rodando
          </Text>
          {status.conflicts > 0 ? (
            <Text color="yellow">
              {status.conflicts} conflito(s) aguardando revisao — rode `sinapse review`
            </Text>
          ) : null}

          <Box marginTop={1} flexDirection="column">
            <Text bold>Projetos</Text>
            {status.projects.map((p) => (
              <Text key={p.id}>
                {status.queue.running.includes(p.id) ? "▸ " : "  "}
                {p.name}
                {p.polling ? " [polling]" : ""} —{" "}
                {p.lastError ? (
                  <Text color="red">{p.lastError}</Text>
                ) : (
                  <Text dimColor>{p.lastResult ?? "aguardando"}</Text>
                )}
              </Text>
            ))}
          </Box>

          <Box marginTop={1} flexDirection="column">
            <Text bold>Atividade</Text>
            {feed.length === 0 ? (
              <Text dimColor>  (sem eventos ainda)</Text>
            ) : (
              feed.map((line, i) => (
                <Text key={i} dimColor>
                  {"  "}
                  {line}
                </Text>
              ))
            )}
          </Box>

          <Box marginTop={1}>
            <Text dimColor>s: escanear agora · p: pausar/retomar · q: sair</Text>
          </Box>
        </Box>
      ) : null}
    </Box>
  );
}
