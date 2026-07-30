import yaml from "js-yaml";
import { sanitizeRegionContent, type RegionName } from "./regions.js";

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n?---\r?\n?/;

export interface SplitNote {
  /** Raw YAML text between the --- fences, exactly as written. */
  frontmatterRaw: string | null;
  body: string;
}

/**
 * Surgical note editing.
 *
 * Rebuilding a note from a template destroyed anything the template did not know
 * about: every user-added frontmatter property, a renamed H1, sections the user
 * added outside the delimited regions. The region markers are HTML comments that
 * Obsidian hides, so users cannot even see where the "safe zone" ends.
 * Everything here therefore edits the existing text in place and touches nothing
 * else — in particular, no operation may ever scan the whole note for something
 * to remove or rewrite.
 */
export function splitNote(raw: string): SplitNote {
  const match = raw.match(FRONTMATTER_RE);
  if (!match) return { frontmatterRaw: null, body: raw };
  return { frontmatterRaw: match[1], body: raw.slice(match[0].length) };
}

export function joinNote(frontmatterRaw: string | null, body: string): string {
  if (frontmatterRaw === null) return body;
  return `---\n${frontmatterRaw.replace(/\r\n/g, "\n").replace(/\n+$/, "")}\n---\n${body}`;
}

/**
 * Replaces only the `sinapse:` mapping inside the frontmatter, leaving every
 * other key as untouched raw text.
 *
 * Deliberately not a parse → merge → dump round-trip: js-yaml re-types values on
 * the way out (`created: 2024-01-05` becomes a full timestamp, `cotacao: 0755`
 * loses its leading zero, `publicado: yes` becomes the string 'yes'), silently
 * changing the meaning of properties Dataview or templates depend on.
 */
export function replaceSinapseBlock(
  frontmatterRaw: string | null,
  sinapse: Record<string, unknown>,
): string {
  const dumped = yaml.dump({ sinapse }, { lineWidth: 100 }).replace(/\n+$/, "");
  if (frontmatterRaw === null || frontmatterRaw.trim() === "") return dumped;

  const lines = frontmatterRaw.replace(/\r\n/g, "\n").split("\n");
  const startIdx = lines.findIndex((l) => /^sinapse:/.test(l));
  if (startIdx === -1) return `${dumped}\n${lines.join("\n")}`;

  // The block ends at the next line that starts a new top-level key.
  let endIdx = startIdx + 1;
  while (endIdx < lines.length && (lines[endIdx] === "" || /^[\s\t]/.test(lines[endIdx]))) {
    endIdx++;
  }

  // No whole-frontmatter cleanup pass: collapsing blank runs here rewrote the
  // inside of a user's block scalar (`descricao: |`), silently changing a value
  // they authored.
  return [...lines.slice(0, startIdx), dumped, ...lines.slice(endIdx)].join("\n");
}

/** Reads the `sinapse:` metadata, or null when the frontmatter cannot be parsed. */
export function readSinapseMeta(frontmatterRaw: string | null): Record<string, unknown> | null {
  if (frontmatterRaw === null) return null;
  try {
    const data = yaml.load(frontmatterRaw) as Record<string, unknown> | null;
    const meta = data?.sinapse;
    return meta && typeof meta === "object" && !Array.isArray(meta)
      ? (meta as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function regionRegexCapturing(name: RegionName): RegExp {
  return new RegExp(
    `(<!-- sinapse:${name}:start -->\\r?\\n)([\\s\\S]*?)((?:\\r?\\n)?<!-- sinapse:${name}:end -->)`,
  );
}

export function hasRegion(body: string, name: RegionName): boolean {
  return regionRegexCapturing(name).test(body);
}

/**
 * Swaps a region's inner content, keeping the surrounding text byte-identical.
 * Returns null when the region is absent — the caller must then refuse to write
 * rather than invent a replacement.
 */
export function replaceRegionContent(
  body: string,
  name: RegionName,
  content: string,
): string | null {
  const re = regionRegexCapturing(name);
  if (!re.test(body)) return null;
  const replacement = sanitizeRegionContent(content.trim());
  // A replacer function, not a string: `$&`, `$'` and `` $` `` inside AI prose
  // would otherwise be interpreted as substitution patterns and splice unrelated
  // parts of the note into the region.
  return body.replace(re, (_full, open: string, _old: string, close: string) => {
    const closer = close.startsWith("\n") || close.startsWith("\r") ? close : `\n${close}`;
    return `${open}${replacement}${closer}`;
  });
}

/**
 * Matches the callout together with the proposed block it belongs to. Removing
 * the callout by filtering the whole body deleted an identical line a user had
 * legitimately written inside their own region — on the ordinary regeneration
 * path, not just on review.
 */
function proposedBlockWithCallout(calloutLine: string): RegExp {
  const escaped = calloutLine.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    `(?:\\r?\\n)*(?:${escaped}(?:\\r?\\n)*)?<!-- sinapse:proposed:start -->\\r?\\n[\\s\\S]*?(?:\\r?\\n)?<!-- sinapse:proposed:end -->(?:\\r?\\n)*`,
  );
}

export function removeProposedRegion(body: string, calloutLine: string): string {
  const re = proposedBlockWithCallout(calloutLine);
  if (!re.test(body)) return body;
  // Leave exactly one blank line where the block was, so repeated
  // propose → remove cycles do not accumulate newlines and rewrite the file
  // (churn on a synced vault) every single scan.
  return body.replace(re, "\n\n");
}

/** Inserts the proposal immediately after the generated block, touching nothing else. */
export function insertProposedRegion(
  body: string,
  content: string,
  calloutLine: string,
): string | null {
  const genRe = regionRegexCapturing("generated");
  if (!genRe.test(body)) return null;
  const block = [
    calloutLine,
    "",
    "<!-- sinapse:proposed:start -->",
    sanitizeRegionContent(content.trim()),
    "<!-- sinapse:proposed:end -->",
  ].join("\n");
  return body.replace(genRe, (full) => `${full}\n\n${block}`);
}
