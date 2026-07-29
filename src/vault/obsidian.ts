import fs from "node:fs/promises";
import path from "node:path";
import { writeFileAtomic } from "../core/atomicWrite.js";
import { reconcileNote } from "./reconcile.js";
import type { GeneratedNoteInput, ReconcileOutcome, VaultBackend } from "./types.js";

/**
 * The only VaultBackend implementation in v1 (see constitution — Obsidian-only
 * storage for now). Deliberately defined behind the VaultBackend interface so
 * a Phase 3 backend is additive rather than a rewrite.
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
}
