import { describe, expect, test } from "bun:test";
import { buildRelationsBody } from "../src/core/relations/note.js";
import type { ProjectRelation } from "../src/core/relations/types.js";
import type { ProjectRecord } from "../src/core/types.js";

function record(id: string, name: string): ProjectRecord {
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

function relation(overrides: Partial<ProjectRelation>): ProjectRelation {
  return {
    id: "r1",
    kind: "package-dependency",
    status: "confirmed",
    fromProjectId: "api",
    toProjectId: "lib",
    identifier: "minha-lib",
    evidence: [],
    firstDetectedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    source: "heuristic",
    ...overrides,
  };
}

const projects = [record("api", "api"), record("lib", "lib-auth"), record("sync", "sync-produtos")];

describe("buildRelationsBody", () => {
  test("relacao confirmada de pacote vira wikilink na secao correta", () => {
    const body = buildRelationsBody(projects, [relation({})]);

    expect(body).toContain("### Dependencias de pacote");
    expect(body).toContain("[[Sinapse/api/_index|api]]");
    expect(body).toContain("[[Sinapse/lib/_index|lib-auth]]");
    expect(body).not.toContain("### Recursos compartilhados");
  });

  test("relacao confirmada de identificador compartilhado vira wikilink com direcao leitor->escritor", () => {
    const body = buildRelationsBody(
      projects,
      [
        relation({
          id: "r2",
          kind: "shared-identifier",
          fromProjectId: "api",
          toProjectId: "sync",
          identifier: "produtos",
        }),
      ],
    );

    expect(body).toContain("### Recursos compartilhados");
    expect(body).toContain("escrita em sync-produtos");
    expect(body).toContain("leitura em api");
  });

  test("relacao rejeitada aparece so em texto, nunca como wikilink", () => {
    const body = buildRelationsBody(
      projects,
      [relation({ status: "rejected", rejectionReason: "coincidencia de nome" })],
    );

    expect(body).toContain("### Descartadas");
    expect(body).toContain("coincidencia de nome");
    expect(body).not.toContain("[[Sinapse/api/_index|api]] depende de");
  });

  test("relacao proposta vira contagem de pendentes, nunca um link", () => {
    const body = buildRelationsBody(projects, [relation({ status: "proposed" })]);

    expect(body).toContain("### Pendentes de revisao");
    expect(body).toContain("1 candidata(s)");
    expect(body).not.toContain("### Dependencias de pacote");
  });

  test("projeto removido nao gera link morto", () => {
    const body = buildRelationsBody(
      projects,
      [relation({ toProjectId: "projeto-removido" })],
    );

    expect(body).not.toContain("projeto-removido");
    expect(body).not.toContain("### Dependencias de pacote");
  });

  test("corpo e recalculado do zero a cada chamada — remover uma relacao some com sua secao", () => {
    const withBoth = buildRelationsBody(projects, [
      relation({}),
      relation({ id: "r2", kind: "manual", identifier: "combinado manualmente" }),
    ]);
    expect(withBoth).toContain("### Dependencias de pacote");
    expect(withBoth).toContain("### Relacoes manuais");

    const withOnlyManual = buildRelationsBody(projects, [
      relation({ id: "r2", kind: "manual", identifier: "combinado manualmente" }),
    ]);
    expect(withOnlyManual).not.toContain("### Dependencias de pacote");
    expect(withOnlyManual).toContain("### Relacoes manuais");
  });
});
