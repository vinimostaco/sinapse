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

    const names = new Set(entries.map((e) => e.name));
    const matchedMarkers = PROJECT_MARKERS.filter((m) => matchesPattern(names, m.pattern)).map(
      (m) => m.id,
    );
    const isProjectRoot = matchedMarkers.length > 0;

    const packageJson = names.has("package.json") ? await readPackageJsonSafe(dir) : null;
    const isWorkspaceRoot =
      WORKSPACE_MARKER_FILES.some((f) => names.has(f)) || hasWorkspacesField(packageJson);

    if (isProjectRoot && !seenPaths.has(dir)) {
      seenPaths.add(dir);
      const name = typeof packageJson?.name === "string" ? (packageJson.name as string) : path.basename(dir);
      found.push({ path: dir, name, markers: matchedMarkers, isWorkspaceMember });
    }

    // Stop descending once we've found a project root, unless it's also a
    // workspace root — then sub-packages need to surface as child projects.
    if (isProjectRoot && !isWorkspaceRoot) return;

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
