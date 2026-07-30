import { describe, expect, test } from "bun:test";
import fs from "node:fs/promises";
import path from "node:path";
import {
  detectPackageDependencyCandidates,
  detectSharedIdentifierCandidates,
} from "../src/core/relations/heuristics.js";
import type { ProjectRecord } from "../src/core/types.js";
import { tmpDir } from "./helpers.js";

async function project(files: Record<string, string>): Promise<string> {
  const dir = await tmpDir("relations-heuristics");
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, content);
  }
  return dir;
}

function record(id: string, dir: string, name: string): ProjectRecord {
  return {
    id,
    path: dir,
    name,
    enabledAt: new Date().toISOString(),
    vaultSubpath: id,
    lastFullScan: new Date().toISOString(),
    consented: true,
  };
}

describe("detectPackageDependencyCandidates", () => {
  test("propoe relacao quando o dependente declara o nome do pacote do provedor", async () => {
    const libDir = await project({ "package.json": JSON.stringify({ name: "minha-lib-auth" }) });
    const apiDir = await project({
      "package.json": JSON.stringify({ dependencies: { "minha-lib-auth": "^1.0.0" } }),
    });

    const candidates = await detectPackageDependencyCandidates([
      record("lib", libDir, "lib-auth"),
      record("api", apiDir, "api"),
    ]);

    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      kind: "package-dependency",
      fromProjectId: "api",
      toProjectId: "lib",
      identifier: "minha-lib-auth",
    });
  });

  test("nao propoe nada quando nenhum nome de dependencia bate", async () => {
    const a = await project({ "package.json": JSON.stringify({ name: "a" }) });
    const b = await project({ "package.json": JSON.stringify({ dependencies: { react: "^18.0.0" } }) });

    const candidates = await detectPackageDependencyCandidates([record("a", a, "a"), record("b", b, "b")]);

    expect(candidates).toHaveLength(0);
  });

  test("ignora projeto sem package.json", async () => {
    const a = await project({});
    const b = await project({ "package.json": JSON.stringify({ dependencies: { a: "^1.0.0" } }) });

    const candidates = await detectPackageDependencyCandidates([record("a", a, "a"), record("b", b, "b")]);

    expect(candidates).toHaveLength(0);
  });
});

describe("detectSharedIdentifierCandidates", () => {
  test("relaciona quem escreve com quem le o mesmo recurso, direcao leitor->escritor", async () => {
    const syncDir = await project({
      "migrations/001.sql": "CREATE TABLE produtos (id INT);",
    });
    const apiDir = await project({
      "src/db.ts": "const rows = await db.from('produtos').select('*');",
    });

    const candidates = await detectSharedIdentifierCandidates([
      record("sync", syncDir, "sync-produtos"),
      record("api", apiDir, "api"),
    ]);

    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      kind: "shared-identifier",
      fromProjectId: "api",
      toProjectId: "sync",
      identifier: "produtos",
    });
    expect(candidates[0].evidence.some((e) => e.role === "write")).toBe(true);
    expect(candidates[0].evidence.some((e) => e.role === "read")).toBe(true);
  });

  test("nao propoe nada quando so um lado (escrita ou leitura) existe", async () => {
    const syncDir = await project({ "migrations/001.sql": "CREATE TABLE produtos (id INT);" });
    const other = await project({ "src/app.ts": "export const x = 1;" });

    const candidates = await detectSharedIdentifierCandidates([
      record("sync", syncDir, "sync"),
      record("other", other, "other"),
    ]);

    expect(candidates).toHaveLength(0);
  });

  test("identificador da stoplist embutida nunca vira candidata", async () => {
    const writer = await project({ "migrations/001.sql": "CREATE TABLE `select` (id INT);" });
    const reader = await project({ "src/app.ts": "db.from('select')" });

    const candidates = await detectSharedIdentifierCandidates([
      record("w", writer, "writer"),
      record("r", reader, "reader"),
    ]);

    expect(candidates).toHaveLength(0);
  });

  test("nao propoe relacao de um projeto consigo mesmo", async () => {
    const dir = await project({
      "migrations/001.sql": "CREATE TABLE produtos (id INT);",
      "src/db.ts": "db.from('produtos')",
    });

    const candidates = await detectSharedIdentifierCandidates([record("solo", dir, "solo")]);

    expect(candidates).toHaveLength(0);
  });
});
