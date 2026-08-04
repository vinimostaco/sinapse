import readline from "node:readline/promises";
import { loadConfig, loadProjects, saveConfig } from "../../core/config.js";
import type { ProjectRecord, SinapseConfig } from "../../core/types.js";
import { CONSENT_DISCLOSURE, exclusionReason, mcpConsentGiven } from "../../mcp/consent.js";
import { registrationCommand, requiredEnv } from "../../mcp/env.js";

async function requireConfig(): Promise<SinapseConfig | null> {
  const config = await loadConfig();
  if (!config) {
    console.error("Nenhuma configuracao encontrada. Rode `sinapse` primeiro.");
    process.exitCode = 1;
    return null;
  }
  return config;
}

function describe(config: SinapseConfig, project: ProjectRecord): string {
  const reason = exclusionReason(config, project);
  const detail: Record<string, string> = {
    "sem-consentimento-global": "fora — consentimento de MCP nao dado",
    "sem-consentimento-de-codigo": "fora — projeto sem consentimento (`sinapse projects consent`)",
    removido: "fora — removido com `projects mcp deny`",
  };
  return reason === null ? "exposto" : detail[reason]!;
}

async function confirm(question: string): Promise<boolean> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(`${question} [s/N] `);
    return /^s(im)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

/**
 * The one explicit yes that turns the MCP server on.
 *
 * Deliberately a command of its own rather than a question inside onboarding:
 * most users will never run an MCP client, and a privacy decision asked before
 * anyone needs it gets answered reflexively.
 */
export async function mcpSetup(args: string[]): Promise<void> {
  const config = await requireConfig();
  if (!config) return;
  const projects = await loadProjects();
  const assumeYes = args.includes("--yes");

  if (projects.length === 0) {
    console.log("Nenhum projeto habilitado — nada a expor. Rode `sinapse` ou `sinapse projects add`.");
    return;
  }

  console.log(CONSENT_DISCLOSURE);
  console.log("");

  // Shown as the set it will be *after* consent, so the list is what the yes
  // actually buys — not the (empty) current state, which would read as a bug.
  const withConsent: SinapseConfig = { ...config, mcp: { consentedAt: "preview" } };
  const wouldExpose = projects.filter((p) => exclusionReason(withConsent, p) === null);

  console.log(`Projetos que passariam a ser expostos (${wouldExpose.length} de ${projects.length}):`);
  for (const p of projects) {
    console.log(`  ${p.name} — ${describe(withConsent, p)}`);
    console.log(`    ${p.path}`);
  }
  console.log("");

  if (mcpConsentGiven(config)) {
    console.log(`Consentimento ja registrado em ${config.mcp!.consentedAt}.`);
    console.log("Para revogar tudo, rode `sinapse mcp revoke`. Para registrar o servidor:");
    console.log("");
    printRegistration(config);
    return;
  }

  if (wouldExpose.length === 0) {
    console.log("Nenhum projeto seria exposto mesmo com o consentimento — nada a decidir ainda.");
    return;
  }

  if (!assumeYes) {
    if (!process.stdin.isTTY) {
      console.error("`sinapse mcp setup` precisa de um terminal, ou de `--yes` para confirmar sem perguntar.");
      process.exitCode = 1;
      return;
    }
    if (!(await confirm("Autorizar o servidor MCP a expor esses projetos?"))) {
      console.log("Nada foi autorizado.");
      return;
    }
  }

  config.mcp = { consentedAt: new Date().toISOString() };
  await saveConfig(config);
  console.log("Autorizado. Registre o servidor no seu cliente:");
  console.log("");
  printRegistration(config);
}

/**
 * The registration line, plus whatever environment has to travel with it.
 *
 * Printed instead of just naming the command because the variables are the part
 * people miss: the client spawns the server without sourcing a shell profile,
 * so anything exported in `.zshrc` is simply absent.
 */
function printRegistration(config: SinapseConfig): void {
  const required = requiredEnv(config);
  console.log(`  ${registrationCommand(required)}`);

  if (required.length === 0) return;
  console.log("");
  console.log("Substitua os valores entre <> — o cliente nao le seu shell, entao essas");
  console.log("variaveis precisam ser passadas no registro:");
  for (const r of required) {
    console.log(`  ${r.name} — ${r.why}${r.present ? "" : "  [nao definida no seu shell agora]"}`);
  }
}

export async function mcpStatus(): Promise<void> {
  const config = await requireConfig();
  if (!config) return;
  const projects = await loadProjects();

  console.log(
    mcpConsentGiven(config)
      ? `Consentimento de MCP: dado em ${config.mcp!.consentedAt}`
      : "Consentimento de MCP: nao dado — nenhum projeto e servido. Rode `sinapse mcp setup`.",
  );
  if (projects.length === 0) {
    console.log("Nenhum projeto habilitado.");
    return;
  }
  console.log("");
  for (const p of projects) console.log(`  ${p.name} — ${describe(config, p)}`);

  // Only meaningful once something would actually be served.
  if (!mcpConsentGiven(config)) return;
  const missing = requiredEnv(config).filter((r) => !r.present);
  if (missing.length === 0) return;
  console.log("");
  console.log("Variaveis que o cliente precisa passar ao servidor e que nao estao no seu shell:");
  for (const r of missing) console.log(`  ${r.name} — ${r.why}`);
}

/**
 * Turns the server off wholesale. Kept separate from `projects mcp deny` so a
 * user who wants everything off does not have to walk the project list.
 */
export async function mcpRevoke(): Promise<void> {
  const config = await requireConfig();
  if (!config) return;
  if (!mcpConsentGiven(config)) {
    console.log("O consentimento de MCP ja nao estava dado.");
    return;
  }
  delete config.mcp;
  await saveConfig(config);
  console.log("Consentimento revogado. O servidor MCP nao expoe mais nenhum projeto.");
  console.log("As escolhas por projeto (`projects mcp deny`) continuam guardadas.");
}
