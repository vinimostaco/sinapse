import { describe, expect, test } from "bun:test";
import { chainedAdapter } from "../src/adapters/chain.js";
import type { AdapterDetection, AiEngineAdapter, AnalysisResult, InvokeContext } from "../src/adapters/types.js";

const OK: AnalysisResult = { summary: "ok", sections: [], links: [] };

const CONTEXT: InvokeContext = {
  projectName: "p",
  projectPath: "/tmp/p",
  files: [],
};

function fakeAdapter(opts: {
  id: string;
  detection?: Partial<AdapterDetection>;
  invoke?: (ctx: InvokeContext) => Promise<AnalysisResult>;
}): AiEngineAdapter {
  return {
    id: opts.id,
    displayName: opts.id,
    async detect() {
      return {
        installed: true,
        confidence: "high",
        canIncurCost: false,
        ...opts.detection,
      } as AdapterDetection;
    },
    invoke: (_prompt, ctx) =>
      opts.invoke ? opts.invoke(ctx) : Promise.reject(new Error(`${opts.id} falhou`)),
  };
}

describe("chainedAdapter", () => {
  test("um unico motor e devolvido sem envolucro", () => {
    const only = fakeAdapter({ id: "so-esse" });
    expect(chainedAdapter([only])).toBe(only);
  });

  test("cadeia vazia e erro, nao um motor que sempre falha", () => {
    expect(() => chainedAdapter([])).toThrow(/vazia/);
  });

  test("cai para o proximo motor quando o primeiro falha", async () => {
    const chain = chainedAdapter([
      fakeAdapter({ id: "quebrado" }),
      fakeAdapter({ id: "bom", invoke: async () => OK }),
    ]);

    expect(await chain.invoke("spec", CONTEXT)).toEqual(OK);
  });

  test("nao chama motores seguintes quando o primeiro responde", async () => {
    let segundoChamado = false;
    const chain = chainedAdapter([
      fakeAdapter({ id: "primeiro", invoke: async () => OK }),
      fakeAdapter({
        id: "segundo",
        invoke: async () => {
          segundoChamado = true;
          return OK;
        },
      }),
    ]);

    await chain.invoke("spec", CONTEXT);
    expect(segundoChamado).toBe(false);
  });

  test("analise vazia conta como falha e passa a vez", async () => {
    // Uma resposta vazia e exatamente o caso que a Fase 2 mandou rejeitar antes
    // de escrever no vault — na cadeia, ela tem que virar a vez do proximo motor.
    const chain = chainedAdapter([
      fakeAdapter({
        id: "vazio",
        invoke: () => Promise.reject(new Error("Motor de IA retornou uma analise vazia")),
      }),
      fakeAdapter({ id: "bom", invoke: async () => OK }),
    ]);

    expect(await chain.invoke("spec", CONTEXT)).toEqual(OK);
  });

  test("todos falhando reporta o motivo de cada motor", async () => {
    const chain = chainedAdapter([
      fakeAdapter({ id: "a", invoke: () => Promise.reject(new Error("key invalida")) }),
      fakeAdapter({ id: "b", invoke: () => Promise.reject(new Error("servidor fora")) }),
    ]);

    const err = await chain.invoke("spec", CONTEXT).then(
      () => null,
      (e: Error) => e,
    );
    expect(err?.message).toContain("key invalida");
    expect(err?.message).toContain("servidor fora");
  });

  test("o prazo e da cadeia inteira, nao de cada motor", async () => {
    // Regressao: com prazo por motor, tres motores travados prenderiam um slot
    // da fila por 3x o timeout configurado.
    const recebidos: Array<number | undefined> = [];
    const lento = (id: string): AiEngineAdapter =>
      fakeAdapter({
        id,
        invoke: async (ctx) => {
          recebidos.push(ctx.timeoutMs);
          await new Promise((r) => setTimeout(r, 60));
          throw new Error(`${id} travou`);
        },
      });

    const chain = chainedAdapter([lento("a"), lento("b")]);
    await chain.invoke("spec", { ...CONTEXT, timeoutMs: 200 }).catch(() => {});

    expect(recebidos).toHaveLength(2);
    expect(recebidos[0]).toBeLessThanOrEqual(200);
    // O segundo motor so recebe o que sobrou depois do primeiro ter gasto ~60ms.
    expect(recebidos[1]!).toBeLessThan(recebidos[0]!);
  });

  test("motor nao e tentado quando o prazo da cadeia ja acabou", async () => {
    let tentado = false;
    const chain = chainedAdapter([
      fakeAdapter({
        id: "devorador",
        invoke: async () => {
          await new Promise((r) => setTimeout(r, 80));
          throw new Error("estourou");
        },
      }),
      fakeAdapter({
        id: "tardio",
        invoke: async () => {
          tentado = true;
          return OK;
        },
      }),
    ]);

    const err = await chain.invoke("spec", { ...CONTEXT, timeoutMs: 30 }).then(
      () => null,
      (e: Error) => e,
    );
    expect(tentado).toBe(false);
    expect(err?.message).toContain("prazo da cadeia esgotado");
  });

  test("detect avisa de custo se qualquer motor alcancavel cobra", async () => {
    const chain = chainedAdapter([
      fakeAdapter({ id: "local", detection: { canIncurCost: false } }),
      fakeAdapter({ id: "pago", detection: { canIncurCost: true } }),
    ]);

    expect((await chain.detect()).canIncurCost).toBe(true);
  });

  test("detect ignora custo de motor indisponivel", async () => {
    const chain = chainedAdapter([
      fakeAdapter({ id: "local", detection: { canIncurCost: false } }),
      fakeAdapter({ id: "pago", detection: { installed: false, canIncurCost: true } }),
    ]);

    const detection = await chain.detect();
    expect(detection.installed).toBe(true);
    expect(detection.canIncurCost).toBe(false);
  });

  test("cadeia sem nenhum motor disponivel se reporta indisponivel", async () => {
    const chain = chainedAdapter([
      fakeAdapter({ id: "a", detection: { installed: false } }),
      fakeAdapter({ id: "b", detection: { installed: false } }),
    ]);

    expect((await chain.detect()).installed).toBe(false);
  });
});
