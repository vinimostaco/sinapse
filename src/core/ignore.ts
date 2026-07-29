import fs from "node:fs/promises";
import path from "node:path";
import { DEFAULT_IGNORE_DIRS } from "./projectMarkers.js";

/**
 * Churny or machine-generated dot directories. Watching .git in particular
 * would fire on every git operation and re-trigger analyses endlessly.
 */
const ALWAYS_IGNORED_DOT_DIRS = new Set([
  ".git",
  ".hg",
  ".svn",
  ".cache",
  ".venv",
  ".tox",
  ".mypy_cache",
  ".pytest_cache",
  ".ruff_cache",
  ".next",
  ".nuxt",
  ".turbo",
  ".parcel-cache",
  ".gradle",
  ".idea",
  ".vscode",
  ".sinapse",
]);

interface Rule {
  /** Matches the path itself. */
  self: RegExp;
  /** Matches anything nested under the path. */
  descendant: RegExp;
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

  const leadingSlash = p.startsWith("/");
  if (leadingSlash) p = p.slice(1);
  if (!p) return null;
  // Real gitignore semantics: a pattern containing a slash anywhere (not just
  // a leading one) is relative to the ignore file, not matched at any depth.
  // Without this, `docs/build` would also ignore `packages/site/docs/build`,
  // and `src/lib` would swallow `vendor-x/src/lib` — over-ignoring means real
  // source edits silently stop triggering scans.
  const anchored = leadingSlash || p.includes("/");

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
  return {
    self: new RegExp(`${prefix}${body}$`),
    descendant: new RegExp(`${prefix}${body}/.*$`),
    negated,
    dirOnly,
  };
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
    // Only well-known dot directories are hardcoded. Ignoring every dotted
    // segment meant .github/workflows, .config/ and any dotfiles repo were
    // invisible to the watcher — for some projects, that is the whole project.
    if (segments.some((s) => ALWAYS_IGNORED_DOT_DIRS.has(s))) return true;

    // Last matching rule wins, so a later "!keep-me" can rescue a file.
    let ignored = false;
    for (const rule of rules) {
      // A trailing-slash rule targets directories: `build/` ignores the build
      // directory and everything under it, but not a file named `build` at any
      // depth. Matching self and descendant separately is what makes that
      // distinction expressible.
      const matches = rule.dirOnly
        ? (isDirectory && rule.self.test(rel)) || rule.descendant.test(rel)
        : rule.self.test(rel) || rule.descendant.test(rel);
      if (matches) ignored = !rule.negated;
    }
    return ignored;
  };
}
