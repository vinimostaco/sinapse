import { describe, expect, test } from "bun:test";
import fs from "node:fs/promises";
import path from "node:path";
import { analyzeProject } from "../src/core/analyzeProject.js";
import { ObsidianVaultBackend } from "../src/vault/obsidian.js";
import type { AdapterDetection, AiEngineAdapter, AnalysisResult, InvokeContext } from "../src/adapters/types.js";
import type { ProjectRecord } from "../src/core/types.js";
import { tmpDir } from "./helpers.js";

function fakeAdapter(capturedPrompts: string[]): AiEngineAdapter {
  return {
    id: "fake",
    displayName: "fake",
    async detect(): Promise<AdapterDetection> {
      return { installed: true, confidence: "high", canIncurCost: false };
    },
    async invoke(prompt: string, _ctx: InvokeContext): Promise<AnalysisResult> {
      capturedPrompts.push(prompt);
      return { summary: "resumo do projeto", sections: [], links: [] };
    },
  };
}

async function makeProject(): Promise<{ dir: string; record: ProjectRecord }> {
  const dir = await tmpDir("rules-project");
  await fs.writeFile(path.join(dir, "README.md"), "# projeto de teste\n", "utf8");
  const record: ProjectRecord = {
    id: "proj",
    path: dir,
    name: "proj",
    enabledAt: new Date().toISOString(),
    vaultSubpath: "proj",
    lastFullScan: null,
    consented: true,
  };
  return { dir, record };
}

describe("analyzeProject + regras do projeto", () => {
  test("regra adicionada dispara regeneracao do hub mesmo sem mudanca de codigo", async () => {
    const { record } = await makeProject();
    const vaultDir = await tmpDir("rules-vault");
    const vault = new ObsidianVaultBackend(vaultDir);
    await vault.init();
    const prompts: string[] = [];
    const adapter = fakeAdapter(prompts);

    const first = await analyzeProject({ project: record, adapter, vault, reconcileStrategy: "propose" });
    expect(first.kind).toBe("written");

    // Nada mudou: nem codigo, nem regras -> deve pular sem chamar a IA de novo.
    const second = await analyzeProject({ project: record, adapter, vault, reconcileStrategy: "propose" });
    expect(second.kind).toBe("skipped");
    expect(prompts.length).toBe(1);

    // So a regra mudou (codigo intacto) -> hub deve regenerar mesmo assim.
    const withRules: ProjectRecord = { ...record, rules: ["nunca usar console.log em producao"] };
    const third = await analyzeProject({ project: withRules, adapter, vault, reconcileStrategy: "propose" });
    expect(third.kind).toBe("written");
    expect(prompts.length).toBe(2);
    expect(prompts[1]).toContain("nunca usar console.log em producao");

    const note = await vault.readNoteRaw("Sinapse/proj/_index.md");
    expect(note).toContain("### Regras do projeto");
    expect(note).toContain("- nunca usar console.log em producao");

    // Regras inalteradas de novo -> volta a pular.
    const fourth = await analyzeProject({ project: withRules, adapter, vault, reconcileStrategy: "propose" });
    expect(fourth.kind).toBe("skipped");
    expect(prompts.length).toBe(2);
  });

  test("projeto sem regras nao ganha a secao nem o bloco no prompt", async () => {
    const { record } = await makeProject();
    const vaultDir = await tmpDir("rules-vault-empty");
    const vault = new ObsidianVaultBackend(vaultDir);
    await vault.init();
    const prompts: string[] = [];
    const adapter = fakeAdapter(prompts);

    await analyzeProject({ project: record, adapter, vault, reconcileStrategy: "propose" });

    expect(prompts[0]).not.toContain("Regras que este projeto declara");
    const note = await vault.readNoteRaw("Sinapse/proj/_index.md");
    expect(note).not.toContain("### Regras do projeto");
  });
});
