import fs from "node:fs/promises";
import path from "node:path";
import { DEFAULT_IGNORE_DIRS } from "./projectMarkers.js";

interface Rule {
  regex: RegExp;
  negated: boolean;
  dirOnly: boolean;
}

/**
 * Pragmatic .gitignore subset: comments, negation (!), anchoring (/), directory
 * rules (trailing /), and `*` / `**` globs. Deliberately not a full gitignore
 * implementation — the cost of a miss here is watching a file we didn't need to
 * (or missing one), never data loss, and the alternative is a dependency plus
 * an edge-case surface far larger than this tool needs.
 */
function compile(pattern: string): Rule | null {
  let p = pattern.trim();
  if (!p || p.startsWith("#")) return null;

  const negated = p.startsWith("!");
  if (negated) p = p.slice(1);

  const dirOnly = p.endsWith("/");
  if (dirOnly) p = p.slice(0, -1);

  const anchored = p.startsWith("/");
  if (anchored) p = p.slice(1);
  if (!p) return null;

  const body = p
    .split("/")
    .map((seg) =>
      seg === "**"
        ? "@@GLOBSTAR@@"
        : seg
            .replace(/[.+^${}()|[\]\\]/g, "\\$&")
            .replace(/\*/g, "[^/]*")
            .replace(/\?/g, "[^/]"),
    )
    .join("/")
    .replace(/@@GLOBSTAR@@\//g, "(?:.*/)?")
    .replace(/@@GLOBSTAR@@/g, ".*");

  // An unanchored pattern matches at any depth, mirroring gitignore.
  const prefix = anchored ? "^" : "^(?:.*/)?";
  return { regex: new RegExp(`${prefix}${body}(?:/.*)?$`), negated, dirOnly };
}

async function readPatterns(filePath: string): Promise<string[]> {
  try {
    return (await fs.readFile(filePath, "utf8")).split(/\r?\n/);
  } catch {
    return [];
  }
}

export type IgnoreMatcher = (absPath: string, isDirectory: boolean) => boolean;

export async function createIgnoreMatcher(projectPath: string): Promise<IgnoreMatcher> {
  const patterns = [
    ...(await readPatterns(path.join(projectPath, ".gitignore"))),
    ...(await readPatterns(path.join(projectPath, ".sinapseignore"))),
  ];

  const rules = patterns.map(compile).filter((r): r is Rule => r !== null);

  return (absPath: string, isDirectory: boolean): boolean => {
    const rel = path.relative(projectPath, absPath).split(path.sep).join("/");
    if (!rel || rel.startsWith("..")) return false;

    const segments = rel.split("/");
    if (segments.some((s) => DEFAULT_IGNORE_DIRS.has(s))) return true;
    if (segments.some((s) => s.startsWith(".") && s !== "." && s !== "..")) return true;

    // Last matching rule wins, so a later "!keep-me" can rescue a file.
    let ignored = false;
    for (const rule of rules) {
      if (rule.dirOnly && !isDirectory && !rule.regex.test(rel)) continue;
      if (rule.regex.test(rel)) ignored = !rule.negated;
    }
    return ignored;
  };
}
