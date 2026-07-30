import fs from "node:fs/promises";
import path from "node:path";
import { createIgnoreMatcher } from "../ignore.js";
import { SOURCE_EXTENSIONS } from "../modules.js";
import { IDENTIFIER_PATTERNS } from "./identifierPatterns.js";

const MAX_DEPTH = 12;
const MAX_FILES_SCANNED = 8000;
// No AI billing involved here, so this can afford to be more generous than
// modules.ts's per-file budget — the cost is only local CPU.
const MAX_FILE_BYTES = 300_000;
const MAX_EXCERPT_LENGTH = 120;

export interface IdentifierHit {
  identifier: string;
  role: "write" | "read";
  relPath: string;
  line: number;
  excerpt: string;
}

function lineAt(content: string, index: number): { line: number; excerpt: string } {
  const before = content.slice(0, index);
  const line = before.split("\n").length;
  const lineStart = before.lastIndexOf("\n") + 1;
  const lineEnd = content.indexOf("\n", index);
  const raw = content.slice(lineStart, lineEnd === -1 ? content.length : lineEnd).trim();
  const excerpt = raw.length > MAX_EXCERPT_LENGTH ? `${raw.slice(0, MAX_EXCERPT_LENGTH)}…` : raw;
  return { line, excerpt };
}

function scanContent(content: string, relPath: string): IdentifierHit[] {
  const hits: IdentifierHit[] = [];
  for (const pattern of IDENTIFIER_PATTERNS) {
    for (const match of content.matchAll(pattern.regex)) {
      const identifier = match[1];
      if (!identifier || match.index === undefined) continue;
      const { line, excerpt } = lineAt(content, match.index);
      hits.push({ identifier: identifier.toLowerCase(), role: pattern.role, relPath, line, excerpt });
    }
  }
  return hits;
}

/**
 * Flat, whole-project scan for write/read occurrences of named resources
 * (table names, mainly). Unlike discoverModules(), there is no maxModules cut
 * here — we want coverage, not a sample, since this is what
 * detectSharedIdentifierCandidates cross-references between projects.
 */
export async function scanProjectIdentifiers(projectPath: string): Promise<IdentifierHit[]> {
  const isIgnored = await createIgnoreMatcher(projectPath);
  const hits: IdentifierHit[] = [];
  let scanned = 0;

  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > MAX_DEPTH || scanned >= MAX_FILES_SCANNED) return;

    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (scanned >= MAX_FILES_SCANNED) return;
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (isIgnored(full, entry.isDirectory())) continue;

      if (entry.isDirectory()) {
        await walk(full, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!SOURCE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;

      try {
        const stat = await fs.stat(full);
        if (stat.size > MAX_FILE_BYTES) continue;
        const content = await fs.readFile(full, "utf8");
        const relPath = path.relative(projectPath, full).split(path.sep).join("/");
        hits.push(...scanContent(content, relPath));
        scanned++;
      } catch {
        // Unreadable or gone mid-walk — skip.
      }
    }
  }

  await walk(projectPath, 0);
  return hits;
}
