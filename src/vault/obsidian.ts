import fs from "node:fs/promises";
import path from "node:path";
import { writeFileAtomic } from "../core/atomicWrite.js";
import { readSinapseMeta, splitNote } from "./noteFile.js";
import { reconcileNote } from "./reconcile.js";
import { extractRegion } from "./regions.js";
import { acceptProposed, listConflicts, rejectProposed } from "./review.js";
import { USER_REGION_PLACEHOLDER } from "./templates.js";
import { asNoteStatus } from "./types.js";
import type {
  ConflictNote,
  GeneratedNoteInput,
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
