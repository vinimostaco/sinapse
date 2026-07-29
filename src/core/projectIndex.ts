import fs from "node:fs/promises";
import { projectIndexPath } from "./paths.js";
import { writeJsonAtomic } from "./atomicWrite.js";

export interface ProjectIndex {
  schemaVersion: 1;
  /** Hash of the analyzed source context the last time the AI engine ran. */
  sourceHash: string | null;
  lastAnalyzedAt: string | null;
}

const EMPTY: ProjectIndex = { schemaVersion: 1, sourceHash: null, lastAnalyzedAt: null };

/**
 * Disposable per-project cache used only to skip redundant AI calls. The vault
 * frontmatter remains the durable source of truth (constitution principle 1),
 * so losing this file costs one extra analysis, never data.
 */
export async function loadProjectIndex(projectId: string): Promise<ProjectIndex> {
  try {
    const raw = await fs.readFile(projectIndexPath(projectId), "utf8");
    return { ...EMPTY, ...(JSON.parse(raw) as Partial<ProjectIndex>) };
  } catch {
    return { ...EMPTY };
  }
}

export async function saveProjectIndex(projectId: string, index: ProjectIndex): Promise<void> {
  await writeJsonAtomic(projectIndexPath(projectId), index);
}
