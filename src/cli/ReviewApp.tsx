import React, { useEffect, useState } from "react";
import { Box, Text, useApp, useInput } from "ink";
import { Header } from "./components/Header.js";
import { Panel } from "./components/Panel.js";
import { HelpBar } from "./components/HelpBar.js";
import { ACCENT } from "./theme.js";
import { createVaultBackend } from "../vault/factory.js";
import type { ConflictNote } from "../vault/types.js";
import type { SinapseConfig } from "../core/types.js";

interface Props {
  config: SinapseConfig;
}

type Phase =
  | { kind: "loading" }
  | { kind: "empty" }
  | { kind: "reviewing"; conflicts: ConflictNote[]; index: number; busy: boolean }
  | { kind: "done"; accepted: number; rejected: number; skipped: number }
  | { kind: "error"; message: string };

function preview(text: string, maxLines = 8): string[] {
  const lines = text.trim().split("\n");
  if (lines.length <= maxLines) return lines;
  return [...lines.slice(0, maxLines), `… (+${lines.length - maxLines} linhas)`];
}

const REVIEW_KEYS = [
  { key: "a", label: "aceitar proposta" },
  { key: "r", label: "manter a sua" },
  { key: "s", label: "pular" },
  { key: "q", label: "sair" },
];

export function ReviewApp({ config }: Props): React.ReactElement {
  const [vault] = useState(() => createVaultBackend(config));
  const { exit } = useApp();
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [tally, setTally] = useState({ accepted: 0, rejected: 0, skipped: 0 });

  useEffect(() => {
    vault.init().then(() => vault.listConflicts())
      .then((conflicts) =>
        setPhase(conflicts.length === 0 ? { kind: "empty" } : { kind: "reviewing", conflicts, index: 0, busy: false }),
      )
      .catch((err) => setPhase({ kind: "error", message: (err as Error).message }));
  }, [vault]);

  useEffect(() => {
    if (phase.kind === "empty" || phase.kind === "done" || phase.kind === "error") exit();
  }, [phase.kind, exit]);

  useInput((input, key) => {
    if (phase.kind !== "reviewing" || phase.busy) return;

    const current = phase.conflicts[phase.index];
    const advance = (counted: keyof typeof tally) => {
      const next = { ...tally, [counted]: tally[counted] + 1 };
      setTally(next);
      if (phase.index + 1 >= phase.conflicts.length) setPhase({ kind: "done", ...next });
      else setPhase({ ...phase, index: phase.index + 1, busy: false });
    };

    if (input === "a") {
      setPhase({ ...phase, busy: true });
      vault.acceptProposed(current.relPath)
        .then(() => advance("accepted"))
        .catch((err) => setPhase({ kind: "error", message: (err as Error).message }));
    } else if (input === "r") {
      setPhase({ ...phase, busy: true });
      vault.rejectProposed(current.relPath)
        .then(() => advance("rejected"))
        .catch((err) => setPhase({ kind: "error", message: (err as Error).message }));
    } else if (input === "s" || key.rightArrow) {
      advance("skipped");
    } else if (input === "q" || key.escape) {
      setPhase({ kind: "done", ...tally });
    }
  });

  const subtitle =
    phase.kind === "reviewing" ? `revisao · conflito ${phase.index + 1} de ${phase.conflicts.length}` : undefined;

  return (
    <Box flexDirection="column">
      <Header subtitle={subtitle} />
      {renderPhase(phase)}
    </Box>
  );
}

function renderPhase(phase: Phase): React.ReactElement {
  switch (phase.kind) {
    case "loading":
      return (
        <Panel title="Revisao">
          <Text color={ACCENT}>Procurando notas em conflito no vault...</Text>
        </Panel>
      );

    case "empty":
      return (
        <Panel title="Revisao" color="green">
          <Text color="green">Nenhum conflito pendente — todas as notas estao em dia.</Text>
        </Panel>
      );

    case "error":
      return (
        <Panel title="Erro" color="red">
          <Text color="red">{phase.message}</Text>
        </Panel>
      );

    case "done":
      return (
        <Panel title="Revisao concluida" color="green">
          <Text color="green">
            aceitas: {phase.accepted}  ·  rejeitadas: {phase.rejected}  ·  puladas: {phase.skipped}
          </Text>
        </Panel>
      );

    case "reviewing": {
      const current = phase.conflicts[phase.index];
      return (
        <Box flexDirection="column">
          <Panel title={current.title} color={phase.busy ? "gray" : ACCENT}>
            <Text dimColor>{current.relPath}</Text>

            <Box marginTop={1} flexDirection="row">
              <Box flexDirection="column" flexBasis="50%" flexGrow={1} marginRight={1}>
                <Text color="yellow" bold>
                  No vault agora (sua versao)
                </Text>
                {preview(current.currentGenerated).map((line, i) => (
                  <Text key={`cur-${i}`} dimColor>
                    {line}
                  </Text>
                ))}
              </Box>
              <Box flexDirection="column" flexBasis="50%" flexGrow={1}>
                <Text color={ACCENT} bold>
                  Proposta do Sinapse (codigo mudou)
                </Text>
                {preview(current.proposed).map((line, i) => (
                  <Text key={`prop-${i}`}>{line}</Text>
                ))}
              </Box>
            </Box>
          </Panel>

          <Box marginTop={1}>
            {phase.busy ? <Text color={ACCENT}>aplicando...</Text> : <HelpBar keys={REVIEW_KEYS} />}
          </Box>
        </Box>
      );
    }
  }
}
