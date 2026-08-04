import { loadProjectIndex } from "../core/projectIndex.js";
import { findProject } from "../core/resolveProject.js";
import type { ProjectRecord } from "../core/types.js";
import type { ProjectRelation } from "../core/relations/types.js";

/**
 * Shapes served over MCP.
 *
 * Structured data, not the vault's markdown. `buildRelationsBody` renders
 * `[[wikilinks]]` into vault paths — correct inside Obsidian, dead references
 * to an agent working in a repository, which is the same reason the export
 * drops the module list. Structure also survives being read by a model better
 * than prose does.
 */
export interface ProjectSummary {
  id: string;
  name: string;
  path: string;
  lastFullScan: string | null;
  ruleCount: number;
  relationCount: number;
}

export interface RelationEvidenceView {
  project: string;
  file?: string;
  line?: number;
  excerpt: string;
}

export interface RelationView {
  kind: ProjectRelation["kind"];
  /** Whether this project consumes the other, or is consumed by it. */
  direction: "depende-de" | "e-usado-por";
  otherProject: string;
  identifier: string;
  evidence: RelationEvidenceView[];
}

export function projectSummaries(
  projects: ProjectRecord[],
  relations: ProjectRelation[],
): ProjectSummary[] {
  return projects.map((p) => ({
    id: p.id,
    name: p.name,
    path: p.path,
    lastFullScan: p.lastFullScan,
    ruleCount: (p.rules ?? []).length,
    relationCount: confirmedFor(relations, p.id).length,
  }));
}

function confirmedFor(relations: ProjectRelation[], projectId: string): ProjectRelation[] {
  // Only confirmed: a candidate the user has not reviewed is a hypothesis, and
  // serving it as knowledge hollows out the human-confirmation invariant the
  // product is built on (001-sinapse-core/spec.md, requisito 10).
  return relations.filter(
    (r) =>
      r.status === "confirmed" && (r.fromProjectId === projectId || r.toProjectId === projectId),
  );
}

export function relationsFor(
  projects: ProjectRecord[],
  relations: ProjectRelation[],
  project: ProjectRecord,
): RelationView[] {
  const nameOf = (id: string) => projects.find((p) => p.id === id)?.name ?? id;

  return confirmedFor(relations, project.id).map((r) => {
    const consumes = r.fromProjectId === project.id;
    return {
      kind: r.kind,
      direction: consumes ? "depende-de" : "e-usado-por",
      otherProject: nameOf(consumes ? r.toProjectId : r.fromProjectId),
      identifier: r.identifier,
      evidence: r.evidence.map((e) => ({
        project: nameOf(e.projectId),
        ...(e.file !== undefined ? { file: e.file } : {}),
        ...(e.line !== undefined ? { line: e.line } : {}),
        excerpt: e.excerpt,
      })),
    };
  });
}

/**
 * Module slugs already analyzed, straight from the project index.
 *
 * Deliberately not `discoverModules`, which walks and hashes up to 5000 files:
 * a tool call must not turn into a filesystem sweep, and the index already
 * lists exactly the modules that have notes to read.
 */
export async function moduleSlugs(project: ProjectRecord): Promise<string[]> {
  const index = await loadProjectIndex(project.id);
  return Object.keys(index.modules).sort();
}

/** Resolves by name, path or id — an agent is as likely to hold one as another. */
export function resolveForMcp(
  projects: ProjectRecord[],
  nameOrIdOrPath: string,
): ProjectRecord | null {
  return findProject(projects, nameOrIdOrPath) ?? projects.find((p) => p.id === nameOrIdOrPath) ?? null;
}
