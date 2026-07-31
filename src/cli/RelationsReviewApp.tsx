import React, { useEffect, useState } from "react";
import { Box, Text, useApp, useInput } from "ink";
import { Header } from "./components/Header.js";
import { Panel } from "./components/Panel.js";
import { HelpBar } from "./components/HelpBar.js";
import { RequiredTextInput } from "./components/RequiredTextInput.js";
import { ACCENT, COLORS } from "./theme.js";
import { loadProjects } from "../core/config.js";
import { addToCustomStoplist } from "../core/relations/customStoplist.js";
import { interpretRejection, type RejectionInterpretation } from "../core/relations/interpretRejection.js";
import { relationsNoteRelPath, writeRelationsNote } from "../core/relations/note.js";
import { loadRelations, saveRelations } from "../core/relations/store.js";
import type { ProjectRelation } from "../core/relations/types.js";
import type { ReconcileStrategy, ProjectRecord, SinapseConfig } from "../core/types.js";
import type { AiEngineAdapter } from "../adapters/types.js";
import { createVaultBackend } from "../vault/factory.js";

interface Props {
  config: SinapseConfig;
  reconcileStrategy: ReconcileStrategy;
  adapter: AiEngineAdapter;
}

type SubPhase =
  | "loading"
  | "empty"
  | "reviewing"
  | "reason-input"
  | "interpreting"
  | "correction-confirm"
  | "info"
  | "done"
  | "error";

interface Tally {
  confirmed: number;
  rejected: number;
  corrected: number;
  skipped: number;
  suppressed: number;
}

const ZERO_TALLY: Tally = { confirmed: 0, rejected: 0, corrected: 0, skipped: 0, suppressed: 0 };

const REVIEW_KEYS = [
  { key: "a", label: "aceitar" },
  { key: "r", label: "rejeitar" },
  { key: "s", label: "pular" },
  { key: "q", label: "sair" },
];

function relationLabel(kind: ProjectRelation["kind"]): string {
  if (kind === "package-dependency") return "dependencia de pacote";
  if (kind === "shared-identifier") return "recurso compartilhado";
  return "manual";
}

export function RelationsReviewApp({ config, reconcileStrategy, adapter }: Props): React.ReactElement {
  const { exit } = useApp();
  const [vault] = useState(() => createVaultBackend(config));
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [relations, setRelations] = useState<ProjectRelation[]>([]);
  const [queue, setQueue] = useState<string[]>([]);
  const [cursor, setCursor] = useState(0);
  const [phase, setPhase] = useState<SubPhase>("loading");
  const [busy, setBusy] = useState(false);
  const [tally, setTally] = useState<Tally>(ZERO_TALLY);
  const [errorMessage, setErrorMessage] = useState("");
  const [infoMessage, setInfoMessage] = useState("");
  const [interpretation, setInterpretation] = useState<RejectionInterpretation | null>(null);

  useEffect(() => {
    (async () => {
      try {
        await vault.init();
        const [loadedProjects, loadedRelations] = await Promise.all([loadProjects(), loadRelations()]);
        const pending = loadedRelations
          .filter((r) => r.status === "proposed")
          .sort((a, b) => a.firstDetectedAt.localeCompare(b.firstDetectedAt));

        setProjects(loadedProjects);
        setRelations(loadedRelations);
        setQueue(pending.map((r) => r.id));
        setPhase(pending.length === 0 ? "empty" : "reviewing");
      } catch (err) {
        setErrorMessage((err as Error).message);
        setPhase("error");
      }
    })();
  }, [vault]);

  useEffect(() => {
    if (phase === "empty" || phase === "done" || phase === "error") exit();
  }, [phase, exit]);

  const current = relations.find((r) => r.id === queue[cursor]);
  const fromProject = current ? projects.find((p) => p.id === current.fromProjectId) : undefined;
  const toProject = current ? projects.find((p) => p.id === current.toProjectId) : undefined;

  async function persist(next: ProjectRelation[]): Promise<void> {
    setRelations(next);
    await saveRelations(next);
    await writeRelationsNote(vault, projects, next, reconcileStrategy);
  }

  function advance(deltaTally: Partial<Tally>): void {
    const nextTally = { ...tally };
    for (const [key, value] of Object.entries(deltaTally)) {
      nextTally[key as keyof Tally] += value ?? 0;
    }
    setTally(nextTally);
    setInterpretation(null);
    setInfoMessage("");
    if (cursor + 1 >= queue.length) {
      setPhase("done");
    } else {
      setCursor(cursor + 1);
      setPhase("reviewing");
    }
  }

  async function runInterpretation(updated: ProjectRelation, reason: string): Promise<void> {
    if (!fromProject || !toProject) {
      advance({ rejected: 1 });
      return;
    }
    setPhase("interpreting");
    const result = await interpretRejection(adapter, {
      relation: updated,
      rejectionReason: reason,
      fromProject,
      toProject,
    });

    if (result.classification === "false-positive") {
      advance({ rejected: 1 });
      return;
    }
    if (result.classification === "generic-identifier") {
      await addToCustomStoplist(result.identifier ?? updated.identifier);
      setInfoMessage(`Identificador global suprimido: ${result.identifier ?? updated.identifier}`);
      setPhase("info");
      return;
    }
    // "real-relation-different"
    setInterpretation(result);
    setPhase("correction-confirm");
  }

  useInput((input, key) => {
    if (busy) return;

    if (phase === "reviewing" && current) {
      if (input === "a") {
        setBusy(true);
        const updated: ProjectRelation = { ...current, status: "confirmed", updatedAt: new Date().toISOString() };
        const next = relations.map((r) => (r.id === current.id ? updated : r));
        persist(next)
          .then(() => {
            setBusy(false);
            advance({ confirmed: 1 });
          })
          .catch((err) => {
            setBusy(false);
            setErrorMessage((err as Error).message);
            setPhase("error");
          });
      } else if (input === "r") {
        setPhase("reason-input");
      } else if (input === "s") {
        advance({ skipped: 1 });
      } else if (input === "q" || key.escape) {
        setPhase("done");
      }
      return;
    }

    if (phase === "correction-confirm" && current && interpretation) {
      if (input === "s" || input === "y") {
        setBusy(true);
        const now = new Date().toISOString();
        const correction: ProjectRelation = {
          id: `${current.id}-correction-${tally.corrected}`,
          kind: "manual",
          status: "confirmed",
          fromProjectId: current.fromProjectId,
          toProjectId: current.toProjectId,
          identifier: interpretation.identifier ?? interpretation.note ?? current.identifier,
          evidence: [
            {
              projectId: current.fromProjectId,
              excerpt: interpretation.note ?? interpretation.identifier ?? "",
            },
          ],
          firstDetectedAt: now,
          updatedAt: now,
          source: "manual",
          correctedFromId: current.id,
        };
        const next = [...relations, correction];
        persist(next)
          .then(() => {
            setBusy(false);
            advance({ corrected: 1 });
          })
          .catch((err) => {
            setBusy(false);
            setErrorMessage((err as Error).message);
            setPhase("error");
          });
      } else {
        advance({ rejected: 1 });
      }
      return;
    }

    if (phase === "info") {
      advance({ suppressed: 1 });
    }
  });

  async function handleReasonSubmit(reason: string): Promise<void> {
    if (!current) return;
    const updated: ProjectRelation = {
      ...current,
      status: "rejected",
      rejectionReason: reason,
      updatedAt: new Date().toISOString(),
    };
    const next = relations.map((r) => (r.id === current.id ? updated : r));
    await persist(next);
    await runInterpretation(updated, reason);
  }

  const subtitle =
    phase === "reviewing" || phase === "reason-input" || phase === "interpreting"
      ? `revisao de relacoes · candidata ${cursor + 1} de ${queue.length}`
      : undefined;

  return (
    <Box flexDirection="column">
      <Header subtitle={subtitle} />
      {renderPhase()}
    </Box>
  );

  function renderPhase(): React.ReactElement {
    switch (phase) {
      case "loading":
        return (
          <Panel title="Relacoes">
            <Text color={ACCENT}>Carregando candidatas...</Text>
          </Panel>
        );

      case "empty":
        return (
          <Panel title="Relacoes" color="green">
            <Text color="green">Nenhuma candidata pendente — rode `sinapse relations scan` para gerar novas.</Text>
          </Panel>
        );

      case "error":
        return (
          <Panel title="Erro" color="red">
            <Text color="red">{errorMessage}</Text>
          </Panel>
        );

      case "done":
        return (
          <Panel title="Revisao concluida" color="green">
            <Text color="green">
              confirmadas: {tally.confirmed} · rejeitadas: {tally.rejected} · corrigidas: {tally.corrected} · puladas:{" "}
              {tally.skipped} · identificadores suprimidos: {tally.suppressed}
            </Text>
            <Text dimColor>Nota: {relationsNoteRelPath()}</Text>
          </Panel>
        );

      case "reviewing":
      case "reason-input":
      case "interpreting": {
        if (!current || !fromProject || !toProject) {
          return (
            <Panel title="Relacoes" color="red">
              <Text color="red">Candidata referencia um projeto que nao existe mais — pulando.</Text>
            </Panel>
          );
        }
        return (
          <Box flexDirection="column">
            <Panel title={`${relationLabel(current.kind)}: ${current.identifier}`} color={busy ? "gray" : ACCENT}>
              <Text>
                <Text color={COLORS.warn}>{fromProject.name}</Text> depende de{" "}
                <Text color={COLORS.ok}>{toProject.name}</Text>
              </Text>
              <Box marginTop={1} flexDirection="column">
                {current.evidence.slice(0, 6).map((e, i) => (
                  <Text key={i} dimColor>
                    [{e.role ?? "?"}] {e.file ?? "?"}
                    {e.line ? `:${e.line}` : ""} — {e.excerpt}
                  </Text>
                ))}
              </Box>
            </Panel>
            <Box marginTop={1}>
              {phase === "reason-input" ? (
                <RequiredTextInput prompt="Por que esta relacao esta errada?" onSubmit={handleReasonSubmit} />
              ) : phase === "interpreting" ? (
                <Text color={ACCENT}>interpretando motivo da rejeicao...</Text>
              ) : busy ? (
                <Text color={ACCENT}>aplicando...</Text>
              ) : (
                <HelpBar keys={REVIEW_KEYS} />
              )}
            </Box>
          </Box>
        );
      }

      case "correction-confirm": {
        if (!interpretation) return <Panel title="Relacoes"><Text dimColor>...</Text></Panel>;
        return (
          <Box flexDirection="column">
            <Panel title="IA interpretou a explicacao" color={ACCENT}>
              <Text>{interpretation.note ?? "(sem justificativa)"}</Text>
              {interpretation.identifier ? <Text dimColor>identificador sugerido: {interpretation.identifier}</Text> : null}
            </Panel>
            <Box marginTop={1}>
              <Text>Confirmar como relacao real? [s/N]</Text>
            </Box>
          </Box>
        );
      }

      case "info":
        return (
          <Panel title="Relacoes" color="yellow">
            <Text color={COLORS.warn}>{infoMessage}</Text>
            <Text dimColor>pressione qualquer tecla para continuar</Text>
          </Panel>
        );
    }
  }
}
