import React, { useEffect, useState } from "react";
import { Box, Text, useApp, useInput } from "ink";
import { Header } from "./components/Header.js";
import { acceptProposed, listConflicts, rejectProposed, type ConflictNote } from "../vault/review.js";

interface Props {
  vaultPath: string;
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

export function ReviewApp({ vaultPath }: Props): React.ReactElement {
  const { exit } = useApp();
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [tally, setTally] = useState({ accepted: 0, rejected: 0, skipped: 0 });

  useEffect(() => {
    listConflicts(vaultPath)
      .then((conflicts) =>
        setPhase(conflicts.length === 0 ? { kind: "empty" } : { kind: "reviewing", conflicts, index: 0, busy: false }),
      )
      .catch((err) => setPhase({ kind: "error", message: (err as Error).message }));
  }, [vaultPath]);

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
      acceptProposed(vaultPath, current.relPath)
        .then(() => advance("accepted"))
        .catch((err) => setPhase({ kind: "error", message: (err as Error).message }));
    } else if (input === "r") {
      setPhase({ ...phase, busy: true });
      rejectProposed(vaultPath, current.relPath)
        .then(() => advance("rejected"))
        .catch((err) => setPhase({ kind: "error", message: (err as Error).message }));
    } else if (input === "s" || key.rightArrow) {
      advance("skipped");
    } else if (input === "q" || key.escape) {
      setPhase({ kind: "done", ...tally });
    }
  });

  return (
    <Box flexDirection="column">
      <Header />
      {renderPhase(phase)}
    </Box>
  );
}

function renderPhase(phase: Phase): React.ReactElement {
  switch (phase.kind) {
    case "loading":
      return <Text color="cyan">Procurando notas em conflito no vault...</Text>;

    case "empty":
      return <Text color="green">Nenhum conflito pendente — todas as notas estao em dia.</Text>;

    case "error":
      return <Text color="red">Erro: {phase.message}</Text>;

    case "done":
      return (
        <Box flexDirection="column">
          <Text color="green">Revisao concluida.</Text>
          <Text>
            aceitas: {phase.accepted} · rejeitadas: {phase.rejected} · puladas: {phase.skipped}
          </Text>
        </Box>
      );

    case "reviewing": {
      const current = phase.conflicts[phase.index];
      return (
        <Box flexDirection="column">
          <Text>
            Conflito {phase.index + 1}/{phase.conflicts.length} — <Text bold>{current.title}</Text>
          </Text>
          <Text dimColor>{current.relPath}</Text>

          <Box marginTop={1} flexDirection="column">
            <Text color="yellow">No vault agora (sua versao):</Text>
            {preview(current.currentGenerated).map((line, i) => (
              <Text key={`cur-${i}`} dimColor>
                {"  "}
                {line}
              </Text>
            ))}
          </Box>

          <Box marginTop={1} flexDirection="column">
            <Text color="cyan">Proposta do Sinapse (codigo mudou):</Text>
            {preview(current.proposed).map((line, i) => (
              <Text key={`prop-${i}`}>
                {"  "}
                {line}
              </Text>
            ))}
          </Box>

          <Box marginTop={1}>
            {phase.busy ? (
              <Text color="cyan">aplicando...</Text>
            ) : (
              <Text dimColor>a: aceitar proposta · r: manter a sua · s: pular · q: sair</Text>
            )}
          </Box>
        </Box>
      );
    }
  }
}
