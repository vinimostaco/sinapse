import type { ProjectRecord } from "../types.js";
import { detectPackageDependencyCandidates, detectSharedIdentifierCandidates } from "./heuristics.js";
import { loadRelations, relationId, saveRelations } from "./store.js";
import type { ProjectRelation } from "./types.js";

export interface RelationsScanOutcome {
  eligibleProjects: number;
  skippedProjects: string[];
  candidatesFound: number;
  newProposed: number;
}

export interface RelationsScanResult {
  outcome: RelationsScanOutcome;
  relations: ProjectRelation[];
}

/**
 * Both heuristics are local and free (no AI call), so this can run silently
 * on every `sinapse scan` the same way projectIndex.json already does. A
 * project only becomes eligible once it has a hub note in the vault
 * (lastFullScan set) — that is the only precondition; no separate consent is
 * needed for detection itself since nothing leaves the machine here (see
 * interpretRejection.ts for the one AI call in this feature, gated on
 * consent again as defense in depth).
 */
export async function scanRelations(projects: ProjectRecord[]): Promise<RelationsScanResult> {
  const eligible = projects.filter((p) => p.consented && p.lastFullScan);
  const skippedProjects = projects.filter((p) => !eligible.includes(p)).map((p) => p.name);

  const existing = await loadRelations();
  const byId = new Map(existing.map((r) => [r.id, r]));

  const candidates = [
    ...(await detectPackageDependencyCandidates(eligible)),
    ...(await detectSharedIdentifierCandidates(eligible)),
  ];

  const now = new Date().toISOString();
  let newProposed = 0;
  for (const c of candidates) {
    const id = relationId(c.kind, c.fromProjectId, c.toProjectId, c.identifier);
    const prior = byId.get(id);
    if (!prior) {
      byId.set(id, {
        id,
        ...c,
        status: "proposed",
        source: "heuristic",
        firstDetectedAt: now,
        updatedAt: now,
      });
      newProposed++;
    } else if (prior.status === "proposed") {
      // Only refresh evidence while still an open proposal — a human decision
      // (confirmed/rejected) is never reopened here. That is what implements
      // the "don't re-propose what was rejected" suppression.
      byId.set(id, { ...prior, evidence: c.evidence, updatedAt: now });
    }
  }

  const relations = [...byId.values()];
  await saveRelations(relations);

  return {
    outcome: {
      eligibleProjects: eligible.length,
      skippedProjects,
      candidatesFound: candidates.length,
      newProposed,
    },
    relations,
  };
}
