import path from "node:path";
import { indexWikilink } from "../analyzeProject.js";
import { sha256 } from "../hash.js";
import type { ProjectRecord, ReconcileStrategy } from "../types.js";
import type { VaultBackend } from "../../vault/types.js";
import type { ProjectRelation, RelationKind } from "./types.js";

export function relationsNoteRelPath(): string {
  return path.posix.join("Sinapse", "Relations", "_index.md");
}

function nameOf(projects: ProjectRecord[], id: string): ProjectRecord | undefined {
  return projects.find((p) => p.id === id);
}

function renderRelationLine(projects: ProjectRecord[], r: ProjectRelation): string | null {
  const from = nameOf(projects, r.fromProjectId);
  const to = nameOf(projects, r.toProjectId);
  if (!from || !to) return null; // project removed since — never leave a dead link

  const detail =
    r.kind === "package-dependency"
      ? `pacote \`${r.identifier}\``
      : r.kind === "shared-identifier"
        ? `recurso compartilhado \`${r.identifier}\` (escrita em ${to.name}, leitura em ${from.name})`
        : r.identifier;

  return `- ${indexWikilink(from)} depende de ${indexWikilink(to)} — ${detail}`;
}

function renderRejectedLine(projects: ProjectRecord[], r: ProjectRelation): string {
  const fromName = nameOf(projects, r.fromProjectId)?.name ?? r.fromProjectId;
  const toName = nameOf(projects, r.toProjectId)?.name ?? r.toProjectId;
  return `- ${r.identifier} (${r.kind}) — ${fromName} / ${toName}: "${r.rejectionReason ?? ""}"`;
}

/**
 * Recomputes the whole body from every relation currently in relations.json,
 * the same pattern analyzeProject already uses for the project hub — never an
 * append, so a confirmation made yesterday is never lost, only recomputed.
 */
export function buildRelationsBody(projects: ProjectRecord[], relations: ProjectRelation[]): string {
  const confirmed = relations.filter((r) => r.status === "confirmed");
  const rejected = relations.filter((r) => r.status === "rejected");
  const pending = relations.filter((r) => r.status === "proposed").length;

  const byKind = (kind: RelationKind): string[] =>
    confirmed
      .filter((r) => r.kind === kind)
      .map((r) => renderRelationLine(projects, r))
      .filter((l): l is string => l !== null);

  const packageLines = byKind("package-dependency");
  const sharedLines = byKind("shared-identifier");
  const manualLines = byKind("manual");

  const sections = [
    "> [!info] Relacoes propostas por heuristica local (sem IA) e confirmadas manualmente. Nenhum codigo de projeto e enviado a um motor de IA para gerar esta nota.",
    packageLines.length > 0 ? `### Dependencias de pacote\n\n${packageLines.join("\n")}` : "",
    sharedLines.length > 0 ? `### Recursos compartilhados\n\n${sharedLines.join("\n")}` : "",
    manualLines.length > 0 ? `### Relacoes manuais\n\n${manualLines.join("\n")}` : "",
    rejected.length > 0
      ? `### Descartadas (nao viram link)\n\n${rejected.map((r) => renderRejectedLine(projects, r)).join("\n")}`
      : "",
    pending > 0
      ? `### Pendentes de revisao\n\n${pending} candidata(s) aguardando decisao — rode \`sinapse relations review\`.`
      : "",
  ];

  return sections.filter((s) => s !== "").join("\n\n");
}

export async function writeRelationsNote(
  vault: VaultBackend,
  projects: ProjectRecord[],
  relations: ProjectRelation[],
  reconcileStrategy: ReconcileStrategy,
): Promise<void> {
  if (relations.length === 0) return;

  const generatedBody = buildRelationsBody(projects, relations);
  const sourceHash = sha256(JSON.stringify(relations.map((r) => [r.id, r.status]).sort()));

  await vault.writeNote(
    {
      relPath: relationsNoteRelPath(),
      title: "Relacoes entre projetos",
      tags: ["sinapse", "sinapse/relacoes"],
      sourcePaths: [],
      sourceHash,
      generatedBy: "sinapse-relations",
      generatedAt: new Date().toISOString(),
      generatedBody,
    },
    { reconcileStrategy },
  );
}
