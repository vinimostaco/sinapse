export type NoteStatus = "current" | "stale" | "conflict" | "user-override";

const NOTE_STATUSES: readonly string[] = ["current", "stale", "conflict", "user-override"];

/**
 * Narrows a value read back from storage. Shared by both backends so an unknown
 * string (a hand-edited frontmatter, a renamed Notion select option) becomes
 * null in one place instead of being cast blindly in two.
 */
export function asNoteStatus(value: unknown): NoteStatus | null {
  return typeof value === "string" && NOTE_STATUSES.includes(value) ? (value as NoteStatus) : null;
}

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

/**
 * A note read back for consumption, with the reconciliation state that says how
 * much to trust it.
 *
 * Exists because reading a note and knowing whether it is current are the same
 * question for a consumer, and only the backend can answer the second: Obsidian
 * keeps that state in YAML frontmatter, Notion in database properties. A caller
 * that read `readNoteRaw` and parsed frontmatter itself would work on Obsidian
 * and silently report "unknown" on Notion, whose raw read is markdown rendered
 * from blocks and carries no frontmatter at all.
 */
export interface StoredNote {
  relPath: string;
  title: string;
  /** Content of the Sinapse-authored region, without delimiters. */
  generated: string;
  /**
   * The user's own prose, kept apart rather than concatenated: it is the more
   * authoritative half (a human wrote it deliberately) and a consumer should be
   * able to tell the two sources apart. Null when the note has no user section.
   */
  userNotes: string | null;
  /** Null when the note carries no Sinapse metadata — treat as "not ours". */
  status: NoteStatus | null;
  generatedAt: string | null;
  generatedBy: string | null;
}

export interface NoteSearchHit {
  relPath: string;
  title: string;
  status: NoteStatus | null;
  generatedAt: string | null;
  /** Text around the first match, for deciding whether to open the note. */
  excerpt: string;
  /** Whether the match is in Sinapse's text or in the user's own section. */
  origem: "gerado" | "anotacao-do-usuario";
}

export interface NoteSearchResult {
  hits: NoteSearchHit[];
  /** Notes actually examined — not the vault total when the sweep was capped. */
  scanned: number;
  /**
   * True when the sweep stopped before covering everything. Reported rather
   * than swallowed: silent truncation reads as "nothing else matched", which
   * is a different and much worse answer than "I did not finish looking".
   */
  truncated: boolean;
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

  /**
   * Reads a note together with its reconciliation state. Null when absent.
   * `readNoteRaw` stays for callers that only need the text (reconciliation
   * itself, which must see the file byte for byte).
   */
  readNote(relPath: string): Promise<StoredNote | null>;

  /**
   * Full-text sweep over the notes this backend holds.
   *
   * On the interface because cost differs by an order of magnitude per backend:
   * a folder of markdown is a local walk, while Notion needs one paced request
   * per note to see its body. Only the backend can decide where to stop, and
   * `NoteSearchResult.truncated` is how it admits that it did.
   */
  searchNotes(query: string, opts?: { limit?: number; maxNotes?: number }): Promise<NoteSearchResult>;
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
