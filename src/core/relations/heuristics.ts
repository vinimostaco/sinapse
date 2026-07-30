import type { ProjectRecord } from "../types.js";
import { readPackageInfo } from "./packageDeps.js";
import { scanProjectIdentifiers, type IdentifierHit } from "./scanIdentifiers.js";
import { IDENTIFIER_STOPLIST } from "./identifierPatterns.js";
import { loadCustomStoplist } from "./customStoplist.js";
import type { RelationCandidateInput, RelationEvidence } from "./types.js";

/** Above this many distinct writers, an identifier reads as generic noise, not a real signal. */
const MAX_WRITERS_PER_IDENTIFIER = 6;
/** Caps relations.json growth — enough evidence to judge the candidate, not a full dump. */
const MAX_EVIDENCE_PER_SIDE = 3;

export async function detectPackageDependencyCandidates(
  projects: ProjectRecord[],
): Promise<RelationCandidateInput[]> {
  const infos = await Promise.all(
    projects.map(async (p) => ({ project: p, info: await readPackageInfo(p.path) })),
  );
  const byPackageName = new Map(
    infos.filter((x) => x.info.name).map((x) => [x.info.name as string, x.project.id]),
  );

  const out: RelationCandidateInput[] = [];
  for (const { project, info } of infos) {
    for (const [dep, range] of Object.entries(info.deps)) {
      const toProjectId = byPackageName.get(dep);
      if (!toProjectId || toProjectId === project.id) continue;
      out.push({
        kind: "package-dependency",
        fromProjectId: project.id,
        toProjectId,
        identifier: dep,
        evidence: [{ projectId: project.id, file: "package.json", excerpt: `"${dep}": "${range}"` }],
      });
    }
  }
  return out;
}

function toEvidence(projectId: string, hit: IdentifierHit): RelationEvidence {
  return { projectId, file: hit.relPath, line: hit.line, excerpt: hit.excerpt, role: hit.role };
}

export async function detectSharedIdentifierCandidates(
  projects: ProjectRecord[],
): Promise<RelationCandidateInput[]> {
  const customStoplist = await loadCustomStoplist();
  const stoplist = new Set([...IDENTIFIER_STOPLIST, ...customStoplist]);

  const perProject = await Promise.all(
    projects.map(async (p) => ({ project: p, hits: await scanProjectIdentifiers(p.path) })),
  );

  // identifier -> projectId -> hits
  const writes = new Map<string, Map<string, IdentifierHit[]>>();
  const reads = new Map<string, Map<string, IdentifierHit[]>>();

  for (const { project, hits } of perProject) {
    for (const hit of hits) {
      if (stoplist.has(hit.identifier)) continue;
      const target = hit.role === "write" ? writes : reads;
      const byProject = target.get(hit.identifier) ?? new Map<string, IdentifierHit[]>();
      const list = byProject.get(project.id) ?? [];
      list.push(hit);
      byProject.set(project.id, list);
      target.set(hit.identifier, byProject);
    }
  }

  const out: RelationCandidateInput[] = [];
  for (const [identifier, writersByProject] of writes) {
    if (writersByProject.size > MAX_WRITERS_PER_IDENTIFIER) continue; // likely generic noise
    const readersByProject = reads.get(identifier);
    if (!readersByProject) continue;

    for (const [writerProjectId, writeHits] of writersByProject) {
      for (const [readerProjectId, readHits] of readersByProject) {
        if (readerProjectId === writerProjectId) continue;
        out.push({
          kind: "shared-identifier",
          fromProjectId: readerProjectId,
          toProjectId: writerProjectId,
          identifier,
          evidence: [
            ...writeHits.slice(0, MAX_EVIDENCE_PER_SIDE).map((h) => toEvidence(writerProjectId, h)),
            ...readHits.slice(0, MAX_EVIDENCE_PER_SIDE).map((h) => toEvidence(readerProjectId, h)),
          ],
        });
      }
    }
  }
  return out;
}
