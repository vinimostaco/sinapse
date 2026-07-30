import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { RELATIONS_STATE_PATH } from "../paths.js";
import { writeJsonAtomic } from "../atomicWrite.js";
import { ensureSinapseHome } from "../config.js";
import type { ProjectRelation, RelationKind } from "./types.js";

async function readJson<T>(filePath: string, fallback: T): Promise<T> {
  let raw: string;
  try {
    raw = await fs.readFile(filePath, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw err;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new Error(
      `Arquivo de estado corrompido: ${filePath}. Apague-o e rode \`sinapse relations scan\` novamente.`,
    );
  }
}

export async function loadRelations(): Promise<ProjectRelation[]> {
  return readJson<ProjectRelation[]>(RELATIONS_STATE_PATH, []);
}

export async function saveRelations(relations: ProjectRelation[]): Promise<void> {
  await ensureSinapseHome();
  await writeJsonAtomic(RELATIONS_STATE_PATH, relations);
}

/**
 * Deterministic id from kind + project pair + identifier, so the same
 * candidate always upserts the same record instead of duplicating across
 * scans, and a confirmed/rejected decision is addressable by content, not by
 * insertion order.
 */
export function relationId(
  kind: RelationKind,
  fromProjectId: string,
  toProjectId: string,
  identifier: string,
): string {
  return createHash("sha256")
    .update(`${kind}|${fromProjectId}|${toProjectId}|${identifier.toLowerCase()}`)
    .digest("hex")
    .slice(0, 16);
}
