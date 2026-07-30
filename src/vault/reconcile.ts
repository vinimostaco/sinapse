import { sha256 } from "../core/hash.js";
import { CONFLICT_CALLOUT } from "./callout.js";
import {
  hasRegion,
  insertProposedRegion,
  joinNote,
  readSinapseMeta,
  removeProposedRegion,
  replaceRegionContent,
  replaceSinapseBlock,
  splitNote,
} from "./noteFile.js";
import { extractRegion, normalizeForHash, sanitizeRegionContent } from "./regions.js";
import { renderNewNote } from "./templates.js";
import type { GeneratedNoteInput, NoteStatus } from "./types.js";

function buildMeta(
  input: GeneratedNoteInput,
  noteHash: string,
  status: NoteStatus,
  existing: Record<string, unknown> | null = null,
) {
  return {
    // Spread first so unknown keys survive: rebuilding this mapping from scratch
    // deleted anything a newer schema_version (or the user) had put under
    // `sinapse:` — review.ts already preserved them, so the two write paths
    // disagreed about who owns the block.
    ...(existing ?? {}),
    managed: true,
    source_paths: input.sourcePaths,
    source_hash: input.sourceHash,
    note_hash: noteHash,
    generated_at: input.generatedAt,
    generated_by: input.generatedBy,
    status,
    schema_version: 1,
  };
}

/**
 * The reconciliation state machine: regenerating a note never silently clobbers
 * a hand-edit.
 *
 * Two rules earned the hard way:
 *  - Edit in place. Rebuilding from a template deleted user frontmatter keys, a
 *    renamed heading, and any section the user added outside the regions.
 *  - Fail closed. When the note cannot be understood (unparseable frontmatter,
 *    missing note_hash, damaged delimiters) the safe assumption is that it is the
 *    user's, not ours. Failing open overwrote exactly what this exists to protect.
 */
export function reconcileNote(
  input: GeneratedNoteInput,
  existingRaw: string | null,
  reconcileStrategy: "propose" | "auto",
): { content: string; status: NoteStatus } {
  const generatedBody = sanitizeRegionContent(input.generatedBody);
  const newGeneratedHash = sha256(normalizeForHash(generatedBody));

  if (!existingRaw) {
    return {
      status: "current",
      content: renderNewNote(input, generatedBody, buildMeta(input, newGeneratedHash, "current")),
    };
  }

  const { frontmatterRaw, body } = splitNote(existingRaw);
  const meta = readSinapseMeta(frontmatterRaw);
  const storedNoteHash = typeof meta?.note_hash === "string" ? meta.note_hash : undefined;
  const status = typeof meta?.status === "string" ? (meta.status as NoteStatus) : undefined;

  const currentGeneratedRegion = extractRegion(body, "generated");
  // A duplicated delimiter (sync-merge artifact) means the non-global regex only
  // ever touches the first copy, leaving a second one stale forever — that is
  // corruption the state machine can't repair, so treat it the same as a
  // damaged region rather than silently editing just one of the two.
  const startCount = (body.match(/<!-- sinapse:generated:start -->/g) ?? []).length;
  const generatedRegionIntact =
    currentGeneratedRegion !== null && hasRegion(body, "generated") && startCount === 1;
  const currentGeneratedHash = generatedRegionIntact
    ? sha256(normalizeForHash(currentGeneratedRegion))
    : null;

  // Any of these means we cannot prove the region is still ours.
  const cannotVerify = meta === null || storedNoteHash === undefined || !generatedRegionIntact;
  const userEditedRegion = currentGeneratedHash !== null && storedNoteHash !== currentGeneratedHash;
  const noteIsUserOwned = status === "user-override" || status === "conflict";
  const mustPropose = cannotVerify || userEditedRegion || noteIsUserOwned;

  if (reconcileStrategy === "auto" || !mustPropose) {
    if (newGeneratedHash === currentGeneratedHash) {
      // Nothing changed — return byte-identical so the caller skips the write and
      // a synced vault sees no churn.
      return { status: "current", content: existingRaw };
    }
    const nextBody = replaceRegionContent(body, "generated", generatedBody);
    if (nextBody === null) {
      // `auto` reached a note whose region is unusable; refuse rather than guess.
      return { status: "conflict", content: existingRaw };
    }
    return {
      status: "current",
      content: joinNote(
        replaceSinapseBlock(frontmatterRaw, buildMeta(input, newGeneratedHash, "current", meta)),
        removeProposedRegion(nextBody, CONFLICT_CALLOUT),
      ),
    };
  }

  if (currentGeneratedHash !== null && newGeneratedHash === currentGeneratedHash) {
    // The user's edit happens to match what we would generate — nothing to
    // propose. Only rewrite the file when the status actually changes, so a
    // note that is already user-override doesn't get rewritten every scan.
    if (status === "user-override" || meta === null) {
      return { status: "user-override", content: existingRaw };
    }
    return {
      status: "user-override",
      content: joinNote(
        replaceSinapseBlock(
          frontmatterRaw,
          buildMeta(input, currentGeneratedHash, "user-override", meta),
        ),
        removeProposedRegion(body, CONFLICT_CALLOUT),
      ),
    };
  }

  const existingProposed = extractRegion(body, "proposed");
  if (
    existingProposed !== null &&
    normalizeForHash(existingProposed) === normalizeForHash(generatedBody)
  ) {
    // Same proposal already pending review; leave the file alone.
    return { status: "conflict", content: existingRaw };
  }

  if (generatedBody.trim() === "") {
    // An empty proposal would write an empty block that `sinapse review` skips,
    // stranding the note in a conflict nobody can see or clear.
    return { status: status ?? "conflict", content: existingRaw };
  }

  // Replace an outdated proposal, or insert a new one after the generated block.
  const withoutOld = existingProposed !== null ? removeProposedRegion(body, CONFLICT_CALLOUT) : body;
  const proposedBody = insertProposedRegion(withoutOld, generatedBody, CONFLICT_CALLOUT);
  if (proposedBody === null) {
    // No usable generated block to anchor a proposal to. Writing anything here
    // risks losing the user's text, and the note is already flagged.
    return { status: "conflict", content: existingRaw };
  }

  // note_hash keeps describing what is on disk, so the next scan still sees the
  // region as the user's.
  const anchorHash = currentGeneratedHash ?? storedNoteHash ?? newGeneratedHash;
  return {
    status: "conflict",
    content: joinNote(
      replaceSinapseBlock(frontmatterRaw, buildMeta(input, anchorHash, "conflict", meta)),
      proposedBody,
    ),
  };
}
