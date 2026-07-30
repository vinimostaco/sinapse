import { loadConfig, loadProjects } from "../../core/config.js";
import { scanRelations } from "../../core/relations/scan.js";
import { writeRelationsNote } from "../../core/relations/note.js";
import { loadRelations } from "../../core/relations/store.js";
import { ObsidianVaultBackend } from "../../vault/obsidian.js";

async function requireConfig() {
  const config = await loadConfig();
  if (!config) {
    console.error("Nenhuma configuracao encontrada. Rode `sinapse` para configurar primeiro.");
    process.exitCode = 1;
    return null;
  }
  return config;
}

export async function relationsScan(): Promise<void> {
  const config = await requireConfig();
  if (!config) return;

  const projects = await loadProjects();
  if (projects.length === 0) {
    console.log("Nenhum projeto habilitado.");
    return;
  }

  const vault = new ObsidianVaultBackend(config.vault.path);
  await vault.init();

  const { outcome, relations } = await scanRelations(projects);
  console.log(`Projetos elegiveis: ${outcome.eligibleProjects}`);
  if (outcome.skippedProjects.length > 0) {
    console.log(
      `Fora da analise (sem consentimento ou nunca escaneados): ${outcome.skippedProjects.join(", ")}`,
    );
  }
  console.log(`Candidatas encontradas: ${outcome.candidatesFound} (${outcome.newProposed} nova(s))`);

  await writeRelationsNote(vault, projects, relations, config.reconcileStrategy);

  const pending = relations.filter((r) => r.status === "proposed").length;
  if (pending > 0) {
    console.log(`\n${pending} candidata(s) aguardando revisao — rode \`sinapse relations review\`.`);
  }
}

export async function relationsList(): Promise<void> {
  const projects = await loadProjects();
  const relations = await loadRelations();
  if (relations.length === 0) {
    console.log("Nenhuma relacao detectada ainda. Rode `sinapse relations scan`.");
    return;
  }

  const nameOf = (id: string) => projects.find((p) => p.id === id)?.name ?? id;
  for (const r of relations) {
    console.log(`[${r.status}] ${r.kind} :: ${nameOf(r.fromProjectId)} -> ${nameOf(r.toProjectId)} :: ${r.identifier}`);
  }
}
