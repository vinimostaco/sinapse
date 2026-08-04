import fs from "node:fs/promises";
import path from "node:path";
import { writeFileAtomic } from "../core/atomicWrite.js";
import { readSinapseMeta, splitNote } from "./noteFile.js";
import { reconcileNote } from "./reconcile.js";
import { extractRegion } from "./regions.js";
import { acceptProposed, listConflicts, rejectProposed, walkMarkdown } from "./review.js";
import { DEFAULT_SEARCH_LIMIT, firstHit } from "./search.js";
import { USER_REGION_PLACEHOLDER } from "./templates.js";
import { asNoteStatus } from "./types.js";
import type {
  ConflictNote,
  GeneratedNoteInput,
  NoteSearchHit,
  NoteSearchResult,
  ReconcileOutcome,
  StoredNote,
  VaultBackend,
} from "./types.js";

function asString(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * The reference VaultBackend: a folder of markdown files, reconciled by hashing
 * the delimited generated region. The Notion backend alongside it cannot reuse
 * that machinery — see notion/backend.ts for why — which is what the interface
 * was defined up front to allow.
 */
export class ObsidianVaultBackend implements VaultBackend {
  constructor(private readonly vaultPath: string) {}

  async init(): Promise<void> {
    await fs.mkdir(this.vaultPath, { recursive: true });
    await fs.mkdir(path.join(this.vaultPath, ".obsidian"), { recursive: true });
  }

  async readNoteRaw(relPath: string): Promise<string | null> {
    try {
      return await fs.readFile(path.join(this.vaultPath, relPath), "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }
  }

  async readNote(relPath: string): Promise<StoredNote | null> {
    const raw = await this.readNoteRaw(relPath);
    if (raw === null) return null;

    const { frontmatterRaw, body } = splitNote(raw);
    const meta = readSinapseMeta(frontmatterRaw);
    // The placeholder is Sinapse's own invitation to write, not something the
    // user wrote — reporting it as their notes would invent authorship.
    const userRegion = extractRegion(body, "user")?.trim();
    const userNotes = userRegion === USER_REGION_PLACEHOLDER ? "" : userRegion;

    return {
      relPath,
      title: body.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? relPath,
      // A note whose delimiters were damaged reads as empty rather than falling
      // back to the whole body: the raw text would carry frontmatter, markers
      // and the user's own section as if Sinapse had authored all of it.
      generated: extractRegion(body, "generated")?.trim() ?? "",
      userNotes: userNotes ? userNotes : null,
      status: asNoteStatus(meta?.status),
      generatedAt: asString(meta?.generated_at),
      generatedBy: asString(meta?.generated_by),
    };
  }

  /**
   * Local walk over every `.md` in the vault. No cap by default: reading a
   * folder of markdown is cheap, and capping would report `truncated` on a
   * search that in fact covered everything.
   */
  async searchNotes(
    query: string,
    opts: { limit?: number; maxNotes?: number } = {},
  ): Promise<NoteSearchResult> {
    const limit = opts.limit ?? DEFAULT_SEARCH_LIMIT;
    const hits: NoteSearchHit[] = [];
    let scanned = 0;
    let truncated = false;

    for await (const relPath of walkMarkdown(this.vaultPath)) {
      if (opts.maxNotes !== undefined && scanned >= opts.maxNotes) {
        truncated = true;
        break;
      }
      scanned++;

      const note = await this.readNote(relPath);
      if (!note) continue;

      const hit = firstHit(note, query);
      if (!hit) continue;

      hits.push(hit);
      // Stop at the limit, but say the sweep was cut short — the caller must be
      // able to tell "these are all the matches" from "these are the first N".
      if (hits.length >= limit) {
        truncated = true;
        break;
      }
    }

    return { hits, scanned, truncated };
  }

  async writeNote(
    input: GeneratedNoteInput,
    opts: { reconcileStrategy: "propose" | "auto" },
  ): Promise<ReconcileOutcome> {
    const existing = await this.readNoteRaw(input.relPath);
    const { content, status } = reconcileNote(input, existing, opts.reconcileStrategy);

    if (existing === content) {
      return { relPath: input.relPath, status, wrote: false };
    }

    await writeFileAtomic(path.join(this.vaultPath, input.relPath), content);
    return { relPath: input.relPath, status, wrote: true };
  }

  listConflicts(): Promise<ConflictNote[]> {
    return listConflicts(this.vaultPath);
  }

  acceptProposed(relPath: string): Promise<void> {
    return acceptProposed(this.vaultPath, relPath);
  }

  rejectProposed(relPath: string): Promise<void> {
    return rejectProposed(this.vaultPath, relPath);
  }
}
