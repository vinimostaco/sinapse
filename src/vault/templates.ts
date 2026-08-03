import yaml from "js-yaml";
import type { AnalysisResult } from "../adapters/types.js";
import { wrapRegion } from "./regions.js";
import type { GeneratedNoteInput } from "./types.js";

export function renderAnalysisMarkdown(result: AnalysisResult): string {
  const parts = [result.summary.trim()];
  for (const section of result.sections) {
    parts.push(`### ${section.heading}\n\n${section.body.trim()}`);
  }
  return parts.filter((p) => p !== "").join("\n\n");
}

/**
 * Deterministic, not AI-authored — same category as the module list glued on
 * in analyzeProject.ts. Lives inside the same `generated` region rather than a
 * region of its own; see specs/003-regras-do-projeto/plan.md, "Decisão
 * central", for why a second region was rejected.
 */
export function renderRulesSection(rules: string[]): string {
  if (rules.length === 0) return "";
  return `${RULES_HEADING}\n\n${rules.map((r) => `- ${r}`).join("\n")}`;
}

/**
 * The deterministic sections appended after the AI's prose, as constants because
 * the export (src/export/) has to find where that prose ends in order to leave
 * them out — duplicating the literals would let the two drift apart silently.
 */
export const RULES_HEADING = "### Regras do projeto";
export const MODULES_HEADING = "### Modulos";

export const USER_REGION_PLACEHOLDER =
  "_Adicione suas anotacoes aqui — o Sinapse nunca sobrescreve esta secao._";

/**
 * Used only for a note that does not exist yet. Every later write edits the file
 * in place (see noteFile.ts) — re-rendering an existing note from this template
 * would delete anything the template has no slot for.
 */
export function renderNewNote(
  input: GeneratedNoteInput,
  generatedBody: string,
  sinapse: Record<string, unknown>,
): string {
  const frontmatter = yaml
    .dump({ sinapse, tags: input.tags }, { lineWidth: 100 })
    .replace(/\n+$/, "");

  const body = [
    `# ${input.title}`,
    "",
    "> [!info] Gerado automaticamente pelo Sinapse — verifique antes de confiar cegamente.",
    "",
    wrapRegion("generated", generatedBody),
    "",
    "## Notas do usuario",
    "",
    wrapRegion("user", USER_REGION_PLACEHOLDER),
    "",
  ].join("\n");

  return `---\n${frontmatter}\n---\n\n${body}`;
}
