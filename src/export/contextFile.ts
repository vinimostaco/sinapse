import fs from "node:fs/promises";
import path from "node:path";
import { writeFileAtomic } from "../core/atomicWrite.js";
import { sha256 } from "../core/hash.js";
import { hasRegion, replaceRegionContent } from "../vault/noteFile.js";
import { extractRegion, normalizeForHash, wrapRegion } from "../vault/regions.js";

/**
 * The two agent-context conventions, written with identical content.
 *
 * Different tools read different names, adoption is uneven, and nothing stops a
 * project from having both. Pointing one file at the other was rejected: it
 * depends on the agent following the pointer, which neither convention
 * guarantees. The content is derived and regenerable, so duplicating it is
 * cheap — and each file is an independent destination, never reconciled against
 * the other, which would make a third owner for the same text.
 */
export const CONTEXT_FILENAMES = ["CLAUDE.md", "AGENTS.md"] as const;

export type ExportAction = "created" | "appended" | "updated" | "unchanged" | "refused";

export interface ExportResult {
  filePath: string;
  action: ExportAction;
  /** Set only when refused — why, in a sentence the user can act on. */
  reason?: string;
  /** Hash of the region content now on disk; absent when nothing was written. */
  hash?: string;
}

async function readIfExists(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

/**
 * Writes the Sinapse region into one context file, preserving everything else.
 *
 * Inside the vault, a note missing its delimiters is a note we created and the
 * user mutilated, so the write is refused. Here "the file exists and has no
 * region of ours" is the *normal* first export, not damage — so the two cases
 * are told apart by whether Sinapse ever wrote to this exact path before
 * (`knownHash`), never by guessing from the file's content.
 *
 * Four outcomes, in order of the checks:
 *  1. No file            → create it with the region and nothing else.
 *  2. File, no region, never exported here → append, leaving the original bytes alone.
 *  3. File, no region, exported here before → refuse: the user deleted our markers.
 *  4. File with region   → replace its content, unless the user edited inside it.
 */
export async function writeContextFile(
  filePath: string,
  content: string,
  opts: { knownHash?: string; force?: boolean },
): Promise<ExportResult> {
  const body = content.trim();
  const hash = sha256(normalizeForHash(body));
  const existing = await readIfExists(filePath);

  if (existing === null) {
    await writeFileAtomic(filePath, `${wrapRegion("generated", body)}\n`);
    return { filePath, action: "created", hash };
  }

  if (!hasRegion(existing, "generated")) {
    if (opts.knownHash !== undefined && !opts.force) {
      return {
        filePath,
        action: "refused",
        reason:
          "o Sinapse ja escreveu aqui e os marcadores foram removidos — reescrever apagaria uma edicao deliberada. Use --force para recriar a secao.",
      };
    }
    const separator = existing.endsWith("\n") ? "\n" : "\n\n";
    await writeFileAtomic(filePath, `${existing}${separator}${wrapRegion("generated", body)}\n`);
    return { filePath, action: "appended", hash };
  }

  const current = extractRegion(existing, "generated");
  const currentHash = current === null ? null : sha256(normalizeForHash(current));

  if (currentHash === hash) return { filePath, action: "unchanged", hash };

  // Someone changed the region since we wrote it. Outside the vault there is no
  // `sinapse review` to propose into, so the only honest options are refusing or
  // being told explicitly to go ahead.
  const editedByUser =
    opts.knownHash === undefined ? currentHash !== null : currentHash !== opts.knownHash;
  if (editedByUser && !opts.force) {
    return {
      filePath,
      action: "refused",
      reason:
        "a secao do Sinapse foi editada a mao — sobrescrever perderia essa edicao. Mova o texto para fora dos marcadores, ou use --force.",
    };
  }

  const next = replaceRegionContent(existing, "generated", body);
  if (next === null) {
    // hasRegion said yes and the replace said no: the delimiters are damaged in
    // a way we cannot repair (a duplicated marker, most likely). Never guess.
    return {
      filePath,
      action: "refused",
      reason: "os marcadores do Sinapse estao duplicados ou corrompidos neste arquivo.",
    };
  }

  await writeFileAtomic(filePath, next);
  return { filePath, action: "updated", hash };
}

export function contextFilePaths(dir: string): string[] {
  return CONTEXT_FILENAMES.map((name) => path.join(dir, name));
}
