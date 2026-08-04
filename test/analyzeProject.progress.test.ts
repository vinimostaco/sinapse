import { describe, expect, test } from "bun:test";
import fs from "node:fs/promises";
import path from "node:path";
import { analyzeProject, moduleNoteRelPath } from "../src/core/analyzeProject.js";
import { loadProjectIndex } from "../src/core/projectIndex.js";
import { ObsidianVaultBackend } from "../src/vault/obsidian.js";
import type {
  AdapterDetection,
  AiEngineAdapter,
  AnalysisResult,
  InvokeContext,
} from "../src/adapters/types.js";
import type { ProjectRecord } from "../src/core/types.js";
import { tmpDir } from "./helpers.js";

/** Fails whichever calls the test says to, so a partial pass can be reproduced. */
function adapterFailingOn(shouldFail: (prompt: string, call: number) => boolean): AiEngineAdapter {
  let call = 0;
  return {
    id: "fake",
    displayName: "fake",
    async detect(): Promise<AdapterDetection> {
      return { installed: true, confidence: "high", canIncurCost: false };
    },
    async invoke(prompt: string, _ctx: InvokeContext): Promise<AnalysisResult> {
      call++;
      if (shouldFail(prompt, call)) throw new Error("motor de IA falhou");
      return { summary: `analise ${call}`, sections: [], links: [] };
    },
  };
}

/** A project with two modules, each holding a source file. */
async function makeProject(): Promise<ProjectRecord> {
  const dir = await tmpDir("progress-project");
  await fs.writeFile(path.join(dir, "README.md"), "# projeto\n", "utf8");
  for (const mod of ["alpha", "beta"]) {
    await fs.mkdir(path.join(dir, mod), { recursive: true });
    await fs.writeFile(path.join(dir, mod, "index.ts"), `export const ${mod} = 1;\n`, "utf8");
  }
  return {
    id: `prog-${path.basename(dir)}`,
    path: dir,
    name: "proj",
    enabledAt: new Date().toISOString(),
    vaultSubpath: "proj",
    lastFullScan: null,
    consented: true,
  };
}

async function makeVault() {
  const vault = new ObsidianVaultBackend(await tmpDir("progress-vault"));
  await vault.init();
  return vault;
}

describe("progresso de modulos sobrevive a falha do hub", () => {
  test("modulos ja analisados ficam registrados quando o hub falha", async () => {
    // O caso que motivou: doze modulos foram analisados e cobrados, o hub
    // falhou, o indice nunca foi salvo, e a proxima passada refez tudo.
    const record = await makeProject();
    const vault = await makeVault();
    // O prompt do hub e o unico que menciona pontos de entrada.
    const adapter = adapterFailingOn((prompt) => prompt.includes("pontos de entrada"));

    await expect(
      analyzeProject({ project: record, adapter, vault, reconcileStrategy: "propose" }),
    ).rejects.toThrow();

    const index = await loadProjectIndex(record.id);
    expect(Object.keys(index.modules).sort()).toEqual(["alpha", "beta"]);
  });

  test("o hash da fonte NAO avanca quando o hub falha", async () => {
    // Se avancasse, a passada seguinte julgaria o projeto atualizado e o hub
    // nunca mais seria gerado.
    const record = await makeProject();
    const vault = await makeVault();
    const adapter = adapterFailingOn((prompt) => prompt.includes("pontos de entrada"));

    await expect(
      analyzeProject({ project: record, adapter, vault, reconcileStrategy: "propose" }),
    ).rejects.toThrow();

    expect((await loadProjectIndex(record.id)).sourceHash).toBeNull();
  });

  test("a segunda passada nao recobra os modulos ja feitos", async () => {
    const record = await makeProject();
    const vault = await makeVault();

    const falhando = adapterFailingOn((prompt) => prompt.includes("pontos de entrada"));
    await expect(
      analyzeProject({ project: record, adapter: falhando, vault, reconcileStrategy: "propose" }),
    ).rejects.toThrow();

    let modulosChamados = 0;
    const funcionando: AiEngineAdapter = {
      ...falhando,
      async invoke(prompt: string): Promise<AnalysisResult> {
        if (!prompt.includes("pontos de entrada")) modulosChamados++;
        return { summary: "ok", sections: [], links: [] };
      },
    };

    const out = await analyzeProject({
      project: record,
      adapter: funcionando,
      vault,
      reconcileStrategy: "propose",
    });

    expect(modulosChamados).toBe(0);
    expect(out.kind).toBe("written");
  });
});

describe("falha de modulo e reportada, nao mascarada", () => {
  test("modulo que falha aparece em modulesFailed e nao conta como analisado", async () => {
    // Antes, `modulesAnalyzed` contava tentativas: uma passada em que todos os
    // modulos falharam se lia exatamente como uma em que todos funcionaram.
    const record = await makeProject();
    const vault = await makeVault();
    const adapter = adapterFailingOn((prompt) => prompt.includes("Modulo: alpha"));

    const out = await analyzeProject({
      project: record,
      adapter,
      vault,
      reconcileStrategy: "propose",
    });

    if (out.kind !== "written") throw new Error("esperava uma analise escrita");
    expect(out.modulesFailed).toEqual(["alpha"]);
    expect(out.modulesAnalyzed).toBe(1);
    expect(out.modulesTotal).toBe(2);
  });

  test("o modulo que falhou continua pendente para a proxima passada", async () => {
    const record = await makeProject();
    const vault = await makeVault();
    const adapter = adapterFailingOn((prompt) => prompt.includes("Modulo: alpha"));

    await analyzeProject({ project: record, adapter, vault, reconcileStrategy: "propose" });

    const index = await loadProjectIndex(record.id);
    expect(Object.keys(index.modules)).toEqual(["beta"]);
    expect(await vault.readNote(moduleNoteRelPath(record, "alpha"))).toBeNull();
  });
});

describe("indice anterior a spec 003 nao e falso-desatualizado", () => {
  test("indice sem rulesHash e projeto sem regras: nao reanalisa", async () => {
    // Indices escritos antes das regras existirem nao tem o campo. Comparar
    // `undefined` com o hash de "nenhuma regra" marcava todo projeto pre-003
    // como desatualizado e recobrava o hub em TODO scan, sem nada ter mudado.
    const record = await makeProject();
    const vault = await makeVault();
    const adapter = adapterFailingOn(() => false);

    await analyzeProject({ project: record, adapter, vault, reconcileStrategy: "propose" });

    // Simula o indice antigo: mesmo conteudo, sem o campo.
    const { loadProjectIndex: load, saveProjectIndex: save } = await import(
      "../src/core/projectIndex.js"
    );
    const atual = await load(record.id);
    const { rulesHash, ...semRulesHash } = atual;
    await save(record.id, semRulesHash as typeof atual);

    let chamadas = 0;
    const contando = {
      ...adapter,
      async invoke() {
        chamadas++;
        return { summary: "ok", sections: [], links: [] };
      },
    };

    const out = await analyzeProject({
      project: record,
      adapter: contando,
      vault,
      reconcileStrategy: "propose",
    });

    expect(out.kind).toBe("skipped");
    expect(chamadas).toBe(0);
  });

  test("regra adicionada depois ainda dispara reanalise", async () => {
    // O relaxamento acima nao pode cegar o caso real de mudanca de regra.
    const record = await makeProject();
    const vault = await makeVault();
    const adapter = adapterFailingOn(() => false);
    await analyzeProject({ project: record, adapter, vault, reconcileStrategy: "propose" });

    const comRegra = { ...record, rules: ["Toda rota precisa de teste."] };
    const out = await analyzeProject({
      project: comRegra,
      adapter,
      vault,
      reconcileStrategy: "propose",
    });

    expect(out.kind).toBe("written");
  });
});
