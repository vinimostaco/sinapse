import { getAdapter } from "../../adapters/registry.js";
import { analyzeProject } from "../../core/analyzeProject.js";
import { loadConfig, loadProjects, saveProjects } from "../../core/config.js";
import { ObsidianVaultBackend } from "../../vault/obsidian.js";

/**
 * One-shot scan, incremental by default.
 *
 * Forcing used to be the default, which was defensible when a project meant one
 * AI call. Now each project also costs one call per changed module, so forcing
 * would bill a full re-analysis of every module every time someone types
 * `sinapse scan`. `--force` is there for when that is actually wanted.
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
        force: opts.force ?? false,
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
      console.log(
        `  modulos: ${outcome.modulesAnalyzed} analisado(s) de ${outcome.modulesTotal}`,
      );
      if (outcome.modulesDropped.length > 0) {
        // Never let a cap silently reduce coverage.
        console.log(`  fora do limite: ${outcome.modulesDropped.join(", ")}`);
      }
    } catch (err) {
      console.error(`  Erro ao analisar ${project.name}: ${(err as Error).message}`);
    }
  }

  await saveProjects(projects);
  console.log(`\nVault: ${config.vault.path}`);
}
