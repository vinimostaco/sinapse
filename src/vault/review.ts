import fs from "node:fs/promises";
import path from "node:path";
import { writeFileAtomic } from "../core/atomicWrite.js";
import { sha256 } from "../core/hash.js";
import { parseFrontmatter, serializeFrontmatter } from "./frontmatter.js";
import {
  extractRegion,
  normalizeForHash,
  regionBlockRegex,
  sanitizeRegionContent,
  wrapRegion,
} from "./regions.js";
import type { NoteStatus } from "./types.js";

export interface ConflictNote {
  /** Path relative to the vault root. */
  relPath: string;
  title: string;
  generatedAt: string | null;
  currentGenerated: string;
  proposed: string;
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const CONFLICT_CALLOUT =
  "> [!warning] O codigo-fonte mudou mas esta nota foi editada manualmente — revise a atualizacao proposta abaixo (`sinapse review`).";

async function* walkMarkdown(dir: string, base = dir): AsyncGenerator<string> {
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

    const { data, body } = parseFrontmatter(raw);
    const meta = (data as { sinapse?: { status?: NoteStatus; generated_at?: string } } | null)?.sinapse;
    if (meta?.status !== "conflict") continue;

    const proposed = extractRegion(body, "proposed");
    if (!proposed) continue;

    conflicts.push({
      relPath,
      title: body.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? relPath,
      generatedAt: meta.generated_at ?? null,
      currentGenerated: extractRegion(body, "generated") ?? "",
      proposed,
    });
  }

  conflicts.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return conflicts;
}

function stripProposedBlock(body: string): string {
  return body
    .replace(regionBlockRegex("proposed"), "")
    .replace(new RegExp(`${escapeRegex(CONFLICT_CALLOUT)}\\r?\\n`), "")
    .replace(/(\r?\n){3,}/g, "\n\n");
}

async function rewrite(
  vaultPath: string,
  relPath: string,
  transform: (body: string, meta: Record<string, unknown>) => { body: string; meta: Record<string, unknown> },
): Promise<void> {
  const full = path.join(vaultPath, relPath);
  const raw = await fs.readFile(full, "utf8");
  const { data, body } = parseFrontmatter(raw);
  if (!data) throw new Error(`Nota sem frontmatter do Sinapse: ${relPath}`);

  const result = transform(body, data);
  await writeFileAtomic(full, `${serializeFrontmatter(result.meta)}\n${result.body.trim()}\n`);
}

/**
 * Accept: the proposed content becomes the generated region, and note_hash is
 * re-anchored to it so the next scan sees a clean, non-conflicting note.
 */
export async function acceptProposed(vaultPath: string, relPath: string): Promise<void> {
  await rewrite(vaultPath, relPath, (body, meta) => {
    const proposed = extractRegion(body, "proposed");
    if (!proposed) throw new Error(`Nota nao tem bloco proposto: ${relPath}`);

    const withoutProposed = stripProposedBlock(body);
    const newBody = withoutProposed.replace(
      regionBlockRegex("generated"),
      `${wrapRegion("generated", proposed)}\n`,
    );

    const sinapse = { ...((meta.sinapse as Record<string, unknown>) ?? {}) };
    sinapse.note_hash = sha256(normalizeForHash(sanitizeRegionContent(proposed)));
    sinapse.status = "current" satisfies NoteStatus;

    return { body: newBody, meta: { ...meta, sinapse } };
  });
}

/**
 * Reject: drop the proposal and mark the note user-override, so the user's
 * hand-written version stands and future scans keep proposing rather than
 * silently reverting it.
 */
export async function rejectProposed(vaultPath: string, relPath: string): Promise<void> {
  await rewrite(vaultPath, relPath, (body, meta) => {
    const newBody = stripProposedBlock(body);
    const currentGenerated = extractRegion(newBody, "generated") ?? "";

    const sinapse = { ...((meta.sinapse as Record<string, unknown>) ?? {}) };
    sinapse.note_hash = sha256(normalizeForHash(currentGenerated));
    sinapse.status = "user-override" satisfies NoteStatus;

    return { body: newBody, meta: { ...meta, sinapse } };
  });
}
