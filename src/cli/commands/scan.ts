import path from "node:path";
import { getAdapter } from "../../adapters/registry.js";
import { loadConfig, loadProjects, saveProjects } from "../../core/config.js";
import { gatherProjectContext } from "../../core/gatherContext.js";
import { sha256 } from "../../core/hash.js";
import { ObsidianVaultBackend } from "../../vault/obsidian.js";
import { renderAnalysisMarkdown } from "../../vault/templates.js";

const ANALYSIS_PROMPT = [
  "Voce e um analista de arquitetura de software.",
  "Leia os arquivos e a arvore de diretorios fornecidos deste projeto e escreva, em portugues,",
  "um resumo cobrindo: proposito do projeto, principais modulos/pastas, tecnologias usadas e pontos de entrada.",
].join(" ");

/** One-shot, synchronous scan — Phase 1 has no daemon/watcher yet (see plan.md). */
export async function runScan(): Promise<void> {
  const config = await loadConfig();
  if (!config) {
    console.error("Nenhuma configuracao encontrada. Rode `sinapse` para configurar o onboarding primeiro.");
    process.exitCode = 1;
    return;
  }

  const adapter = getAdapter(config.aiEngine.adapterId);
  if (!adapter) {
    console.error(`Motor de IA '${config.aiEngine.adapterId}' nao encontrado no registro de adapters.`);
    process.exitCode = 1;
    return;
  }

  const projects = await loadProjects();
  if (projects.length === 0) {
    console.error("Nenhum projeto habilitado. Rode `sinapse` para configurar o onboarding.");
    process.exitCode = 1;
    return;
  }

  const vault = new ObsidianVaultBackend(config.vault.path);
  await vault.init();

  for (const project of projects) {
    console.log(`\nEscaneando ${project.name} (${project.path})...`);
    try {
      const context = await gatherProjectContext(project.path);
      if (context.files.length === 0 && !context.tree) {
        console.log("  Nenhum conteudo legivel encontrado — pulando.");
        continue;
      }

      const sourceHash = sha256(context.tree + context.files.map((f) => f.path + f.content).join("\n"));

      const result = await adapter.invoke(ANALYSIS_PROMPT, {
        projectName: project.name,
        projectPath: project.path,
        files: [...context.files, { path: "(arvore de diretorios)", content: context.tree }],
      });

      const generatedBody = renderAnalysisMarkdown(result);

      const outcome = await vault.writeNote(
        {
          relPath: path.posix.join("Sinapse", project.vaultSubpath, "_index.md"),
          title: project.name,
          tags: ["sinapse", `project/${project.vaultSubpath}`],
          sourcePaths: context.files.map((f) => f.path),
          sourceHash,
          generatedBy: adapter.id,
          generatedAt: new Date().toISOString(),
          generatedBody,
        },
        { reconcileStrategy: config.reconcileStrategy },
      );

      project.lastFullScan = new Date().toISOString();
      console.log(`  status: ${outcome.status}${outcome.wrote ? " (atualizado)" : " (sem mudancas)"} -> ${outcome.relPath}`);
    } catch (err) {
      console.error(`  Erro ao analisar ${project.name}: ${(err as Error).message}`);
    }
  }

  await saveProjects(projects);
  console.log(`\nVault: ${config.vault.path}`);
}
