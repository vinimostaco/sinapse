import path from "node:path";
import type { AiEngineAdapter } from "../adapters/types.js";
import type { VaultBackend } from "../vault/types.js";
import { renderAnalysisMarkdown } from "../vault/templates.js";
import { computeSourceFingerprint } from "./fingerprint.js";
import { gatherProjectContext } from "./gatherContext.js";
import { loadProjectIndex, saveProjectIndex } from "./projectIndex.js";
import type { ProjectRecord, ReconcileStrategy } from "./types.js";

export const ANALYSIS_PROMPT = [
  "Voce e um analista de arquitetura de software.",
  "Leia os arquivos e a arvore de diretorios fornecidos deste projeto e escreva, em portugues,",
  "um resumo cobrindo: proposito do projeto, principais modulos/pastas, tecnologias usadas e pontos de entrada.",
].join(" ");

export type AnalyzeOutcome =
  | { kind: "skipped"; reason: "unchanged" | "empty" }
  | { kind: "written"; status: string; wrote: boolean; relPath: string };

export interface AnalyzeOptions {
  project: ProjectRecord;
  adapter: AiEngineAdapter;
  vault: VaultBackend;
  reconcileStrategy: ReconcileStrategy;
  /** Re-analyze even when the source hash is unchanged (manual `sinapse scan`). */
  force?: boolean;
  timeoutMs?: number;
}

export function projectNoteRelPath(project: ProjectRecord): string {
  return path.posix.join("Sinapse", project.vaultSubpath, "_index.md");
}

/**
 * Analyzes one project and reconciles the result into the vault. Shared by the
 * one-shot CLI scan and the daemon so both apply the same incremental rules —
 * notably skipping the (billable) AI call when nothing changed.
 */
export async function analyzeProject(opts: AnalyzeOptions): Promise<AnalyzeOutcome> {
  const { project, adapter, vault, reconcileStrategy } = opts;

  const relPath = projectNoteRelPath(project);
  // Fingerprint first: it is cheap next to a billed AI call, and it is what
  // decides whether the call happens at all.
  const sourceHash = await computeSourceFingerprint(project.path);

  if (!opts.force) {
    const index = await loadProjectIndex(project.id);
    // Only trust the cache if the note is actually still there — otherwise a
    // deleted note would never be regenerated.
    if (index.sourceHash === sourceHash && (await vault.readNoteRaw(relPath)) !== null) {
      return { kind: "skipped", reason: "unchanged" };
    }
  }

  const context = await gatherProjectContext(project.path);
  if (context.files.length === 0 && !context.tree) {
    return { kind: "skipped", reason: "empty" };
  }

  const result = await adapter.invoke(ANALYSIS_PROMPT, {
    projectName: project.name,
    projectPath: project.path,
    files: [...context.files, { path: "(arvore de diretorios)", content: context.tree }],
    timeoutMs: opts.timeoutMs,
  });

  const outcome = await vault.writeNote(
    {
      relPath,
      title: project.name,
      tags: ["sinapse", `project/${project.vaultSubpath}`],
      sourcePaths: context.files.map((f) => f.path),
      sourceHash,
      generatedBy: adapter.id,
      generatedAt: new Date().toISOString(),
      generatedBody: renderAnalysisMarkdown(result),
    },
    { reconcileStrategy },
  );

  await saveProjectIndex(project.id, {
    schemaVersion: 1,
    sourceHash,
    lastAnalyzedAt: new Date().toISOString(),
  });

  return { kind: "written", status: outcome.status, wrote: outcome.wrote, relPath: outcome.relPath };
}
