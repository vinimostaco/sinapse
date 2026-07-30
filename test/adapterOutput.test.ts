import { describe, expect, test } from "bun:test";
import { parseAnalysisOutput } from "../src/adapters/analysisOutput.js";

/** Rebuilds what `claude -p --output-format json` prints for a given answer. */
function envelope(result: string): string {
  return JSON.stringify({ type: "result", subtype: "success", result });
}

describe("parseAnalysisOutput", () => {
  test("aceita JSON limpo dentro do envelope", () => {
    const out = parseAnalysisOutput(
      envelope('{"summary":"resumo","sections":[{"heading":"H","body":"B"}],"links":["x"]}'),
    );
    expect(out.summary).toBe("resumo");
    expect(out.sections).toEqual([{ heading: "H", body: "B" }]);
    expect(out.links).toEqual(["x"]);
  });

  test("tolera cerca de codigo ```json", () => {
    const out = parseAnalysisOutput(envelope('```json\n{"summary":"cercado","sections":[]}\n```'));
    expect(out.summary).toBe("cercado");
  });

  test("tolera texto antes e depois do JSON", () => {
    // Regression: the fence regex was anchored, so any preamble made the whole
    // (already billed) call fail.
    const out = parseAnalysisOutput(
      envelope('Aqui esta o resultado:\n```JSON\n{"summary":"com preambulo","sections":[]}\n```\nEspero ter ajudado.'),
    );
    expect(out.summary).toBe("com preambulo");
  });

  test("rejeita analise vazia em vez de zerar a nota", () => {
    // Regression: an object with unexpected keys parsed into an empty result,
    // which overwrote a good note with nothing and was then cached as
    // up-to-date, so it never self-corrected.
    expect(() => parseAnalysisOutput(envelope('{"resumo":"chave errada","secoes":[]}'))).toThrow(
      /analise vazia/,
    );
  });

  test("rejeita secoes sem corpo", () => {
    expect(() =>
      parseAnalysisOutput(envelope('{"summary":"","sections":[{"heading":"H","body":"   "}]}')),
    ).toThrow(/analise vazia/);
  });

  test("rejeita array no lugar de objeto", () => {
    expect(() => parseAnalysisOutput(envelope("[1,2,3]"))).toThrow(/payload de analise valido/);
  });

  test("rejeita saida que nao e JSON", () => {
    expect(() => parseAnalysisOutput("isso nao e json de jeito nenhum")).toThrow(
      /interpretar a saida/,
    );
  });

  test("aceita payload sem envelope", () => {
    const out = parseAnalysisOutput('{"summary":"direto","sections":[]}');
    expect(out.summary).toBe("direto");
  });

  test("erro dentro do envelope vira a mensagem real, nao 'analise vazia'", () => {
    // Resposta literal do `gemini -p "" -o json` sem GEMINI_API_KEY — note que
    // ele sai com codigo 0, entao o erro so existe aqui dentro. Sem isso o
    // usuario recebia "analise vazia" e nenhuma pista da causa.
    const saidaReal = JSON.stringify({
      session_id: "451d194c-f1b1-41ce-ba66-8c93a2dccd1b",
      error: {
        type: "Error",
        message: "When using Gemini API, you must specify the GEMINI_API_KEY environment variable.",
        code: 41,
      },
    });
    expect(() => parseAnalysisOutput(saidaReal)).toThrow(/GEMINI_API_KEY/);
  });

  test("aceita o envelope 'response' de outras CLIs", () => {
    // Cada CLI embrulha a resposta do modelo na propria chave: o Claude Code usa
    // "result", a saida JSON do Gemini usa "response".
    const out = parseAnalysisOutput(
      JSON.stringify({ response: '{"summary":"de outra CLI","sections":[]}' }),
    );
    expect(out.summary).toBe("de outra CLI");
  });
});
