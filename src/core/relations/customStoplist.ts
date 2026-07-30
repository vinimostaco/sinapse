import fs from "node:fs/promises";
import { RELATIONS_STOPLIST_PATH } from "../paths.js";
import { writeJsonAtomic } from "../atomicWrite.js";
import { ensureSinapseHome } from "../config.js";

async function readJson<T>(filePath: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await fs.readFile(filePath, "utf8")) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    return fallback;
  }
}

/**
 * User/AI-extended identifier stoplist, layered on top of the hardcoded
 * IDENTIFIER_STOPLIST in identifierPatterns.ts. Populated when the "rejeitar"
 * flow in RelationsReviewApp classifies a rejection as "generic-identifier" —
 * from then on, that identifier stops proposing candidates for ANY project
 * pair, not just the one it was rejected for.
 */
export async function loadCustomStoplist(): Promise<string[]> {
  return readJson<string[]>(RELATIONS_STOPLIST_PATH, []);
}

export async function addToCustomStoplist(identifier: string): Promise<void> {
  const normalized = identifier.trim().toLowerCase();
  if (!normalized) return;
  const current = await loadCustomStoplist();
  if (current.includes(normalized)) return;
  await ensureSinapseHome();
  await writeJsonAtomic(RELATIONS_STOPLIST_PATH, [...current, normalized]);
}
