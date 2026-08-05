import React, { useEffect, useRef, useState } from "react";
import { Box, Text, useApp } from "ink";
import { Header } from "./components/Header.js";
import { Panel } from "./components/Panel.js";
import { StatusDot } from "./components/StatusDot.js";
import { ACCENT, COLORS } from "./theme.js";
import { analyzeProject } from "../core/analyzeProject.js";
import { saveProjects } from "../core/config.js";
import { writeRelationsNote } from "../core/relations/note.js";
import { scanRelations } from "../core/relations/scan.js";
import type { AiEngineAdapter } from "../adapters/types.js";
import type { ProjectRecord, SinapseConfig } from "../core/types.js";
import type { VaultBackend } from "../vault/types.js";

interface Props {
  projects: ProjectRecord[];
  adapter: AiEngineAdapter;
  vault: VaultBackend;
  config: SinapseConfig;
  force: boolean;
}

type RowStatus =
  | { kind: "pending" }
  | { kind: "no-consent" }
  | { kind: "running"; detail: string }
  | { kind: "skipped"; reason: "unchanged" | "empty" }
  | {
      kind: "done";
      relPath: string;
      wrote: boolean;
      modulesAnalyzed: number;
      modulesTotal: number;
      warnings: string[];
    }
  | { kind: "failed"; message: string };

interface Row {
  project: ProjectRecord;
  status: RowStatus;
}

interface RelationsSummary {
  newCount: number;
  total: number;
  pending: number;
}

interface Summary {
  vaultPath: string;
  relations: RelationsSummary | null;
}

function dotColor(status: RowStatus): string {
  switch (status.kind) {
    case "pending":
      return COLORS.dim;
    case "no-consent":
      return COLORS.warn;
    case "running":
      return ACCENT;
    case "skipped":
      return COLORS.dim;
    case "done":
      return COLORS.ok;
    case "failed":
      return COLORS.error;
  }
}

function detailText(status: RowStatus): string {
  switch (status.kind) {
    case "pending":
      return "aguardando";
    case "no-consent":
      return "sem consentimento";
    case "running":
      return status.detail;
    case "skipped":
      return status.reason === "unchanged" ? "sem mudancas — pulando" : "nenhum conteudo legivel — pulando";
    case "done":
      return `${status.wrote ? "atualizado" : "sem mudancas"} · ${status.modulesAnalyzed}/${status.modulesTotal} modulo(s) -> ${status.relPath}`;
    case "failed":
      return status.message;
  }
}

function ProjectRow({ row }: { row: Row }): React.ReactElement {
  const { project, status } = row;
  const warnings = status.kind === "done" ? status.warnings : [];
  return (
    <Box flexDirection="column">
      <Text>
        <StatusDot color={dotColor(status)} /> {project.name}
        {"  "}
        <Text dimColor={status.kind !== "failed"} color={status.kind === "failed" ? COLORS.error : undefined}>
          {detailText(status)}
        </Text>
      </Text>
      {warnings.map((w, i) => (
        <Text key={i} color={COLORS.warn}>
          {"   "}⚠ {w}
        </Text>
      ))}
    </Box>
  );
}

export function ScanApp({ projects, adapter, vault, config, force }: Props): React.ReactElement {
  const { exit } = useApp();
  const [rows, setRows] = useState<Row[]>(projects.map((project) => ({ project, status: { kind: "pending" } })));
  const [phase, setPhase] = useState<"running" | "done">("running");
  const [summary, setSummary] = useState<Summary | null>(null);
  const hadErrorRef = useRef(false);

  function updateRow(id: string, status: RowStatus): void {
    setRows((prev) => prev.map((r) => (r.project.id === id ? { ...r, status } : r)));
  }

  useEffect(() => {
    let cancelled = false;

    async function run(): Promise<void> {
      for (const project of projects) {
        if (cancelled) return;

        if (!project.consented) {
          updateRow(project.id, { kind: "no-consent" });
          continue;
        }

        updateRow(project.id, { kind: "running", detail: "verificando mudancas..." });
        try {
          const outcome = await analyzeProject({
            project,
            adapter,
            vault,
            reconcileStrategy: config.reconcileStrategy,
            force,
            onProgress: (event) => {
              if (cancelled) return;
              if (event.kind === "module-start") {
                updateRow(project.id, {
                  kind: "running",
                  detail: `modulo ${event.label} (${event.index}/${event.total})...`,
                });
              } else if (event.kind === "hub-start") {
                updateRow(project.id, { kind: "running", detail: "gerando nota do projeto..." });
              }
            },
          });

          if (outcome.kind === "skipped") {
            updateRow(project.id, { kind: "skipped", reason: outcome.reason });
            continue;
          }

          project.lastFullScan = new Date().toISOString();
          const warnings: string[] = [];
          if (outcome.modulesFailed.length > 0) {
            warnings.push(`${outcome.modulesFailed.length} modulo(s) falharam e seguem desatualizados: ${outcome.modulesFailed.join(", ")}`);
            hadErrorRef.current = true;
          }
          if (outcome.modulesDropped.length > 0) {
            warnings.push(`fora do limite: ${outcome.modulesDropped.join(", ")}`);
          }
          if (outcome.sourceTruncated) {
            warnings.push("projeto maior que o orcamento de fingerprint — algumas mudancas podem nao ser detectadas.");
          }
          updateRow(project.id, {
            kind: "done",
            relPath: outcome.relPath,
            wrote: outcome.wrote,
            modulesAnalyzed: outcome.modulesAnalyzed,
            modulesTotal: outcome.modulesTotal,
            warnings,
          });
        } catch (err) {
          updateRow(project.id, { kind: "failed", message: (err as Error).message });
          hadErrorRef.current = true;
        }
      }

      if (cancelled) return;
      await saveProjects(projects);

      // Local/CPU-only, same as the projectIndex.json refresh above — recomputed
      // silently on every scan, no separate command required for the common case.
      const { outcome: relOutcome, relations } = await scanRelations(projects);
      let relations_: RelationsSummary | null = null;
      if (relOutcome.eligibleProjects >= 2) {
        await writeRelationsNote(vault, projects, relations, config.reconcileStrategy);
        relations_ = {
          newCount: relOutcome.newProposed,
          total: relations.length,
          pending: relations.filter((r) => r.status === "proposed").length,
        };
      }

      if (cancelled) return;
      setSummary({ vaultPath: config.vault.path, relations: relations_ });
      setPhase("done");
      if (hadErrorRef.current) process.exitCode = 1;
    }

    void run();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (phase === "done") exit();
  }, [phase, exit]);

  const subtitle = `vault ${config.vault.path} · ${projects.length} projeto(s)`;

  return (
    <Box flexDirection="column">
      <Header subtitle={subtitle} />
      <Panel title={phase === "done" ? "Scan concluido" : "Escaneando"} color={phase === "done" ? "green" : ACCENT}>
        <Box flexDirection="column">
          {rows.map((row) => (
            <ProjectRow key={row.project.id} row={row} />
          ))}
        </Box>
      </Panel>
      {phase === "done" && summary ? (
        <Box marginTop={1}>
          <Panel title="Resumo" color="green">
            <Box flexDirection="column">
              {summary.relations ? (
                <Text>
                  <Text dimColor>relacoes </Text>
                  {summary.relations.newCount} nova(s) candidata(s) ({summary.relations.total} total)
                  {summary.relations.pending > 0 ? (
                    <Text color={COLORS.warn}> · {summary.relations.pending} aguardando revisao</Text>
                  ) : null}
                </Text>
              ) : null}
              <Text>
                <Text dimColor>vault    </Text>
                {summary.vaultPath}
              </Text>
              {summary.relations && summary.relations.pending > 0 ? (
                <Text dimColor>rode `sinapse relations review` para revisar as candidatas.</Text>
              ) : null}
            </Box>
          </Panel>
        </Box>
      ) : null}
    </Box>
  );
}
