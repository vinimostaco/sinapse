import { getAdapter } from "../../adapters/registry.js";
import { analyzeProject } from "../../core/analyzeProject.js";
import { loadConfig, loadProjects, saveProjects } from "../../core/config.js";
import { ObsidianVaultBackend } from "../../vault/obsidian.js";

/**
 * One-shot scan. Forces re-analysis by default: someone typing `sinapse scan`
 * is asking for work to happen, not for a cache hit (the daemon is the one
 * that relies on the incremental skip).
 */
export async function runScan(opts: { force?: boolean } = {}): Promise<void> {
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
      const outcome = await analyzeProject({
        project,
        adapter,
        vault,
        reconcileStrategy: config.reconcileStrategy,
        force: opts.force ?? true,
      });

      if (outcome.kind === "skipped") {
        console.log(
          outcome.reason === "unchanged"
            ? "  sem mudancas desde a ultima analise — pulando."
            : "  nenhum conteudo legivel encontrado — pulando.",
        );
        continue;
      }

      project.lastFullScan = new Date().toISOString();
      console.log(
        `  status: ${outcome.status}${outcome.wrote ? " (atualizado)" : " (sem mudancas)"} -> ${outcome.relPath}`,
      );
    } catch (err) {
      console.error(`  Erro ao analisar ${project.name}: ${(err as Error).message}`);
    }
  }

  await saveProjects(projects);
  console.log(`\nVault: ${config.vault.path}`);
}
