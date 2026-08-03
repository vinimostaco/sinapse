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

/** A note whose generated block was hand-edited while the source moved on. */
export interface ConflictNote {
  /** Stable identifier of the note within the backend. */
  relPath: string;
  title: string;
  generatedAt: string | null;
  currentGenerated: string;
  proposed: string;
}

export interface VaultBackend {
  init(): Promise<void>;
  readNoteRaw(relPath: string): Promise<string | null>;
  writeNote(
    input: GeneratedNoteInput,
    opts: { reconcileStrategy: "propose" | "auto" },
  ): Promise<ReconcileOutcome>;

  /**
   * Conflict review lives on the backend rather than beside it: `sinapse review`
   * used to walk the vault directory itself, which silently returns nothing for
   * any backend that isn't a folder of markdown files.
   */
  listConflicts(): Promise<ConflictNote[]>;
  /** Promotes the proposed content over the generated block. */
  acceptProposed(relPath: string): Promise<void>;
  /** Discards the proposal and marks the note as the user's. */
  rejectProposed(relPath: string): Promise<void>;
}
