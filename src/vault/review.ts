import fs from "node:fs/promises";
import path from "node:path";
import { writeFileAtomic } from "../core/atomicWrite.js";
import { sha256 } from "../core/hash.js";
import { CONFLICT_CALLOUT } from "./callout.js";
import {
  joinNote,
  readSinapseMeta,
  removeProposedRegion,
  replaceRegionContent,
  replaceSinapseBlock,
  splitNote,
} from "./noteFile.js";
import { extractRegion, normalizeForHash, sanitizeRegionContent } from "./regions.js";
import type { NoteStatus } from "./types.js";

export interface ConflictNote {
  /** Path relative to the vault root. */
  relPath: string;
  title: string;
  generatedAt: string | null;
  currentGenerated: string;
  proposed: string;
}

/** Exported for the search sweep, which needs the same enumeration listConflicts uses. */
export async function* walkMarkdown(dir: string, base = dir): AsyncGenerator<string> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      yield* walkMarkdown(full, base);
    } else if (entry.name.endsWith(".md")) {
      yield path.relative(base, full);
    }
  }
}

/** Finds every Sinapse-managed note currently sitting in the `conflict` state. */
export async function listConflicts(vaultPath: string): Promise<ConflictNote[]> {
  const conflicts: ConflictNote[] = [];

  for await (const relPath of walkMarkdown(vaultPath)) {
    const raw = await fs.readFile(path.join(vaultPath, relPath), "utf8").catch(() => null);
    if (!raw) continue;

    const { frontmatterRaw, body } = splitNote(raw);
    const meta = readSinapseMeta(frontmatterRaw);
    if (meta?.status !== "conflict") continue;

    const proposed = extractRegion(body, "proposed");
    // Compared against null, not falsiness: an empty-but-present block still
    // counts, otherwise the note stays stuck in a conflict the user can neither
    // see nor clear.
    if (proposed === null) continue;

    conflicts.push({
      relPath,
      title: body.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? relPath,
      generatedAt: typeof meta.generated_at === "string" ? meta.generated_at : null,
      currentGenerated: extractRegion(body, "generated") ?? "",
      proposed,
    });
  }

  conflicts.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return conflicts;
}

async function rewrite(
  vaultPath: string,
  relPath: string,
  transform: (body: string) => { body: string; sinapse: Record<string, unknown> },
): Promise<void> {
  const full = path.join(vaultPath, relPath);
  const raw = await fs.readFile(full, "utf8");
  const { frontmatterRaw, body } = splitNote(raw);

  const meta = readSinapseMeta(frontmatterRaw);
  if (!meta) throw new Error(`Nota sem metadados legiveis do Sinapse: ${relPath}`);

  const result = transform(body);
  // Only the `sinapse` block is rewritten; every other frontmatter key stays as
  // the user's raw text (see noteFile.replaceSinapseBlock).
  await writeFileAtomic(
    full,
    joinNote(replaceSinapseBlock(frontmatterRaw, { ...meta, ...result.sinapse }), result.body),
  );
}

/**
 * Accept: the proposed content becomes the generated region, and note_hash is
 * re-anchored to it so the next scan sees a clean, non-conflicting note.
 */
export async function acceptProposed(vaultPath: string, relPath: string): Promise<void> {
  await rewrite(vaultPath, relPath, (body) => {
    const proposed = extractRegion(body, "proposed");
    if (proposed === null) throw new Error(`Nota nao tem bloco proposto: ${relPath}`);

    const withoutProposed = removeProposedRegion(body, CONFLICT_CALLOUT);
    const nextBody = replaceRegionContent(withoutProposed, "generated", proposed);
    // Refuse instead of silently dropping the accepted content: a no-op replace
    // used to leave the note with no generated region at all, and a note_hash
    // describing text that existed nowhere in the file.
    if (nextBody === null) {
      throw new Error(
        `Nota ${relPath} nao tem uma regiao gerada intacta para receber a proposta. Ajuste os delimitadores no Obsidian e tente de novo.`,
      );
    }

    return {
      body: nextBody,
      sinapse: {
        note_hash: sha256(normalizeForHash(sanitizeRegionContent(proposed))),
        status: "current" satisfies NoteStatus,
      },
    };
  });
}

/**
 * Reject: drop the proposal and mark the note user-override, so the user's
 * hand-written version stands and future scans keep proposing rather than
 * silently reverting it.
 */
export async function rejectProposed(vaultPath: string, relPath: string): Promise<void> {
  await rewrite(vaultPath, relPath, (body) => {
    if (extractRegion(body, "proposed") === null) {
      throw new Error(`Nota nao tem bloco proposto para rejeitar: ${relPath}`);
    }

    const nextBody = removeProposedRegion(body, CONFLICT_CALLOUT);
    const currentGenerated = extractRegion(nextBody, "generated") ?? "";

    return {
      body: nextBody,
      sinapse: {
        note_hash: sha256(normalizeForHash(currentGenerated)),
        status: "user-override" satisfies NoteStatus,
      },
    };
  });
}
