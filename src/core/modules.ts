import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { createIgnoreMatcher } from "./ignore.js";

/** Extensions treated as source worth describing. Keeps binaries out of prompts. */
export const SOURCE_EXTENSIONS = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".vue", ".svelte",
  ".py", ".rb", ".go", ".rs", ".java", ".kt", ".swift", ".scala",
  ".c", ".h", ".cc", ".cpp", ".hpp", ".cs", ".php", ".ex", ".exs",
  ".sql", ".sh", ".bash", ".proto", ".graphql",
]);

const MAX_DEPTH = 10;
const MAX_FILES_SCANNED = 5000;
const MAX_FILE_BYTES = 60_000;
export const DEFAULT_MAX_MODULES = 12;

export interface ModuleFile {
  relPath: string;
  hash: string;
  size: number;
}

export interface ProjectModule {
  /** Directory relative to the project root; "" means the project root itself. */
  relDir: string;
  /** Filename-safe identifier used for the note under Modules/. */
  slug: string;
  /** Human label, e.g. "src/api". */
  label: string;
  files: ModuleFile[];
  /** Fingerprint of this module's contents, for per-module incremental analysis. */
  hash: string;
}

export interface DiscoverModulesResult {
  modules: ProjectModule[];
  /** Modules left out by the cap — reported so coverage is never silently cut. */
  dropped: string[];
}

export function moduleSlug(relDir: string): string {
  const base = relDir === "" ? "raiz" : relDir;
  return (
    base
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "raiz"
  );
}

/**
 * Groups a project's source files into modules, one per directory that directly
 * contains source. Directory granularity (not per-file) keeps the vault
 * navigable on large repos, per plan.md.
 *
 * Capped at `maxModules`, chosen by descending file count, because each module
 * costs a billed AI call and the daemon runs unattended. Whatever is dropped is
 * returned, never silently discarded.
 */
export async function discoverModules(
  projectPath: string,
  maxModules = DEFAULT_MAX_MODULES,
): Promise<DiscoverModulesResult> {
  const isIgnored = await createIgnoreMatcher(projectPath);
  const byDir = new Map<string, ModuleFile[]>();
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
        const content = await fs.readFile(full);
        const relPath = path.relative(projectPath, full).split(path.sep).join("/");
        const relDir = path.posix.dirname(relPath) === "." ? "" : path.posix.dirname(relPath);
        const list = byDir.get(relDir) ?? [];
        list.push({
          relPath,
          hash: createHash("sha256").update(content).digest("hex"),
          size: stat.size,
        });
        byDir.set(relDir, list);
        scanned++;
      } catch {
        // Unreadable or gone mid-walk — skip.
      }
    }
  }

  await walk(projectPath, 0);

  const all: ProjectModule[] = [...byDir.entries()]
    .map(([relDir, files]) => {
      files.sort((a, b) => a.relPath.localeCompare(b.relPath));
      return {
        relDir,
        slug: moduleSlug(relDir),
        label: relDir === "" ? "raiz" : relDir,
        files,
        hash: `sha256:${createHash("sha256")
          .update(files.map((f) => `${f.relPath}:${f.hash}`).join("\n"))
          .digest("hex")}`,
      };
    })
    .sort((a, b) => b.files.length - a.files.length || a.relDir.localeCompare(b.relDir));

  const kept = all.slice(0, maxModules);
  const dropped = all.slice(maxModules).map((m) => m.label);

  // Stable order in the vault, independent of which modules happen to be largest.
  kept.sort((a, b) => a.label.localeCompare(b.label));

  return { modules: kept, dropped };
}

/** Reads a module's files for the prompt, bounded so one module can't blow the budget. */
export async function readModuleFiles(
  projectPath: string,
  mod: ProjectModule,
  maxTotalBytes = 60_000,
): Promise<Array<{ path: string; content: string }>> {
  const out: Array<{ path: string; content: string }> = [];
  let total = 0;

  for (const file of mod.files) {
    if (total + file.size > maxTotalBytes) continue;
    try {
      const content = await fs.readFile(path.join(projectPath, file.relPath), "utf8");
      out.push({ path: file.relPath, content });
      total += file.size;
    } catch {
      // Skip unreadable file rather than failing the module.
    }
  }

  return out;
}
