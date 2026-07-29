import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { DEFAULT_IGNORE_DIRS } from "./projectMarkers.js";
import { createIgnoreMatcher, type IgnoreMatcher } from "./ignore.js";

const MAX_FILES = 20;
const MAX_FILE_BYTES = 20_000;
const MAX_TOTAL_BYTES = 150_000;
const MAX_TREE_ENTRIES = 300;
const MAX_TREE_DEPTH = 4;

const PRIORITY_ROOT_FILES = [
  "README.md",
  "README",
  "package.json",
  "pyproject.toml",
  "go.mod",
  "Cargo.toml",
  "pom.xml",
];

export interface ProjectContext {
  files: Array<{ path: string; content: string }>;
  tree: string;
}

async function buildTree(root: string, maxEntries: number, isIgnored: IgnoreMatcher): Promise<string> {
  const lines: string[] = [];

  async function walk(dir: string, prefix: string, depth: number): Promise<void> {
    if (lines.length >= maxEntries || depth > MAX_TREE_DEPTH) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (lines.length >= maxEntries) return;
      if (entry.name.startsWith(".")) continue;
      if (DEFAULT_IGNORE_DIRS.has(entry.name)) continue;
      // The tree is sent verbatim to a third-party AI, so paths the user
      // excluded must not leak — filenames alone can disclose plenty.
      if (isIgnored(path.join(dir, entry.name), entry.isDirectory())) continue;
      lines.push(`${prefix}${entry.name}${entry.isDirectory() ? "/" : ""}`);
      if (entry.isDirectory()) {
        await walk(path.join(dir, entry.name), `${prefix}  `, depth + 1);
      }
    }
  }

  await walk(root, "", 0);
  return lines.join("\n");
}

/**
 * Phase-1 MVP context: root-level manifest/README files plus a shallow
 * directory tree. Good enough for a project-level summary note; per-module
 * notes (Modules/<path>.md from plan.md) need a recursive/map-reduce reader
 * for large projects — left as a follow-up (see research.md, "limite de
 * contexto em projetos grandes").
 */
export async function gatherProjectContext(projectPath: string): Promise<ProjectContext> {
  const isIgnored = await createIgnoreMatcher(projectPath);
  const tree = await buildTree(projectPath, MAX_TREE_ENTRIES, isIgnored);

  let rootEntries: Dirent[];
  try {
    rootEntries = await fs.readdir(projectPath, { withFileTypes: true });
  } catch {
    rootEntries = [];
  }
  const rootFileNames = new Set(rootEntries.filter((e) => e.isFile()).map((e) => e.name));
  const candidates = PRIORITY_ROOT_FILES.filter((f) => rootFileNames.has(f));

  const files: Array<{ path: string; content: string }> = [];
  let totalBytes = 0;
  for (const name of candidates) {
    if (files.length >= MAX_FILES) break;
    const filePath = path.join(projectPath, name);
    try {
      const stat = await fs.stat(filePath);
      if (stat.size > MAX_FILE_BYTES) continue;
      if (totalBytes + stat.size > MAX_TOTAL_BYTES) continue;
      const content = await fs.readFile(filePath, "utf8");
      files.push({ path: name, content });
      totalBytes += stat.size;
    } catch {
      // Unreadable/binary/gone since listing — skip, don't fail the whole scan.
    }
  }

  return { files, tree };
}
