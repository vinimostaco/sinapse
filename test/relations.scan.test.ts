import { describe, expect, test } from "bun:test";
import fs from "node:fs/promises";
import path from "node:path";
import { scanRelations } from "../src/core/relations/scan.js";
import { loadRelations, saveRelations } from "../src/core/relations/store.js";
import type { ProjectRecord } from "../src/core/types.js";
import { tmpDir } from "./helpers.js";

async function project(files: Record<string, string>): Promise<string> {
  const dir = await tmpDir("relations-scan");
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, content);
  }
  return dir;
}

function record(id: string, dir: string, name: string, overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id,
    path: dir,
    name,
    enabledAt: new Date().toISOString(),
    vaultSubpath: id,
    lastFullScan: new Date().toISOString(),
    consented: true,
    ...overrides,
  };
}

async function fixtureProjects(): Promise<ProjectRecord[]> {
  const libDir = await project({ "package.json": JSON.stringify({ name: "minha-lib" }) });
  const apiDir = await project({
    "package.json": JSON.stringify({ dependencies: { "minha-lib": "^1.0.0" } }),
  });
  return [record("lib", libDir, "lib"), record("api", apiDir, "api")];
}

describe("scanRelations", () => {
  test("rodar duas vezes nao duplica candidatas nem reconta como novas", async () => {
    await saveRelations([]); // known-clean slate — relations.json is a shared global file
    const projects = await fixtureProjects();

    const first = await scanRelations(projects);
    expect(first.outcome.newProposed).toBe(1);
    expect(first.relations).toHaveLength(1);

    const second = await scanRelations(projects);
    expect(second.outcome.newProposed).toBe(0);
    expect(second.relations).toHaveLength(1);
    expect(second.relations[0].id).toBe(first.relations[0].id);
  });

  test("projeto sem consentimento ou nunca escaneado fica de fora e e reportado", async () => {
    await saveRelations([]);
    const [lib, api] = await fixtureProjects();
    const unconsented = record("unconsented", lib.path, "sem-consentimento", {
      consented: false,
      lastFullScan: null,
    });

    const { outcome } = await scanRelations([lib, api, unconsented]);

    expect(outcome.eligibleProjects).toBe(2);
    expect(outcome.skippedProjects).toContain("sem-consentimento");
  });

  test("upsert nunca reabre uma relacao confirmada", async () => {
    await saveRelations([]);
    const projects = await fixtureProjects();

    const first = await scanRelations(projects);
    const relationId = first.relations[0].id;

    const confirmed = first.relations.map((r) =>
      r.id === relationId ? { ...r, status: "confirmed" as const, updatedAt: "2026-01-01T00:00:00.000Z" } : r,
    );
    await saveRelations(confirmed);

    const second = await scanRelations(projects);
    const stored = await loadRelations();

    expect(second.outcome.newProposed).toBe(0);
    expect(stored.find((r) => r.id === relationId)?.status).toBe("confirmed");
    expect(stored.find((r) => r.id === relationId)?.updatedAt).toBe("2026-01-01T00:00:00.000Z");
  });

  test("upsert nunca reabre uma relacao rejeitada", async () => {
    await saveRelations([]);
    const projects = await fixtureProjects();

    const first = await scanRelations(projects);
    const relationId = first.relations[0].id;

    const rejected = first.relations.map((r) =>
      r.id === relationId
        ? { ...r, status: "rejected" as const, rejectionReason: "coincidencia", updatedAt: "2026-01-01T00:00:00.000Z" }
        : r,
    );
    await saveRelations(rejected);

    await scanRelations(projects);
    const stored = await loadRelations();

    expect(stored.find((r) => r.id === relationId)?.status).toBe("rejected");
    expect(stored.find((r) => r.id === relationId)?.rejectionReason).toBe("coincidencia");
  });
});
