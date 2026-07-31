/**
 * Markdown <-> Notion block conversion.
 *
 * The critical property here is NOT round-trip fidelity — Notion's block model
 * cannot represent everything markdown can, and chasing that is a losing game.
 * It is that `canonicalize()` is stable: given blocks Sinapse wrote and read
 * back unchanged, it must produce the same string every time. That is what
 * replaces the file-hash half of the reconciliation state machine. Comparing
 * *rendered markdown* instead would report a conflict on every scan, because
 * markdown -> blocks -> markdown is not the identity function.
 */

/** Notion rejects any single rich_text item longer than this. */
const MAX_RICH_TEXT_LENGTH = 2000;
/** Notion rejects a children array longer than this per request. */
export const MAX_CHILDREN_PER_REQUEST = 100;

export interface RichText {
  type: "text";
  text: { content: string; link?: { url: string } | null };
  annotations?: Record<string, boolean>;
}

export interface NotionBlock {
  object?: "block";
  type: string;
  [key: string]: unknown;
}

const INLINE_PATTERN =
  /(\[\[[^\]]+\]\])|(\[[^\]]*\]\([^)]*\))|(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*]+\*)|(_[^_]+_)/;

/**
 * Splits a paragraph of markdown into Notion rich_text items.
 *
 * Wikilinks get special treatment: they are how the Obsidian backend expresses
 * the "network" the product is named after, and Notion has no equivalent that
 * can be created without already knowing the target page's id. Rendering them
 * as plain code-styled text keeps the reference visible and, more importantly,
 * keeps it *stable* — inventing a link would make the canonical form depend on
 * which pages happen to exist at write time.
 */
export function markdownToRichText(text: string): RichText[] {
  const out: RichText[] = [];
  let rest = text;

  const push = (content: string, annotations?: Record<string, boolean>, url?: string) => {
    if (content === "") return;
    // Long content must be split rather than dropped: Notion rejects the whole
    // request if one item is oversized, which would lose the entire note.
    for (let i = 0; i < content.length; i += MAX_RICH_TEXT_LENGTH) {
      out.push({
        type: "text",
        text: { content: content.slice(i, i + MAX_RICH_TEXT_LENGTH), ...(url ? { link: { url } } : {}) },
        ...(annotations ? { annotations } : {}),
      });
    }
  };

  while (rest.length > 0) {
    const match = rest.match(INLINE_PATTERN);
    if (!match || match.index === undefined) {
      push(rest);
      break;
    }

    push(rest.slice(0, match.index));
    const token = match[0];

    if (token.startsWith("[[")) {
      push(token.slice(2, -2), { code: true });
    } else if (token.startsWith("[")) {
      const link = token.match(/^\[([^\]]*)\]\(([^)]*)\)$/);
      // Notion only accepts absolute URLs on a link; a relative markdown target
      // would be rejected, so it degrades to plain text instead of failing.
      if (link && /^https?:\/\//i.test(link[2])) push(link[1] || link[2], undefined, link[2]);
      else push(link ? link[1] || link[2] : token);
    } else if (token.startsWith("`")) {
      push(token.slice(1, -1), { code: true });
    } else if (token.startsWith("**")) {
      push(token.slice(2, -2), { bold: true });
    } else {
      push(token.slice(1, -1), { italic: true });
    }

    rest = rest.slice(match.index + token.length);
  }

  return out;
}

function block(type: string, payload: Record<string, unknown>): NotionBlock {
  return { object: "block", type, [type]: payload };
}

/** Converts the generated markdown body into Notion blocks. */
export function markdownToBlocks(markdown: string): NotionBlock[] {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const blocks: NotionBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (trimmed === "") {
      i++;
      continue;
    }

    const fence = trimmed.match(/^```(\w*)\s*$/);
    if (fence) {
      const language = fence[1] || "plain text";
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
        body.push(lines[i]);
        i++;
      }
      i++; // closing fence
      blocks.push(
        block("code", {
          language: NOTION_LANGUAGES.has(language) ? language : "plain text",
          rich_text: [{ type: "text", text: { content: body.join("\n").slice(0, MAX_RICH_TEXT_LENGTH) } }],
        }),
      );
      continue;
    }

    if (/^-{3,}$/.test(trimmed) || /^\*{3,}$/.test(trimmed)) {
      blocks.push(block("divider", {}));
      i++;
      continue;
    }

    const heading = trimmed.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      // Notion stops at heading_3; deeper markdown levels collapse onto it
      // rather than being dropped.
      const level = Math.min(heading[1].length, 3);
      blocks.push(block(`heading_${level}`, { rich_text: markdownToRichText(heading[2].trim()) }));
      i++;
      continue;
    }

    const quote = trimmed.match(/^>\s?(.*)$/);
    if (quote) {
      blocks.push(block("quote", { rich_text: markdownToRichText(quote[1]) }));
      i++;
      continue;
    }

    const bullet = trimmed.match(/^[-*+]\s+(.*)$/);
    if (bullet) {
      blocks.push(block("bulleted_list_item", { rich_text: markdownToRichText(bullet[1]) }));
      i++;
      continue;
    }

    const numbered = trimmed.match(/^\d+[.)]\s+(.*)$/);
    if (numbered) {
      blocks.push(block("numbered_list_item", { rich_text: markdownToRichText(numbered[1]) }));
      i++;
      continue;
    }

    // Consecutive plain lines form one paragraph, the way markdown reads them.
    const paragraph: string[] = [];
    while (i < lines.length && lines[i].trim() !== "" && !isBlockStart(lines[i].trim())) {
      paragraph.push(lines[i].trim());
      i++;
    }
    blocks.push(block("paragraph", { rich_text: markdownToRichText(paragraph.join(" ")) }));
  }

  return blocks;
}

function isBlockStart(trimmed: string): boolean {
  return (
    /^#{1,6}\s/.test(trimmed) ||
    /^[-*+]\s/.test(trimmed) ||
    /^\d+[.)]\s/.test(trimmed) ||
    /^>/.test(trimmed) ||
    /^```/.test(trimmed) ||
    /^-{3,}$/.test(trimmed) ||
    /^\*{3,}$/.test(trimmed)
  );
}

export function richTextToPlain(richText: unknown): string {
  if (!Array.isArray(richText)) return "";
  return richText
    .map((rt) => {
      if (!rt || typeof rt !== "object") return "";
      const t = rt as { plain_text?: unknown; text?: { content?: unknown } };
      if (typeof t.plain_text === "string") return t.plain_text;
      return typeof t.text?.content === "string" ? t.text.content : "";
    })
    .join("");
}

/**
 * Deterministic fingerprint of a block list — the Notion equivalent of
 * `note_hash` over a markdown region.
 *
 * Reads only the block *type* and its text, never ids or timestamps, so the
 * same content written twice canonicalizes identically. Both sides of every
 * comparison come from the Notion API's own representation, which is what makes
 * this stable where hashing rendered markdown is not.
 */
export function canonicalize(blocks: unknown[]): string {
  return blocks
    .map((raw) => {
      if (!raw || typeof raw !== "object") return "";
      const b = raw as Record<string, any>;
      const type = typeof b.type === "string" ? b.type : "unknown";
      const payload = b[type];
      const text = payload && typeof payload === "object" ? richTextToPlain(payload.rich_text) : "";
      return `${type}\t${text.replace(/\s+/g, " ").trim()}`;
    })
    .join("\n");
}

/** Best-effort markdown rendering, for `readNoteRaw` and the review screen. */
export function blocksToMarkdown(blocks: unknown[]): string {
  const out: string[] = [];
  for (const raw of blocks) {
    if (!raw || typeof raw !== "object") continue;
    const b = raw as Record<string, any>;
    const payload = b[b.type];
    const text = payload && typeof payload === "object" ? richTextToPlain(payload.rich_text) : "";

    switch (b.type) {
      case "heading_1":
        out.push(`# ${text}`);
        break;
      case "heading_2":
        out.push(`## ${text}`);
        break;
      case "heading_3":
        out.push(`### ${text}`);
        break;
      case "bulleted_list_item":
        out.push(`- ${text}`);
        break;
      case "numbered_list_item":
        out.push(`1. ${text}`);
        break;
      case "quote":
        out.push(`> ${text}`);
        break;
      case "code":
        out.push(`\`\`\`${payload?.language ?? ""}\n${text}\n\`\`\``);
        break;
      case "divider":
        out.push("---");
        break;
      case "to_do":
        out.push(`- [${payload?.checked ? "x" : " "}] ${text}`);
        break;
      default:
        if (text !== "") out.push(text);
    }
  }
  return out.join("\n\n");
}

/** Languages Notion accepts on a code block; anything else falls back to plain text. */
const NOTION_LANGUAGES = new Set([
  "bash", "c", "c#", "c++", "css", "diff", "docker", "elixir", "go", "graphql", "html",
  "java", "javascript", "json", "kotlin", "lua", "markdown", "php", "plain text", "python",
  "ruby", "rust", "shell", "sql", "swift", "typescript", "xml", "yaml",
]);
