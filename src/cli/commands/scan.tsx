import { render } from "ink";
import { resolveEngineAdapter } from "../../adapters/registry.js";
import { loadConfig, loadProjects } from "../../core/config.js";
import { createVaultBackend } from "../../vault/factory.js";
import { ScanApp } from "../ScanApp.js";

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

  const instance = render(
    <ScanApp projects={projects} adapter={adapter} vault={vault} config={config} force={opts.force ?? false} />,
  );
  await instance.waitUntilExit();
}
