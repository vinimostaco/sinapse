export type RegionName = "generated" | "user" | "proposed";

/**
 * Notes are edited by humans in Obsidian and may be synced across machines, so
 * a file can come back with CRLF endings. Matching only "\n" would make region
 * extraction fail and every scan would report a bogus conflict, so every
 * delimiter match tolerates both endings.
 *
 * The newline before the end marker is optional so an EMPTY region still
 * matches. Requiring it made a note whose generated text the user had cleared
 * unrecoverable: nothing matched, so nothing could ever be written to it again.
 */
function regionRegex(name: RegionName): RegExp {
  return new RegExp(
    `<!-- sinapse:${name}:start -->\\r?\\n([\\s\\S]*?)(?:\\r?\\n)?<!-- sinapse:${name}:end -->`,
  );
}

/** Matches the whole block including its delimiters (used to strip a region). */
export function regionBlockRegex(name: RegionName): RegExp {
  return new RegExp(
    `<!-- sinapse:${name}:start -->\\r?\\n[\\s\\S]*?(?:\\r?\\n)?<!-- sinapse:${name}:end -->`,
  );
}

/**
 * Neutralizes Sinapse delimiters appearing inside content. The AI is asked to
 * describe codebases, so it can legitimately emit these markers (analyzing
 * Sinapse itself does). Left intact they would close a region early, spilling
 * content outside it and pinning the note in permanent false conflict.
 * Rewriting the colon as an HTML entity keeps the text visible and unchanged to
 * a reader while no longer matching the delimiter grammar. Idempotent.
 */
export function sanitizeRegionContent(content: string): string {
  return content.replace(/<!--(\s*)sinapse:/gi, "<!--$1sinapse&#58;");
}

/** Line endings must not affect identity, or a CRLF rewrite reads as an edit. */
export function normalizeForHash(content: string): string {
  return content.replace(/\r\n/g, "\n").trim();
}

export function extractRegion(body: string, name: RegionName): string | null {
  const match = body.match(regionRegex(name));
  return match ? match[1] : null;
}

export function wrapRegion(name: RegionName, content: string): string {
  return `<!-- sinapse:${name}:start -->\n${sanitizeRegionContent(content.trim())}\n<!-- sinapse:${name}:end -->`;
}

export { regionRegex };
