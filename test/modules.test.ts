import { describe, expect, test } from "bun:test";
import fs from "node:fs/promises";
import path from "node:path";
import { discoverModules, moduleSlug, readModuleFiles } from "../src/core/modules.js";
import { tmpDir } from "./helpers.js";

async function project(files: Record<string, string>): Promise<string> {
  const dir = await tmpDir("modules");
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, content);
  }
  return dir;
}

describe("discoverModules", () => {
  test("agrupa por diretorio que contem fonte, nao por arquivo", async () => {
    const dir = await project({
      "src/api/routes.ts": "export const r = 1;",
      "src/api/handlers.ts": "export const h = 2;",
      "src/db/client.ts": "export const c = 3;",
      "README.md": "# doc",
    });

    const { modules } = await discoverModules(dir);
    const labels = modules.map((m) => m.label);

    expect(labels).toEqual(["src/api", "src/db"]);
    expect(modules.find((m) => m.label === "src/api")!.files).toHaveLength(2);
  });

  test("ignora o que o .gitignore exclui", async () => {
    const dir = await project({
      ".gitignore": "gerado/\n",
      "src/app.ts": "export const a = 1;",
      "gerado/bundle.ts": "export const b = 2;",
    });

    const { modules } = await discoverModules(dir);

    expect(modules.map((m) => m.label)).toEqual(["src"]);
  });

  test("ignora arquivos que nao sao fonte", async () => {
    const dir = await project({
      "assets/logo.png": "binario",
      "src/app.ts": "export const a = 1;",
    });

    const { modules } = await discoverModules(dir);

    expect(modules.map((m) => m.label)).toEqual(["src"]);
  });

  test("hash do modulo muda quando o conteudo muda", async () => {
    const dir = await project({ "src/app.ts": "export const a = 1;" });
    const before = (await discoverModules(dir)).modules[0].hash;

    await fs.writeFile(path.join(dir, "src/app.ts"), "export const a = 999;");
    const after = (await discoverModules(dir)).modules[0].hash;

    expect(after).not.toBe(before);
  });

  test("hash de um modulo nao muda quando outro modulo muda", async () => {
    // This is what makes per-module incremental analysis worth anything: editing
    // one directory must not trigger a paid re-analysis of every other one.
    const dir = await project({
      "src/api/a.ts": "export const a = 1;",
      "src/db/b.ts": "export const b = 1;",
    });
    const first = await discoverModules(dir);
    const dbBefore = first.modules.find((m) => m.label === "src/db")!.hash;

    await fs.writeFile(path.join(dir, "src/api/a.ts"), "export const a = 2;");
    const second = await discoverModules(dir);

    expect(second.modules.find((m) => m.label === "src/db")!.hash).toBe(dbBefore);
    expect(second.modules.find((m) => m.label === "src/api")!.hash).not.toBe(
      first.modules.find((m) => m.label === "src/api")!.hash,
    );
  });

  test("limite de modulos reporta o que ficou de fora em vez de truncar em silencio", async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 6; i++) files[`m${i}/a.ts`] = `export const x = ${i};`;
    const dir = await project(files);

    const { modules, dropped } = await discoverModules(dir, 4);

    expect(modules).toHaveLength(4);
    expect(dropped).toHaveLength(2);
  });

  test("ordem das notas e estavel entre execucoes", async () => {
    const dir = await project({
      "src/zeta/z.ts": "export const z = 1;",
      "src/alpha/a.ts": "export const a = 1;",
    });

    const first = (await discoverModules(dir)).modules.map((m) => m.label);
    const second = (await discoverModules(dir)).modules.map((m) => m.label);

    expect(first).toEqual(second);
    expect(first).toEqual(["src/alpha", "src/zeta"]);
  });

  test("readModuleFiles respeita o orcamento de bytes", async () => {
    const dir = await project({
      "src/grande.ts": "x".repeat(5000),
      "src/pequeno.ts": "y".repeat(10),
    });
    const { modules } = await discoverModules(dir);

    const files = await readModuleFiles(dir, modules[0], 1000);

    expect(files.map((f) => f.path)).toEqual(["src/pequeno.ts"]);
  });
});

describe("moduleSlug", () => {
  test("gera nome de arquivo seguro e estavel", () => {
    expect(moduleSlug("src/api/v1")).toBe("src-api-v1");
    expect(moduleSlug("")).toBe("raiz");
    expect(moduleSlug("src/@scope/pkg")).toBe("src-scope-pkg");
  });
});
