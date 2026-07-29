import yaml from "js-yaml";

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

export function parseFrontmatter(content: string): {
  data: Record<string, unknown> | null;
  body: string;
} {
  const match = content.match(FRONTMATTER_RE);
  if (!match) return { data: null, body: content };
  try {
    const data = yaml.load(match[1]) as Record<string, unknown>;
    return { data, body: content.slice(match[0].length) };
  } catch {
    // Malformed/hand-broken frontmatter — treat as absent rather than crash the reconciler.
    return { data: null, body: content };
  }
}

export function serializeFrontmatter(data: Record<string, unknown>): string {
  return `---\n${yaml.dump(data, { lineWidth: 100 })}---\n`;
}
