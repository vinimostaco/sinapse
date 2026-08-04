import type { ProjectRecord, SinapseConfig } from "../core/types.js";

export type ExclusionReason = "sem-consentimento-global" | "sem-consentimento-de-codigo" | "removido";

/**
 * Whether the user ever agreed to expose anything over MCP.
 *
 * Gate zero: without it nothing is served, regardless of the per-project flags.
 * A server that answered before this was given would leak on first run, which
 * is exactly what the per-project flags cannot protect against — they are
 * opt-out, so their default is "yes".
 */
export function mcpConsentGiven(config: SinapseConfig): boolean {
  return typeof config.mcp?.consentedAt === "string" && config.mcp.consentedAt !== "";
}

/**
 * Why a project is not served, or null when it is.
 *
 * Returns the reason rather than a boolean so the CLI can tell the user which
 * of the three gates stopped it — "not exposed" with no cause is the kind of
 * privacy state people work around by turning everything on.
 */
export function exclusionReason(
  config: SinapseConfig,
  project: ProjectRecord,
): ExclusionReason | null {
  if (!mcpConsentGiven(config)) return "sem-consentimento-global";
  // Consent to send code to an engine is a prerequisite, not a substitute: a
  // project the user never cleared for analysis has no business being served
  // either, and `consented` is strict-true by its own fail-closed rule.
  if (project.consented !== true) return "sem-consentimento-de-codigo";
  if (project.mcpShared === false) return "removido";
  return null;
}

export function isExposed(config: SinapseConfig, project: ProjectRecord): boolean {
  return exclusionReason(config, project) === null;
}

export function exposedProjects(
  config: SinapseConfig,
  projects: ProjectRecord[],
): ProjectRecord[] {
  return projects.filter((p) => isExposed(config, p));
}

/**
 * What the user is agreeing to hand over. Shown verbatim before the yes.
 *
 * Says "any client" on purpose: stdio carries no client identity, so the
 * consent cannot be scoped to one tool. Implying otherwise would promise a
 * granularity the transport does not have.
 */
export const CONSENT_DISCLOSURE = [
  "O servidor MCP entrega, para qualquer cliente que voce conectar:",
  "  · o nome de cada projeto e o caminho absoluto dele nesta maquina",
  "  · a descricao de arquitetura gerada pela IA (a nota do vault)",
  "  · as regras que voce declarou e as relacoes que voce confirmou",
  "",
  "Nao entrega o codigo-fonte dos projetos, e nao escreve nada: o servidor so le.",
  "",
  "O transporte (stdio) nao identifica quem esta chamando — o consentimento vale",
  "para qualquer processo que consiga executar `sinapse mcp`, nao para um cliente",
  "especifico. Um projeto pode ser removido depois com `sinapse projects mcp deny`.",
].join("\n");
