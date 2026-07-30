import { describe, expect, test } from "bun:test";
import { interpretRejection } from "../src/core/relations/interpretRejection.js";
import type { ProjectRelation } from "../src/core/relations/types.js";
import type { AiEngineAdapter, AnalysisResult } from "../src/adapters/types.js";
import type { ProjectRecord } from "../src/core/types.js";

function fakeAdapter(respond: (prompt: string) => AnalysisResult | Promise<AnalysisResult>): AiEngineAdapter {
  return {
    id: "fake",
    displayName: "Fake",
    async detect() {
      return { installed: true, confidence: "high", canIncurCost: false };
    },
    async invoke(promptSpec) {
      return respond(promptSpec);
    },
  };
}

function project(id: string, name: string): ProjectRecord {
  return {
    id,
    path: `/tmp/${id}`,
    name,
    enabledAt: new Date().toISOString(),
    vaultSubpath: id,
    lastFullScan: new Date().toISOString(),
    consented: true,
  };
}

const relation: ProjectRelation = {
  id: "r1",
  kind: "shared-identifier",
  status: "rejected",
  fromProjectId: "api",
  toProjectId: "sync",
  identifier: "produtos",
  evidence: [{ projectId: "sync", file: "migrations/001.sql", line: 1, excerpt: "CREATE TABLE produtos", role: "write" }],
  firstDetectedAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  source: "heuristic",
  rejectionReason: "nao tem nada a ver",
};

const fromProject = project("api", "api");
const toProject = project("sync", "sync-produtos");

describe("interpretRejection", () => {
  test("classifica false-positive", async () => {
    const adapter = fakeAdapter(() => ({
      summary: "false-positive",
      sections: [{ heading: "descricao", body: "proposta simplesmente errada" }],
      links: [],
    }));

    const result = await interpretRejection(adapter, {
      relation,
      rejectionReason: "nao tem nada a ver",
      fromProject,
      toProject,
    });

    expect(result.classification).toBe("false-positive");
  });

  test("classifica generic-identifier e extrai o identificador sugerido", async () => {
    const adapter = fakeAdapter(() => ({
      summary: "generic-identifier",
      sections: [
        { heading: "descricao", body: "nome de tabela comum demais" },
        { heading: "identificador_sugerido", body: "logs" },
      ],
      links: [],
    }));

    const result = await interpretRejection(adapter, {
      relation,
      rejectionReason: "todo projeto tem uma tabela logs",
      fromProject,
      toProject,
    });

    expect(result.classification).toBe("generic-identifier");
    expect(result.identifier).toBe("logs");
  });

  test("classifica real-relation-different e extrai identificador e nota", async () => {
    const adapter = fakeAdapter(() => ({
      summary: "real-relation-different",
      sections: [
        { heading: "descricao", body: "na verdade api consome fila de eventos do sync" },
        { heading: "identificador_sugerido", body: "fila de eventos" },
      ],
      links: [],
    }));

    const result = await interpretRejection(adapter, {
      relation,
      rejectionReason: "nao e a tabela, e a fila de eventos que consumimos",
      fromProject,
      toProject,
    });

    expect(result.classification).toBe("real-relation-different");
    expect(result.identifier).toBe("fila de eventos");
    expect(result.note).toContain("fila de eventos");
  });

  test("resposta fora do contrato (rotulo desconhecido) cai em false-positive — fail closed", async () => {
    const adapter = fakeAdapter(() => ({
      summary: "eu acho que talvez",
      sections: [],
      links: [],
    }));

    const result = await interpretRejection(adapter, {
      relation,
      rejectionReason: "motivo qualquer",
      fromProject,
      toProject,
    });

    expect(result.classification).toBe("false-positive");
  });

  test("erro na chamada de IA cai em false-positive em vez de propagar", async () => {
    const adapter = fakeAdapter(() => {
      throw new Error("timeout");
    });

    const result = await interpretRejection(adapter, {
      relation,
      rejectionReason: "motivo qualquer",
      fromProject,
      toProject,
    });

    expect(result.classification).toBe("false-positive");
  });
});
