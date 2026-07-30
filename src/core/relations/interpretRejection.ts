import type { AiEngineAdapter } from "../../adapters/types.js";
import type { ProjectRecord } from "../types.js";
import type { ProjectRelation } from "./types.js";

export const REJECTION_INTERPRET_PROMPT = [
  "Voce esta ajudando a revisar uma relacao candidata entre dois projetos de codigo, proposta por heuristica.",
  "O usuario rejeitou a proposta e explicou o motivo em texto livre.",
  "Classifique a explicacao em EXATAMENTE um destes rotulos, escrito em 'summary':",
  '  "false-positive": a proposta esta simplesmente errada, nao ha nada a generalizar.',
  '  "generic-identifier": o identificador da proposta e generico demais (ex: nome comum de tabela/campo) e deveria parar de gerar propostas em QUALQUER par de projetos.',
  '  "real-relation-different": a explicacao na verdade descreve uma relacao real entre os mesmos dois projetos, so que diferente da proposta.',
  'Em "sections", inclua sempre {"heading":"descricao","body": <justificativa curta>} e, quando o rotulo for "generic-identifier" ou "real-relation-different", tambem {"heading":"identificador_sugerido","body": <identificador ou frase curta>}.',
].join(" ");

const ALLOWED_CLASSIFICATIONS = new Set([
  "false-positive",
  "generic-identifier",
  "real-relation-different",
]);

export interface RejectionInterpretation {
  classification: "false-positive" | "generic-identifier" | "real-relation-different";
  identifier?: string;
  note?: string;
}

function candidateContext(
  relation: ProjectRelation,
  fromProject: ProjectRecord,
  toProject: ProjectRecord,
): string {
  const evidenceLines = relation.evidence
    .slice(0, 6)
    .map((e) => `- [${e.role ?? "?"}] ${e.file ?? "?"}${e.line ? `:${e.line}` : ""}: ${e.excerpt}`)
    .join("\n");
  return [
    `Tipo da proposta: ${relation.kind}`,
    `Projeto que dependeria (from): ${fromProject.name}`,
    `Projeto do qual dependeria (to): ${toProject.name}`,
    `Identificador: ${relation.identifier}`,
    "Evidencia:",
    evidenceLines,
  ].join("\n");
}

/**
 * The only AI call in the relations feature. Restricted to 3 fixed labels and
 * a short extracted identifier — never an open prompt that edits heuristic
 * code. Fails closed: any response outside the expected contract (including a
 * parse/call error) is treated as "false-positive", so a garbled reply can
 * never auto-suppress an identifier globally or auto-confirm a relation.
 */
export async function interpretRejection(
  adapter: AiEngineAdapter,
  params: {
    relation: ProjectRelation;
    rejectionReason: string;
    fromProject: ProjectRecord;
    toProject: ProjectRecord;
  },
): Promise<RejectionInterpretation> {
  const { relation, rejectionReason, fromProject, toProject } = params;
  const prompt = [
    REJECTION_INTERPRET_PROMPT,
    candidateContext(relation, fromProject, toProject),
    `Motivo da rejeicao (texto do usuario): ${rejectionReason}`,
  ].join("\n\n");

  try {
    const result = await adapter.invoke(prompt, {
      projectName: `${fromProject.name} -> ${toProject.name}`,
      projectPath: fromProject.path,
      files: [],
    });

    const classification = result.summary.trim();
    if (!ALLOWED_CLASSIFICATIONS.has(classification)) {
      return { classification: "false-positive" };
    }

    const identifier = result.sections.find((s) => s.heading === "identificador_sugerido")?.body?.trim();
    const note = result.sections.find((s) => s.heading === "descricao")?.body?.trim();
    return {
      classification: classification as RejectionInterpretation["classification"],
      identifier: identifier || undefined,
      note: note || undefined,
    };
  } catch {
    return { classification: "false-positive" };
  }
}
