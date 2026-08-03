import type { ProjectRecord } from "../core/types.js";
import { MODULES_HEADING, RULES_HEADING, renderRulesSection } from "../vault/templates.js";
import type { StoredNote } from "../vault/types.js";

const HEADING = "## Contexto do projeto (Sinapse)";

/**
 * Cuts the hub note down to the AI's prose.
 *
 * `analyzeProject` appends two deterministic sections after it — the rules and
 * the module list. The rules are re-rendered here from the project record
 * instead, because that is the authoritative copy: a rule added after the last
 * scan is already in the record while the note still shows the old set. The
 * module list is dropped outright: it is Obsidian wikilinks into the vault,
 * which from inside the repository point at files that do not exist and would
 * send an agent looking for them.
 */
function aiProse(generated: string): string {
  return generated.split(RULES_HEADING)[0]!.split(MODULES_HEADING)[0]!.trim();
}

/** Null when there is nothing worth writing — no analysis yet and no rules. */
export function renderContextContent(project: ProjectRecord, note: StoredNote | null): string | null {
  const prose = note ? aiProse(note.generated) : "";
  const rules = project.rules ?? [];
  if (prose === "" && rules.length === 0) return null;

  const parts = [HEADING, provenance(note)];
  if (prose !== "") parts.push(prose);
  if (rules.length > 0) parts.push(renderRulesSection(rules));

  return parts.filter((p) => p !== "").join("\n\n");
}

/**
 * Says where this came from and how stale it may be. An agent that reads a
 * description generated before the last three commits should be able to tell —
 * serving it as though it were current is worse than not serving it.
 */
function provenance(note: StoredNote | null): string {
  if (!note) {
    return "_Regras declaradas pelo usuario no Sinapse. O projeto ainda nao foi analisado — rode `sinapse scan`._";
  }

  const when = note.generatedAt ? ` em ${note.generatedAt}` : "";
  const base = `_Gerado pelo Sinapse${when} a partir do vault. Nao edite entre os marcadores: \`sinapse export\` reescreve esta secao._`;

  if (note.status === "conflict") {
    return `${base}\n\n> [!warning] A nota no vault esta em conflito — o codigo mudou e a versao gerada foi editada a mao. Rode \`sinapse review\`; o texto abaixo pode estar desatualizado.`;
  }
  if (note.status === "stale") {
    return `${base}\n\n> [!note] O codigo mudou desde esta analise. Rode \`sinapse scan\` para atualizar.`;
  }
  return base;
}
