export type NoteStatus = "current" | "stale" | "conflict" | "user-override";

export interface GeneratedNoteInput {
  /** Path relative to the vault root, e.g. "Sinapse/my-project/_index.md". */
  relPath: string;
  title: string;
  tags: string[];
  sourcePaths: string[];
  sourceHash: string;
  generatedBy: string;
  generatedAt: string;
  /** Markdown for the generated region only — no frontmatter, no delimiters. */
  generatedBody: string;
}

export interface ReconcileOutcome {
  relPath: string;
  status: NoteStatus;
  wrote: boolean;
}

export interface VaultBackend {
  init(): Promise<void>;
  readNoteRaw(relPath: string): Promise<string | null>;
  writeNote(
    input: GeneratedNoteInput,
    opts: { reconcileStrategy: "propose" | "auto" },
  ): Promise<ReconcileOutcome>;
}
