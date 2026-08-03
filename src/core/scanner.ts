import fs from "node:fs/promises";
import path from "node:path";
import {
  DEFAULT_IGNORE_DIRS,
  PROJECT_MARKERS,
  WORKSPACE_MARKER_FILES,
  matchesPattern,
} from "./projectMarkers.js";
import type { DiscoveredProject } from "./types.js";

const DEFAULT_MAX_DEPTH = 6;

interface WalkOptions {
  maxDepth: number;
}

async function readDirSafe(dir: string) {
  try {
    return await fs.readdir(dir, { withFileTypes: true });
  } catch {
    // Permission denied / gone since listing / not a directory — skip silently,
    // a background scanner must never crash on one unreadable folder.
    return [];
  }
}

/**
 * Reads the "origin" remote URL straight out of .git/config instead of
 * shelling out to `git remote get-url` — this runs once per candidate
 * directory during discovery and a process spawn per folder would make a
 * $HOME-wide scan crawl.
 */
async function readGitRemoteUrl(dir: string): Promise<string | null> {
  try {
    const raw = await fs.readFile(path.join(dir, ".git", "config"), "utf8");
    const section = raw.match(/\[remote "origin"\]([^[]*)/);
    if (!section) return null;
    const urlLine = section[1].match(/^\s*url\s*=\s*(.+)$/m);
    return urlLine ? urlLine[1].trim() : null;
  } catch {
    return null;
  }
}

/**
 * Repo name from the remote URL's last path segment (e.g. "ads-propostas" out
 * of both "git@github.com:eletromidia/ads-propostas.git" and the https form).
 * Preferred over package.json's `name` field, which is often a generic
 * internal/template name (e.g. "eletro", "template-javascript") that doesn't
 * match what the repo is actually called on GitHub.
 */
function repoNameFromRemoteUrl(url: string): string | null {
  const cleaned = url.replace(/\/+$/, "").replace(/\.git$/, "");
  const segment = cleaned.split(/[/:]/).filter(Boolean).pop();
  return segment || null;
}

/**
 * A linked git worktree's ".git" is a *file* (not a directory) whose content
 * is a single "gitdir: /path/to/main/.git/worktrees/<name>" line — the real
 * marker lives in the main checkout. Reading it here, not shelling out to
 * `git`, for the same per-candidate-directory cost reason as readGitRemoteUrl.
 */
async function isLinkedWorktreeGitFile(gitFilePath: string): Promise<boolean> {
  try {
    const raw = await fs.readFile(gitFilePath, "utf8");
    return raw.trimStart().startsWith("gitdir:");
  } catch {
    return false;
  }
}

export async function readPackageJsonSafe(dir: string): Promise<Record<string, unknown> | null> {
  try {
    const raw = await fs.readFile(path.join(dir, "package.json"), "utf8");
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function hasWorkspacesField(packageJson: Record<string, unknown> | null): boolean {
  if (!packageJson) return false;
  const workspaces = packageJson.workspaces;
  if (Array.isArray(workspaces)) return true;
  if (workspaces && typeof workspaces === "object" && Array.isArray((workspaces as any).packages)) {
    return true;
  }
  return false;
}

/**
 * Bounded walk from explicit roots looking for project markers (see
 * projectMarkers.ts). Never walks the whole disk — depth-limited and the
 * caller is responsible for passing roots the user actually confirmed
 * (constitution principle 6).
 */
export async function discoverProjects(
  roots: string[],
  opts: Partial<WalkOptions> = {},
): Promise<DiscoveredProject[]> {
  const maxDepth = opts.maxDepth ?? DEFAULT_MAX_DEPTH;
  const found: DiscoveredProject[] = [];
  const seenPaths = new Set<string>();
  // Tracks resolved paths so following symlinks cannot loop forever.
  const visitedReal = new Set<string>();

  async function walk(dir: string, depth: number, isWorkspaceMember: boolean): Promise<void> {
    if (depth > maxDepth) return;
    const entries = await readDirSafe(dir);
    if (entries.length === 0) return;

    // A linked worktree is the same code as its main checkout, not a project
    // of its own — skip it wholesale (don't register it, don't descend into
    // it) so a machine with several worktrees of one repo never yields
    // duplicate project entries for what is actually one codebase.
    const gitEntry = entries.find((e) => e.name === ".git");
    if (gitEntry?.isFile() && (await isLinkedWorktreeGitFile(path.join(dir, ".git")))) {
      return;
    }

    const names = new Set(entries.map((e) => e.name));
    const matchedMarkers = PROJECT_MARKERS.filter((m) => matchesPattern(names, m.pattern)).map(
      (m) => m.id,
    );
    const isProjectRoot = matchedMarkers.length > 0;

    const packageJson = names.has("package.json") ? await readPackageJsonSafe(dir) : null;
    const isWorkspaceRoot =
      WORKSPACE_MARKER_FILES.some((f) => names.has(f)) || hasWorkspacesField(packageJson);

    const remoteUrl = names.has(".git") ? await readGitRemoteUrl(dir) : null;

    if (isProjectRoot && !seenPaths.has(dir)) {
      seenPaths.add(dir);
      const name =
        (remoteUrl && repoNameFromRemoteUrl(remoteUrl)) ??
        (typeof packageJson?.name === "string" ? (packageJson.name as string) : null) ??
        path.basename(dir);
      found.push({ path: dir, name, markers: matchedMarkers, isWorkspaceMember, remoteUrl });
    }

    // Stop descending once we've found a *real* project root (one with a git
    // remote), unless it's also a workspace root — then sub-packages need to
    // surface as child projects. A marker with no remote (stray package.json,
    // vendored SDK dir, unpushed scratch folder) isn't treated as a boundary:
    // stopping there used to hide every real repo nested underneath it — e.g.
    // an errant package.json sitting directly in $HOME swallowed the entire scan.
    if (isProjectRoot && remoteUrl && !isWorkspaceRoot) return;

    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      if (DEFAULT_IGNORE_DIRS.has(entry.name)) continue;

      const child = path.join(dir, entry.name);
      let isDir = entry.isDirectory();
      if (!isDir && entry.isSymbolicLink()) {
        // `~/code/work -> /mnt/d/work` is a common layout, and Dirent reports a
        // symlink as not-a-directory, so these trees used to yield no projects
        // at all. chokidar already follows symlinks, so discovery agreeing with
        // the watcher is also the consistent behavior.
        isDir = await fs
          .stat(child)
          .then((st) => st.isDirectory())
          .catch(() => false);
      }
      if (!isDir) continue;

      const real = await fs.realpath(child).catch(() => child);
      if (visitedReal.has(real)) continue;
      visitedReal.add(real);

      await walk(child, depth + 1, isWorkspaceMember || isWorkspaceRoot);
    }
  }

  for (const root of roots) {
    await walk(path.resolve(root), 0, false);
  }

  found.sort((a, b) => a.path.localeCompare(b.path));
  return found;
}
