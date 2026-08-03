import fs from "node:fs/promises";
import { projectNoteRelPath } from "../../core/analyzeProject.js";
import { loadConfig, loadProjects, saveProjects } from "../../core/config.js";
import { expandUserPath } from "../../core/paths.js";
import type { ProjectRecord } from "../../core/types.js";
import { createVaultBackend } from "../../vault/factory.js";
import type { VaultBackend } from "../../vault/types.js";
import { renderContextContent } from "../../export/content.js";
import { contextFilePaths, writeContextFile } from "../../export/contextFile.js";

export interface ExportArgs {
  target?: string;
  all: boolean;
  path?: string;
  force: boolean;
}

export function parseExportArgs(argv: string[]): ExportArgs | { error: string } {
  const args: ExportArgs = { all: false, force: false };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--all") args.all = true;
    else if (arg === "--force") args.force = true;
    else if (arg === "--path") {
      const value = argv[++i];
      if (!value) return { error: "--path exige um diretorio." };
      args.path = value;
    } else if (arg.startsWith("-")) {
      return { error: `Argumento desconhecido: ${arg}` };
    } else if (args.target === undefined) {
      args.target = arg;
    } else {
      return { error: `Argumento inesperado: ${arg}` };
    }
  }

  if (args.all && args.target !== undefined) {
    return { error: "Use `sinapse export <projeto>` ou `--all`, nao os dois." };
  }
  if (!args.all && args.target === undefined) {
    return { error: "Uso: sinapse export <projeto> [--path <dir>] [--force] | sinapse export --all" };
  }
  // A single destination shared by every project would make them overwrite each
  // other's context file, one project at a time, silently.
  if (args.all && args.path !== undefined) {
    return { error: "--path vale para um projeto so; rode `sinapse export <projeto> --path <dir>`." };
  }

  return args;
}

async function exportOne(
  project: ProjectRecord,
  vault: VaultBackend,
  opts: { path?: string; force: boolean },
): Promise<boolean> {
  const note = await vault.readNote(projectNoteRelPath(project)).catch(() => null);
  const content = renderContextContent(project, note);

  console.log(`\n${project.name}`);
  if (content === null) {
    console.log("  nada a exportar — projeto sem analise e sem regras declaradas.");
    return false;
  }

  // Asked once, then remembered: re-prompting every run would be noise, and
  // silently relocating a file the user already has in git would be worse.
  const dir = opts.path ? expandUserPath(opts.path) : (project.exportPath ?? project.path);
  const stat = await fs.stat(dir).catch(() => null);
  if (!stat?.isDirectory()) {
    console.error(`  destino nao encontrado: ${dir}`);
    return false;
  }

  const hashes = { ...(project.exportedHashes ?? {}) };
  let changed = false;

  for (const filePath of contextFilePaths(dir)) {
    const result = await writeContextFile(filePath, content, {
      knownHash: hashes[filePath],
      force: opts.force,
    });

    if (result.action === "refused") {
      console.error(`  ${filePath}: recusado — ${result.reason}`);
      process.exitCode = 1;
      continue;
    }
    if (result.hash) hashes[filePath] = result.hash;
    if (result.action !== "unchanged") changed = true;
    console.log(`  ${filePath}: ${result.action}`);
  }

  project.exportPath = dir;
  project.exportedHashes = hashes;
  return changed;
}

/**
 * Writes the agent context files for one project or all of them.
 *
 * Only ever runs when the user asks: this is the one thing in Sinapse that
 * writes outside `~/.sinapse/` and the vault, usually into a git repository, so
 * a scan or the daemon must never trigger it as a side effect.
 */
export async function runExport(argv: string[]): Promise<void> {
  const parsed = parseExportArgs(argv);
  if ("error" in parsed) {
    console.error(parsed.error);
    process.exitCode = 1;
    return;
  }

  const config = await loadConfig();
  if (!config) {
    console.error("Nenhuma configuracao encontrada. Rode `sinapse` primeiro.");
    process.exitCode = 1;
    return;
  }

  const projects = await loadProjects();
  const target = parsed.target ? expandUserPath(parsed.target) : null;
  const selected = parsed.all
    ? projects
    : projects.filter((p) => p.name === parsed.target || p.path === target);

  if (selected.length === 0) {
    console.error(
      parsed.all ? "Nenhum projeto habilitado." : `Projeto nao encontrado: ${parsed.target}`,
    );
    process.exitCode = 1;
    return;
  }

  const vault = createVaultBackend(config);
  for (const project of selected) {
    await exportOne(project, vault, { path: parsed.path, force: parsed.force });
  }

  // Saved once at the end: the records were mutated in place above, and writing
  // per project would rewrite the whole file N times.
  await saveProjects(projects);
}
