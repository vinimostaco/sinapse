import { describe, expect, test } from "bun:test";
import {
  CONSENT_DISCLOSURE,
  exclusionReason,
  exposedProjects,
  isExposed,
  mcpConsentGiven,
} from "../src/mcp/consent.js";
import type { ProjectRecord, SinapseConfig } from "../src/core/types.js";

function config(overrides: Partial<SinapseConfig> = {}): SinapseConfig {
  return {
    schemaVersion: 1,
    scanMode: "selected",
    scanRoots: [],
    vault: { path: "/tmp/vault", created: true, backend: "obsidian" },
    aiEngine: { adapterId: "claude-code" },
    reconcileStrategy: "propose",
    concurrency: 1,
    ...overrides,
  };
}

const consented = config({ mcp: { consentedAt: "2026-08-04T10:00:00.000Z" } });

function project(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id: "p1",
    path: "/home/u/proj",
    name: "proj",
    enabledAt: "2026-07-30T12:00:00.000Z",
    vaultSubpath: "proj",
    lastFullScan: null,
    consented: true,
    ...overrides,
  };
}

describe("consentimento de MCP", () => {
  test("sem o sim global nada e exposto, mesmo com tudo o resto liberado", () => {
    // Fail-closed de verdade: as flags por projeto sao opt-out, entao o default
    // delas e "sim". Se o portao global nao existisse, o servidor vazaria tudo
    // na primeira execucao — que e justamente o que elas nao protegem.
    const p = project({ consented: true, mcpShared: true });

    expect(mcpConsentGiven(config())).toBe(false);
    expect(exclusionReason(config(), p)).toBe("sem-consentimento-global");
    expect(isExposed(config(), p)).toBe(false);
  });

  test("consentimento vazio nao conta como consentimento", () => {
    const vazio = config({ mcp: { consentedAt: "" } });
    expect(mcpConsentGiven(vazio)).toBe(false);
  });

  test("com o sim global, projeto consentido e exposto", () => {
    expect(isExposed(consented, project())).toBe(true);
    expect(exclusionReason(consented, project())).toBeNull();
  });

  test("projeto sem consentimento de codigo nao e servido", () => {
    // Os dois eixos sao diferentes, mas o de codigo e pre-requisito: um projeto
    // que o usuario nunca liberou para analise tambem nao deve ser servido.
    expect(exclusionReason(consented, project({ consented: false }))).toBe(
      "sem-consentimento-de-codigo",
    );
    expect(exclusionReason(consented, project({ consented: undefined }))).toBe(
      "sem-consentimento-de-codigo",
    );
  });

  test("mcpShared e opt-out: ausente conta como permitido", () => {
    // O sim global ja cobriu o conjunto; o campo so registra quem foi retirado.
    expect(isExposed(consented, project({ mcpShared: undefined }))).toBe(true);
    expect(isExposed(consented, project({ mcpShared: true }))).toBe(true);
  });

  test("deny tira o projeto sem mexer no consentimento de codigo", () => {
    const negado = project({ consented: true, mcpShared: false });
    expect(exclusionReason(consented, negado)).toBe("removido");
    expect(negado.consented).toBe(true);
  });

  test("exposedProjects devolve so o que passa nos tres portoes", () => {
    const projects = [
      project({ id: "a", name: "a" }),
      project({ id: "b", name: "b", consented: false }),
      project({ id: "c", name: "c", mcpShared: false }),
      project({ id: "d", name: "d", mcpShared: true }),
    ];

    expect(exposedProjects(consented, projects).map((p) => p.name)).toEqual(["a", "d"]);
    expect(exposedProjects(config(), projects)).toEqual([]);
  });
});

describe("texto do consentimento", () => {
  test("nomeia o caminho absoluto, que e o dado mais sensivel que sai", () => {
    expect(CONSENT_DISCLOSURE).toContain("caminho absoluto");
  });

  test("diz que o codigo-fonte nao e servido e que o servidor so le", () => {
    expect(CONSENT_DISCLOSURE).toContain("Nao entrega o codigo-fonte");
    expect(CONSENT_DISCLOSURE).toContain("so le");
  });

  test("avisa que stdio nao identifica o cliente", () => {
    // Sem isso o usuario acharia que autorizou um cliente especifico; o
    // transporte nao carrega identidade nenhuma.
    expect(CONSENT_DISCLOSURE).toContain("nao identifica");
  });
});
