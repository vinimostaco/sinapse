import fs from "node:fs/promises";
import { projectIndexPath } from "./paths.js";
import { writeJsonAtomic } from "./atomicWrite.js";

export interface ProjectIndex {
  schemaVersion: 2;
  /** Whole-project fingerprint, gating the project overview note. */
  sourceHash: string | null;
  lastAnalyzedAt: string | null;
  /** module slug -> module fingerprint, so only changed modules are re-analyzed. */
  modules: Record<string, string>;
}

const EMPTY: ProjectIndex = {
  schemaVersion: 2,
  sourceHash: null,
  lastAnalyzedAt: null,
  modules: {},
};

/**
 * Disposable per-project cache used only to skip redundant AI calls. The vault
 * frontmatter remains the durable source of truth (constitution principle 1),
 * so losing this file costs extra analyses, never data.
 */
export async function loadProjectIndex(projectId: string): Promise<ProjectIndex> {
  try {
    const raw = await fs.readFile(projectIndexPath(projectId), "utf8");
    const parsed = JSON.parse(raw) as Partial<ProjectIndex>;
    return {
      ...EMPTY,
      ...parsed,
      // A v1 file has no `modules`; treating it as empty just re-analyzes once.
      modules:
        parsed.modules && typeof parsed.modules === "object" && !Array.isArray(parsed.modules)
          ? (parsed.modules as Record<string, string>)
          : {},
    };
  } catch {
    return { ...EMPTY, modules: {} };
  }
}

export async function saveProjectIndex(projectId: string, index: ProjectIndex): Promise<void> {
  await writeJsonAtomic(projectIndexPath(projectId), index);
}
