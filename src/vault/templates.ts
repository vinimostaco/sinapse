import type { AnalysisResult } from "../adapters/types.js";
import { wrapRegion } from "./regions.js";

export function renderAnalysisMarkdown(result: AnalysisResult): string {
  const parts = [result.summary.trim()];
  for (const section of result.sections) {
    parts.push(`### ${section.heading}\n\n${section.body.trim()}`);
  }
  return parts.join("\n\n");
}

export function renderNoteBody(opts: {
  generatedMarkdown: string;
  userMarkdown: string | null;
  proposedMarkdown: string | null;
}): string {
  const parts: string[] = [
    "> [!info] Gerado automaticamente pelo Sinapse — verifique antes de confiar cegamente.",
    wrapRegion("generated", opts.generatedMarkdown),
  ];

  if (opts.proposedMarkdown) {
    parts.push(
      "> [!warning] O codigo-fonte mudou mas esta nota foi editada manualmente — revise a atualizacao proposta abaixo (`sinapse review`).",
    );
    parts.push(wrapRegion("proposed", opts.proposedMarkdown));
  }

  parts.push("## Notas do usuario");
  parts.push(
    wrapRegion(
      "user",
      opts.userMarkdown ?? "_Adicione suas anotacoes aqui — o Sinapse nunca sobrescreve esta secao._",
    ),
  );

  return parts.join("\n\n") + "\n";
}
