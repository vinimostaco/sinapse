import { sha256 } from "../core/hash.js";
import { parseFrontmatter, serializeFrontmatter } from "./frontmatter.js";
import { extractRegion } from "./regions.js";
import { renderNoteBody } from "./templates.js";
import type { GeneratedNoteInput, NoteStatus } from "./types.js";

interface SinapseFrontmatterShape {
  sinapse?: {
    note_hash?: string;
    status?: NoteStatus;
  };
}

/**
 * The reconciliation state machine from plan.md: regenerating a note never
 * silently clobbers a hand-edit. Detection works by comparing the hash of the
 * generated region as it exists on disk against the note_hash Sinapse itself
 * recorded last time it wrote the file — a mismatch means the user (not
 * Sinapse) touched that region since.
 */
export function reconcileNote(
  input: GeneratedNoteInput,
  existingRaw: string | null,
  reconcileStrategy: "propose" | "auto",
): { content: string; status: NoteStatus } {
  const newGeneratedHash = sha256(input.generatedBody.trim());

  if (!existingRaw) {
    return {
      status: "current",
      content: buildFile(input, {
        generatedMarkdown: input.generatedBody,
        userMarkdown: null,
        proposedMarkdown: null,
        noteHash: newGeneratedHash,
        status: "current",
      }),
    };
  }

  const { data, body } = parseFrontmatter(existingRaw);
  const frontmatter = data as SinapseFrontmatterShape | null;
  const storedNoteHash = frontmatter?.sinapse?.note_hash;
  const currentGeneratedRegion = extractRegion(body, "generated") ?? "";
  const currentGeneratedHash = sha256(currentGeneratedRegion.trim());
  const userMarkdown = extractRegion(body, "user");
  const userEditedGeneratedRegion =
    storedNoteHash !== undefined && storedNoteHash !== currentGeneratedHash;
  // Once a note is in conflict or user-override, its generated region belongs
  // to the user until `sinapse review` says otherwise. This flag can't be
  // derived from note_hash alone: writing a conflict re-anchors note_hash to
  // the user's own text, which would make the very next scan mistake the note
  // for untouched-and-safe and overwrite exactly what we set out to protect.
  const status = frontmatter?.sinapse?.status;
  const noteIsUserOwned = status === "user-override" || status === "conflict";
  const mustPropose = userEditedGeneratedRegion || noteIsUserOwned;

  if (reconcileStrategy === "auto" || !mustPropose) {
    if (newGeneratedHash === currentGeneratedHash) {
      // Nothing actually changed — return the file byte-for-byte so the
      // caller can skip the write instead of bumping generated_at on every
      // scan for no reason (that would churn the vault/sync on every run).
      return { status: "current", content: existingRaw };
    }
    // Fast path: either the user opted into always-overwrite, or nothing
    // hand-edited needs protecting — safe to regenerate silently.
    return {
      status: "current",
      content: buildFile(input, {
        generatedMarkdown: input.generatedBody,
        userMarkdown,
        proposedMarkdown: null,
        noteHash: newGeneratedHash,
        status: "current",
      }),
    };
  }

  if (newGeneratedHash === currentGeneratedHash) {
    // Regenerated content is identical to what's already there (e.g. the
    // user's edit happened to converge back) — nothing to propose.
    return { status: "user-override", content: existingRaw };
  }

  const existingProposed = extractRegion(body, "proposed");
  if (existingProposed !== null && existingProposed.trim() === input.generatedBody.trim()) {
    // The same proposal is already pending review — leave the file untouched
    // so a watching daemon doesn't rewrite conflicted notes on every scan.
    return { status: "conflict", content: existingRaw };
  }

  // Hand-edited region + changed source: never overwrite. Keep the existing
  // generated region (and its hash) exactly as-is, and surface the new
  // content as a proposal the user reviews explicitly.
  return {
    status: "conflict",
    content: buildFile(input, {
      generatedMarkdown: currentGeneratedRegion,
      userMarkdown,
      proposedMarkdown: input.generatedBody,
      noteHash: currentGeneratedHash,
      status: "conflict",
    }),
  };
}

function buildFile(
  input: GeneratedNoteInput,
  opts: {
    generatedMarkdown: string;
    userMarkdown: string | null;
    proposedMarkdown: string | null;
    noteHash: string;
    status: NoteStatus;
  },
): string {
  const frontmatter = serializeFrontmatter({
    sinapse: {
      managed: true,
      source_paths: input.sourcePaths,
      source_hash: input.sourceHash,
      note_hash: opts.noteHash,
      generated_at: input.generatedAt,
      generated_by: input.generatedBy,
      status: opts.status,
      schema_version: 1,
    },
    tags: input.tags,
  });

  const body = renderNoteBody({
    generatedMarkdown: opts.generatedMarkdown,
    userMarkdown: opts.userMarkdown,
    proposedMarkdown: opts.proposedMarkdown,
  });

  return `${frontmatter}\n# ${input.title}\n\n${body}`;
}
