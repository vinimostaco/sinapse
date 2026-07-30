import { describe, expect, test } from "bun:test";
import fs from "node:fs/promises";
import path from "node:path";
import { addToCustomStoplist, loadCustomStoplist } from "../src/core/relations/customStoplist.js";
import { detectSharedIdentifierCandidates } from "../src/core/relations/heuristics.js";
import type { ProjectRecord } from "../src/core/types.js";
import { tmpDir } from "./helpers.js";

async function project(files: Record<string, string>): Promise<string> {
  const dir = await tmpDir("relations-stoplist");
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

describe("customStoplist", () => {
  test("addToCustomStoplist persiste e nao duplica em chamadas repetidas", async () => {
    await addToCustomStoplist("Config");
    await addToCustomStoplist("config");
    await addToCustomStoplist("outra-tabela");

    const list = await loadCustomStoplist();
    expect(list.filter((i) => i === "config")).toHaveLength(1);
    expect(list).toContain("outra-tabela");
  });

  test("identificador suprimido via lista customizada para de gerar candidatas novas", async () => {
    const identifier = `suprimido_${Date.now()}`;
    const writer = await project({ "migrations/001.sql": `CREATE TABLE ${identifier} (id INT);` });
    const reader = await project({ "src/db.ts": `db.from('${identifier}')` });
    const projects = [record("w", writer, "writer"), record("r", reader, "reader")];

    const before = await detectSharedIdentifierCandidates(projects);
    expect(before.some((c) => c.identifier === identifier)).toBe(true);

    await addToCustomStoplist(identifier);

    const after = await detectSharedIdentifierCandidates(projects);
    expect(after.some((c) => c.identifier === identifier)).toBe(false);
  });
});
