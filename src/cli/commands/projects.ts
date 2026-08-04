import fs from "node:fs/promises";
import { discoverProjects } from "../../core/scanner.js";
import { loadConfig, loadProjects, saveProjects } from "../../core/config.js";
import { expandUserPath } from "../../core/paths.js";
import { projectIdFor } from "../../core/projectId.js";
import { findProject, selectProjects } from "../../core/resolveProject.js";
import type { ProjectRecord } from "../../core/types.js";
import { mcpConsentGiven } from "../../mcp/consent.js";

async function requireConfig() {
  const config = await loadConfig();
  if (!config) {
    console.error("Nenhuma configuracao encontrada. Rode `sinapse` para configurar primeiro.");
    process.exitCode = 1;
    return null;
  }
  return config;
}

export async function projectsList(): Promise<void> {
  const projects = await loadProjects();
  if (projects.length === 0) {
    console.log("Nenhum projeto habilitado.");
    return;
  }
  for (const p of projects) {
    const missing = await fs
      .stat(p.path)
      .then((s) => !s.isDirectory())
      .catch(() => true);
    const last = p.lastFullScan ? `ultimo scan ${p.lastFullScan}` : "nunca escaneado";
    // A path that no longer exists is watched forever with no signal otherwise.
    console.log(`${p.name}${missing ? "  [CAMINHO NAO ENCONTRADO]" : ""}`);
    console.log(`  ${p.path}`);
    console.log(`  ${last} · consentimento: ${p.consented ? "sim" : "pendente"}`);
  }
}

/**
 * Adds a project by path. Onboarding used to be the only way in, and re-running
 * it overwrites the whole config — so there was no way to enroll one more
 * project without losing the rest.
 */
export async function projectsAdd(rawPath: string | undefined): Promise<void> {
  if (!(await requireConfig())) return;
  if (!rawPath) {
    console.error("Uso: sinapse projects add <caminho>");
    process.exitCode = 1;
    return;
  }

  const target = expandUserPath(rawPath);
  const stat = await fs.stat(target).catch(() => null);
  if (!stat?.isDirectory()) {
    console.error(`Diretorio nao encontrado: ${target}`);
    process.exitCode = 1;
    return;
  }

  const projects = await loadProjects();
  if (projects.some((p) => p.path === target)) {
    console.log(`Projeto ja habilitado: ${target}`);
    return;
  }

  // Confirm it actually looks like a project, but let the user override — their
  // machine, their call.
  const discovered = await discoverProjects([target], { maxDepth: 0 });
  const match = discovered.find((d) => d.path === target);
  if (!match) {
    console.log(`Aviso: nenhum marcador de projeto (.git, package.json, ...) encontrado em ${target}.`);
  }

  const id = projectIdFor(target);
  const record: ProjectRecord = {
    id,
    path: target,
    name: match?.name ?? target.split("/").filter(Boolean).pop() ?? id,
    enabledAt: new Date().toISOString(),
    vaultSubpath: id,
    lastFullScan: null,
    consented: false,
  };

  await saveProjects([...projects, record]);
  console.log(`Adicionado: ${record.name} (${target})`);
  console.log("Rode `sinapse projects consent` antes do primeiro envio ao motor de IA.");
}

export async function projectsRemove(nameOrPath: string | undefined): Promise<void> {
  if (!nameOrPath) {
    console.error("Uso: sinapse projects remove <nome|caminho>");
    process.exitCode = 1;
    return;
  }

  const projects = await loadProjects();
  const target = expandUserPath(nameOrPath);
  const kept = projects.filter((p) => p.name !== nameOrPath && p.path !== target);

  if (kept.length === projects.length) {
    console.error(`Projeto nao encontrado: ${nameOrPath}`);
    process.exitCode = 1;
    return;
  }

  await saveProjects(kept);
  console.log(`Removido: ${nameOrPath}`);
  console.log("As notas ja geradas continuam no vault — apague manualmente se quiser.");
}

/**
 * Records explicit consent per project before its code is sent to a third-party
 * engine. spec.md lists this in the onboarding flow, and it is the main
 * mitigation for the privacy risk the project documented for itself.
 */
export async function projectsConsent(nameOrPath: string | undefined): Promise<void> {
  const projects = await loadProjects();
  if (projects.length === 0) {
    console.log("Nenhum projeto habilitado.");
    return;
  }

  const selected = selectProjects(projects, nameOrPath);

  if (selected.length === 0) {
    console.error(`Projeto nao encontrado: ${nameOrPath}`);
    process.exitCode = 1;
    return;
  }

  for (const p of selected) p.consented = true;
  await saveProjects(projects);
  console.log(`Consentimento registrado para ${selected.length} projeto(s).`);
}

export async function projectsRevoke(nameOrPath: string | undefined): Promise<void> {
  if (!nameOrPath) {
    console.error("Uso: sinapse projects revoke <nome|caminho>");
    process.exitCode = 1;
    return;
  }
  const projects = await loadProjects();
  const selected = selectProjects(projects, nameOrPath);
  if (selected.length === 0) {
    console.error(`Projeto nao encontrado: ${nameOrPath}`);
    process.exitCode = 1;
    return;
  }
  for (const p of selected) p.consented = false;
  await saveProjects(projects);
  console.log(`Consentimento revogado: ${nameOrPath}. Nenhum codigo dele sera enviado a IA.`);
}

/**
 * Adds or removes a project from what the MCP server serves.
 *
 * A separate axis from `consent`/`revoke`: that one is about sending code to an
 * AI engine, this one about serving already-generated notes to a connected
 * client. Denying here never touches the code consent, and vice versa.
 */
async function setMcpShared(nameOrPath: string | undefined, shared: boolean): Promise<void> {
  const verb = shared ? "allow" : "deny";
  if (!nameOrPath) {
    console.error(`Uso: sinapse projects mcp ${verb} <nome|caminho>`);
    process.exitCode = 1;
    return;
  }
  const projects = await loadProjects();
  const project = findProject(projects, nameOrPath);
  if (!project) {
    console.error(`Projeto nao encontrado: ${nameOrPath}`);
    process.exitCode = 1;
    return;
  }

  project.mcpShared = shared;
  await saveProjects(projects);

  if (!shared) {
    console.log(`${project.name} nao sera mais servido pelo MCP.`);
    return;
  }
  console.log(`${project.name} volta a ser servido pelo MCP.`);
  // Saying "allowed" without this would overstate it: the global consent and
  // the code consent are both still gates in front of this flag.
  const config = await loadConfig();
  if (config && !mcpConsentGiven(config)) {
    console.log("Falta o consentimento geral — rode `sinapse mcp setup`.");
  } else if (project.consented !== true) {
    console.log(`Falta o consentimento de codigo — rode \`sinapse projects consent ${project.name}\`.`);
  }
}

export function projectsMcpAllow(nameOrPath: string | undefined): Promise<void> {
  return setMcpShared(nameOrPath, true);
}

export function projectsMcpDeny(nameOrPath: string | undefined): Promise<void> {
  return setMcpShared(nameOrPath, false);
}

/**
 * Short architecture/convention principles the AI should respect when
 * describing this project — see specs/003-regras-do-projeto/spec.md. Kept as
 * a small, dedicated command rather than folded into onboarding-only input,
 * same reasoning as `projectsAdd`: no reason to lose the rest of the config
 * just to add or fix one rule later.
 */
export async function projectsRulesList(nameOrPath: string | undefined): Promise<void> {
  if (!nameOrPath) {
    console.error("Uso: sinapse projects rules list <nome|caminho>");
    process.exitCode = 1;
    return;
  }
  const projects = await loadProjects();
  const project = findProject(projects, nameOrPath);
  if (!project) {
    console.error(`Projeto nao encontrado: ${nameOrPath}`);
    process.exitCode = 1;
    return;
  }
  const rules = project.rules ?? [];
  if (rules.length === 0) {
    console.log(`Nenhuma regra declarada para ${project.name}.`);
    return;
  }
  rules.forEach((r, i) => console.log(`${i + 1}. ${r}`));
}

export async function projectsRulesAdd(
  nameOrPath: string | undefined,
  rule: string | undefined,
): Promise<void> {
  if (!nameOrPath || !rule) {
    console.error('Uso: sinapse projects rules add <nome|caminho> "<regra>"');
    process.exitCode = 1;
    return;
  }
  const projects = await loadProjects();
  const project = findProject(projects, nameOrPath);
  if (!project) {
    console.error(`Projeto nao encontrado: ${nameOrPath}`);
    process.exitCode = 1;
    return;
  }
  project.rules = [...(project.rules ?? []), rule.trim()];
  await saveProjects(projects);
  console.log(`Regra adicionada a ${project.name} (${project.rules.length} no total).`);
  console.log("Rode `sinapse scan` para refletir no vault.");
}

export async function projectsRulesRemove(
  nameOrPath: string | undefined,
  indexArg: string | undefined,
): Promise<void> {
  const index = Number(indexArg);
  if (!nameOrPath || !indexArg || !Number.isInteger(index) || index < 1) {
    console.error("Uso: sinapse projects rules remove <nome|caminho> <indice>");
    console.error("O indice e o numero mostrado por `sinapse projects rules list`.");
    process.exitCode = 1;
    return;
  }
  const projects = await loadProjects();
  const project = findProject(projects, nameOrPath);
  if (!project) {
    console.error(`Projeto nao encontrado: ${nameOrPath}`);
    process.exitCode = 1;
    return;
  }
  const rules = project.rules ?? [];
  if (index > rules.length) {
    console.error(`Indice fora do intervalo: ${project.name} tem ${rules.length} regra(s).`);
    process.exitCode = 1;
    return;
  }
  const [removed] = rules.splice(index - 1, 1);
  project.rules = rules;
  await saveProjects(projects);
  console.log(`Removida: ${removed}`);
}
