import { resolveEngineAdapter } from "../../adapters/registry.js";
import { analyzeProject } from "../../core/analyzeProject.js";
import { loadConfig, loadProjects, saveProjects } from "../../core/config.js";
import { writeRelationsNote } from "../../core/relations/note.js";
import { scanRelations } from "../../core/relations/scan.js";
import { createVaultBackend } from "../../vault/factory.js";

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

  const adapter = resolveEngineAdapter(config.aiEngine);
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

  const vault = createVaultBackend(config);
  await vault.init();

  for (const project of projects) {
    if (!project.consented) {
      // Sending a project's code to a third-party engine requires opt-in per
      // spec.md — silently skipping (not defaulting to "yes") is what makes
      // `sinapse projects consent` a real gate rather than a formality.
      console.log(`\n${project.name}: sem consentimento — rode \`sinapse projects consent ${project.name}\`.`);
      continue;
    }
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
      if (outcome.modulesFailed.length > 0) {
        // A failure that only shows as a smaller number reads like "nothing to
        // do here" — the one reading the output has to see it went wrong.
        console.error(
          `  ${outcome.modulesFailed.length} modulo(s) falharam e seguem desatualizados: ${outcome.modulesFailed.join(", ")}`,
        );
        process.exitCode = 1;
      }
      if (outcome.modulesDropped.length > 0) {
        // Never let a cap silently reduce coverage.
        console.log(`  fora do limite: ${outcome.modulesDropped.join(", ")}`);
      }
      if (outcome.sourceTruncated) {
        console.log(
          "  aviso: projeto tem mais arquivos do que o orcamento de fingerprint cobre — algumas mudancas podem nao ser detectadas.",
        );
      }
    } catch (err) {
      console.error(`  Erro ao analisar ${project.name}: ${(err as Error).message}`);
      // The scan used to exit 0 with a project having failed outright, so
      // nothing scripting around it could tell a good run from a bad one.
      process.exitCode = 1;
    }
  }

  await saveProjects(projects);

  // Local/CPU-only, same as the projectIndex.json refresh above — recomputed
  // silently on every scan, no separate command required for the common case.
  const { outcome, relations } = await scanRelations(projects);
  if (outcome.eligibleProjects >= 2) {
    await writeRelationsNote(vault, projects, relations, config.reconcileStrategy);
    console.log(
      `\nRelacoes entre projetos: ${outcome.newProposed} nova(s) candidata(s) (${relations.length} total).`,
    );
    const pending = relations.filter((r) => r.status === "proposed").length;
    if (pending > 0) console.log(`${pending} aguardando revisao — rode \`sinapse relations review\`.`);
  }

  console.log(`\nVault: ${config.vault.path}`);
}
