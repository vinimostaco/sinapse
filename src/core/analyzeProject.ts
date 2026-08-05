import path from "node:path";
import type { AiEngineAdapter, AnalysisResult } from "../adapters/types.js";
import type { VaultBackend } from "../vault/types.js";
import { MODULES_HEADING, renderAnalysisMarkdown, renderRulesSection } from "../vault/templates.js";
import { computeSourceFingerprint } from "./fingerprint.js";
import { gatherProjectContext } from "./gatherContext.js";
import { sha256 } from "./hash.js";
import { discoverModules, readModuleFiles, type ProjectModule } from "./modules.js";
import { loadProjectIndex, saveProjectIndex } from "./projectIndex.js";
import type { ProjectRecord, ReconcileStrategy } from "./types.js";

export const PROJECT_PROMPT = [
  "Voce e um analista de arquitetura de software.",
  "Leia os arquivos e a arvore de diretorios fornecidos deste projeto e escreva, em portugues,",
  "um resumo cobrindo: proposito do projeto, principais modulos/pastas, tecnologias usadas e pontos de entrada.",
].join(" ");

export const MODULE_PROMPT = [
  "Voce e um analista de arquitetura de software.",
  "Descreva, em portugues, APENAS este modulo (um diretorio do projeto):",
  "qual responsabilidade ele tem, o que cada arquivo principal faz, e de quais outras partes do projeto ele depende.",
  "No campo 'links', liste os caminhos de diretorio de outros modulos dos quais este depende (ex: src/db).",
].join(" ");

/** Hash of "this project declares no rules" — the state every pre-003 index was in. */
const NO_RULES_HASH = sha256("");

export type AnalyzeOutcome =
  | { kind: "skipped"; reason: "unchanged" | "empty" }
  | {
      kind: "written";
      status: string;
      wrote: boolean;
      relPath: string;
      /**
       * Module notes actually rewritten in this pass — successes only.
       * Used to report attempts, which made a pass where every module failed
       * read exactly like one where every module worked.
       */
      modulesAnalyzed: number;
      modulesTotal: number;
      modulesDropped: string[];
      /** Modules whose analysis threw; they stay stale for the next pass. */
      modulesFailed: string[];
      /** True when the project has more files than the fingerprint budget covers. */
      sourceTruncated: boolean;
    };

/** Emitted as analysis moves through modules and the hub — lets a caller render live progress. */
export type AnalyzeProgressEvent =
  | { kind: "module-start"; label: string; index: number; total: number }
  | { kind: "module-done"; label: string }
  | { kind: "module-failed"; label: string; message: string }
  | { kind: "hub-start" }
  | { kind: "hub-done" };

export interface AnalyzeOptions {
  project: ProjectRecord;
  adapter: AiEngineAdapter;
  vault: VaultBackend;
  reconcileStrategy: ReconcileStrategy;
  /** Re-analyze even when the fingerprint is unchanged (manual `sinapse scan`). */
  force?: boolean;
  timeoutMs?: number;
  maxModules?: number;
  onProgress?: (event: AnalyzeProgressEvent) => void;
}

export function projectNoteRelPath(project: ProjectRecord): string {
  return path.posix.join("Sinapse", project.vaultSubpath, "_index.md");
}

export function moduleNoteRelPath(project: ProjectRecord, slug: string): string {
  return path.posix.join("Sinapse", project.vaultSubpath, "Modules", `${slug}.md`);
}

/** Obsidian resolves a path-qualified wikilink from the vault root. */
function moduleWikilink(project: ProjectRecord, mod: { slug: string; label: string }): string {
  return `[[Sinapse/${project.vaultSubpath}/Modules/${mod.slug}|${mod.label}]]`;
}

/** Exported for reuse by the cross-project relations note (relations/note.ts). */
export function indexWikilink(project: ProjectRecord): string {
  return `[[Sinapse/${project.vaultSubpath}/_index|${project.name}]]`;
}

/**
 * Maps the AI's free-form `links` onto real module notes, so the graph only ever
 * contains links that resolve. Anything unrecognized is dropped rather than
 * producing a dead link in Obsidian.
 */
function resolveLinks(
  project: ProjectRecord,
  links: string[],
  modules: ProjectModule[],
  selfSlug: string,
): string[] {
  const out: string[] = [];
  for (const raw of links) {
    const needle = raw.trim().replace(/^\.\//, "").replace(/\/+$/, "").toLowerCase();
    if (!needle) continue;
    const hit = modules.find(
      (m) => m.slug !== selfSlug && (m.label.toLowerCase() === needle || m.slug === needle),
    );
    if (hit && !out.includes(hit.slug)) out.push(hit.slug);
  }
  return out;
}

function withRelated(body: string, links: string[]): string {
  if (links.length === 0) return body;
  return `${body}\n\n### Relacionados\n\n${links.map((l) => `- ${l}`).join("\n")}`;
}

/**
 * Analyzes one project into a small graph of notes: a project hub plus one note
 * per module, linked with wikilinks so Obsidian's graph view renders the
 * codebase as a network.
 *
 * Module notes are analyzed independently and only when their own fingerprint
 * changed — each one is a billed call, and the daemon runs unattended.
 */
export async function analyzeProject(opts: AnalyzeOptions): Promise<AnalyzeOutcome> {
  const { project, adapter, vault, reconcileStrategy } = opts;

  const relPath = projectNoteRelPath(project);
  // Fingerprint first: cheap next to a billed AI call, and it decides whether any
  // call happens at all.
  const fingerprint = await computeSourceFingerprint(project.path);
  const sourceHash = fingerprint.hash;
  const index = await loadProjectIndex(project.id);

  const { modules, dropped } = await discoverModules(project.path, opts.maxModules);
  const staleModules = modules.filter((m) => opts.force || index.modules[m.slug] !== m.hash);
  // Rules affect only the hub (prompt + section below), never module notes, so
  // they gate projectStale but never staleModules — a rules-only edit must not
  // re-bill every module.
  const rulesHash = sha256((project.rules ?? []).join("\n"));
  /**
   * An index written before rules existed (spec 003) carries no `rulesHash`.
   * It predates the feature, so the project had no rules at the time — which is
   * exactly what the hash of an empty rule list means. Comparing `undefined`
   * against that hash instead marked every pre-003 project stale and re-billed
   * its hub on every single scan, forever, with nothing having changed.
   */
  const storedRulesHash = index.rulesHash ?? NO_RULES_HASH;
  const projectStale = opts.force || index.sourceHash !== sourceHash || storedRulesHash !== rulesHash;

  if (!projectStale && staleModules.length === 0 && (await vault.readNoteRaw(relPath)) !== null) {
    return { kind: "skipped", reason: "unchanged" };
  }

  const context = await gatherProjectContext(project.path);
  if (context.files.length === 0 && !context.tree && modules.length === 0) {
    return { kind: "skipped", reason: "empty" };
  }

  const nextModules = { ...index.modules };
  const modulesFailed: string[] = [];

  /**
   * Records module progress without claiming the project is up to date.
   *
   * `sourceHash` and `rulesHash` keep their old values on purpose: they gate the
   * hub, which has not run yet. Writing the new ones here would make the next
   * scan believe the whole project was analysed and skip the hub forever.
   */
  const persistModuleProgress = () =>
    saveProjectIndex(project.id, {
      schemaVersion: 2,
      sourceHash: index.sourceHash,
      lastAnalyzedAt: index.lastAnalyzedAt,
      modules: nextModules,
      rulesHash: index.rulesHash,
    });

  const invoke = (prompt: string, files: Array<{ path: string; content: string }>) =>
    adapter.invoke(prompt, {
      projectName: project.name,
      projectPath: project.path,
      files,
      timeoutMs: opts.timeoutMs,
    });

  // --- module notes ---
  let moduleProgress = 0;
  for (const mod of staleModules) {
    moduleProgress++;
    const files = await readModuleFiles(project.path, mod);
    if (files.length === 0) continue;

    opts.onProgress?.({
      kind: "module-start",
      label: mod.label,
      index: moduleProgress,
      total: staleModules.length,
    });

    let result: AnalysisResult;
    try {
      result = await invoke(`${MODULE_PROMPT}\n\nModulo: ${mod.label}`, files);
    } catch (err) {
      // One bad module must not abort the whole project; the others and the hub
      // still get updated, and this module stays stale for the next pass.
      const message = (err as Error).message;
      // A progress consumer (the scan TUI) renders this itself — printing here
      // too would tear straight through Ink's redraw. Callers without one
      // (the daemon) still need it on stderr, since nothing else surfaces it.
      if (!opts.onProgress) console.error(`  modulo ${mod.label}: ${message}`);
      modulesFailed.push(mod.label);
      opts.onProgress?.({ kind: "module-failed", label: mod.label, message });
      continue;
    }

    const related = [
      indexWikilink(project),
      ...resolveLinks(project, result.links, modules, mod.slug).map((slug) => {
        const target = modules.find((m) => m.slug === slug);
        return target ? moduleWikilink(project, target) : "";
      }),
    ].filter(Boolean);

    await vault.writeNote(
      {
        relPath: moduleNoteRelPath(project, mod.slug),
        title: `${project.name} · ${mod.label}`,
        tags: ["sinapse", `project/${project.vaultSubpath}`, "sinapse/modulo"],
        sourcePaths: mod.files.map((f) => f.relPath),
        sourceHash: mod.hash,
        generatedBy: adapter.id,
        generatedAt: new Date().toISOString(),
        generatedBody: withRelated(renderAnalysisMarkdown(result), related),
      },
      { reconcileStrategy },
    );

    nextModules[mod.slug] = mod.hash;
    // Saved now, not at the end of the project. The note is already written and
    // the call already billed, so losing the record of it means paying for the
    // same analysis again — which is exactly what happened when the hub call
    // failed after twelve modules had succeeded.
    await persistModuleProgress();
    opts.onProgress?.({ kind: "module-done", label: mod.label });
  }

  // --- project hub ---
  opts.onProgress?.({ kind: "hub-start" });
  const rules = project.rules ?? [];
  const projectPrompt =
    rules.length > 0
      ? `${PROJECT_PROMPT}\n\nRegras que este projeto declara e que a descricao deve respeitar:\n${rules
          .map((r) => `- ${r}`)
          .join("\n")}`
      : PROJECT_PROMPT;
  const projectResult = await invoke(projectPrompt, [
    ...context.files,
    { path: "(arvore de diretorios)", content: context.tree },
  ]);

  const rulesSection = renderRulesSection(rules);
  const moduleList =
    modules.length > 0
      ? `${MODULES_HEADING}\n\n${modules.map((m) => `- ${moduleWikilink(project, m)}`).join("\n")}`
      : "";
  const droppedNote =
    dropped.length > 0
      ? `\n\n> [!note] ${dropped.length} modulo(s) fora do limite desta analise: ${dropped.join(", ")}`
      : "";

  const outcome = await vault.writeNote(
    {
      relPath,
      title: project.name,
      tags: ["sinapse", `project/${project.vaultSubpath}`],
      sourcePaths: context.files.map((f) => f.path),
      sourceHash,
      generatedBy: adapter.id,
      generatedAt: new Date().toISOString(),
      generatedBody: [renderAnalysisMarkdown(projectResult), rulesSection, moduleList]
        .filter((p) => p !== "")
        .join("\n\n") + droppedNote,
    },
    { reconcileStrategy },
  );

  await saveProjectIndex(project.id, {
    schemaVersion: 2,
    sourceHash,
    lastAnalyzedAt: new Date().toISOString(),
    modules: nextModules,
    rulesHash,
  });

  opts.onProgress?.({ kind: "hub-done" });

  return {
    kind: "written",
    status: outcome.status,
    wrote: outcome.wrote,
    relPath: outcome.relPath,
    modulesAnalyzed: staleModules.length - modulesFailed.length,
    modulesTotal: modules.length,
    modulesDropped: dropped,
    modulesFailed,
    sourceTruncated: fingerprint.truncated,
  };
}
