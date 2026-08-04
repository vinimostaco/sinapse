import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { moduleNoteRelPath, projectNoteRelPath } from "../src/core/analyzeProject.js";
import { ensureSinapseHome, saveConfig, saveProjects } from "../src/core/config.js";
import { saveRelations } from "../src/core/relations/store.js";
import type { ProjectRelation } from "../src/core/relations/types.js";
import { projectIndexPath, projectStateDir } from "../src/core/paths.js";
import type { ProjectRecord, SinapseConfig } from "../src/core/types.js";
import { ObsidianVaultBackend } from "../src/vault/obsidian.js";
import { resetVaultCache } from "../src/mcp/vault.js";
import { connectMcp, type McpHarness } from "./helpers.mcp.js";
import { tmpDir } from "./helpers.js";
import fs from "node:fs/promises";

const PROJ: ProjectRecord = {
  id: "proj1",
  path: "/home/u/proj",
  name: "proj",
  enabledAt: "2026-07-30T12:00:00.000Z",
  vaultSubpath: "proj",
  lastFullScan: "2026-08-01T10:00:00.000Z",
  consented: true,
  rules: ["Nunca chamar a API de pagamentos direto do handler."],
};

const NEGADO: ProjectRecord = {
  ...PROJ,
  id: "proj2",
  name: "secreto",
  path: "/home/u/secreto",
  // Precisa ser distinto: herdar o do PROJ faria as duas notas colidirem no
  // mesmo caminho do vault, e uma sobrescreveria a outra.
  vaultSubpath: "secreto",
  rules: ["Isso nao deveria vazar."],
  mcpShared: false,
};

const RELATION: ProjectRelation = {
  id: "r1",
  kind: "package-dependency",
  status: "confirmed",
  fromProjectId: "proj1",
  toProjectId: "proj2",
  identifier: "@acme/core",
  evidence: [{ projectId: "proj1", file: "package.json", line: 12, excerpt: '"@acme/core": "^1.0.0"' }],
  firstDetectedAt: "2026-08-01T10:00:00.000Z",
  updatedAt: "2026-08-01T10:00:00.000Z",
  source: "heuristic",
};

const PENDENTE: ProjectRelation = {
  ...RELATION,
  id: "r2",
  status: "proposed",
  identifier: "@acme/hipotese",
};

async function seed(opts: { consent: boolean; vaultPath: string }): Promise<void> {
  await ensureSinapseHome();
  const config: SinapseConfig = {
    schemaVersion: 1,
    scanMode: "selected",
    scanRoots: [],
    vault: { path: opts.vaultPath, created: true, backend: "obsidian" },
    aiEngine: { adapterId: "claude-code" },
    reconcileStrategy: "propose",
    concurrency: 1,
    ...(opts.consent ? { mcp: { consentedAt: "2026-08-04T10:00:00.000Z" } } : {}),
  };
  await saveConfig(config);
  await saveProjects([PROJ, NEGADO]);
  await saveRelations([RELATION, PENDENTE]);
}

/** Writes the hub and one module note the way a real scan would. */
async function seedVault(vaultPath: string, status: "current" | "conflict" = "current") {
  const vault = new ObsidianVaultBackend(vaultPath);
  await vault.init();
  const base = {
    tags: ["sinapse"],
    sourcePaths: ["src/a.ts"],
    sourceHash: "sha256:fonte",
    generatedBy: "claude-code",
    generatedAt: "2026-08-01T10:00:00.000Z",
  };
  await vault.writeNote(
    { ...base, relPath: projectNoteRelPath(PROJ), title: "proj", generatedBody: "Servico HTTP em Go." },
    { reconcileStrategy: "propose" },
  );
  await vault.writeNote(
    { ...base, relPath: moduleNoteRelPath(PROJ, "src-db"), title: "proj · src/db", generatedBody: "Camada de acesso." },
    { reconcileStrategy: "propose" },
  );

  if (status === "conflict") {
    // Edita a mao e reescreve com codigo novo: e assim que a nota entra em conflito.
    const file = `${vaultPath}/${projectNoteRelPath(PROJ)}`;
    const raw = await fs.readFile(file, "utf8");
    await fs.writeFile(file, raw.replace("Servico HTTP em Go.", "Corrigi isso na mao."), "utf8");
    await vault.writeNote(
      { ...base, relPath: projectNoteRelPath(PROJ), title: "proj", sourceHash: "sha256:outra", generatedBody: "O codigo mudou." },
      { reconcileStrategy: "propose" },
    );
  }

  // O indice e a fonte da lista de modulos — sem varrer o disco do projeto.
  await fs.mkdir(projectStateDir(PROJ.id), { recursive: true });
  await fs.writeFile(
    projectIndexPath(PROJ.id),
    JSON.stringify({ schemaVersion: 2, sourceHash: "sha256:fonte", lastAnalyzedAt: base.generatedAt, modules: { "src-db": "h" } }),
    "utf8",
  );
}

describe("servidor MCP", () => {
  let mcp: McpHarness;
  let vaultPath: string;

  beforeEach(async () => {
    resetVaultCache();
    vaultPath = await tmpDir("mcp-vault");
    mcp = await connectMcp();
  });

  afterEach(async () => {
    await mcp.close();
    resetVaultCache();
  });

  test("expoe exatamente as ferramentas previstas", async () => {
    await seed({ consent: true, vaultPath });
    const { tools } = await mcp.client.listTools();

    expect(tools.map((t) => t.name).sort()).toEqual([
      "get_module_note",
      "get_project_overview",
      "get_project_relations",
      "get_project_rules",
      "list_projects",
      "search_notes",
    ]);
  });

  test("busca atravessa projetos e diz de onde veio o trecho", async () => {
    await seed({ consent: true, vaultPath });
    await seedVault(vaultPath);
    const out = await mcp.call("search_notes", { query: "camada de acesso" });

    expect(out.hits).toHaveLength(1);
    expect(out.hits[0].origem).toBe("gerado");
    expect(out.hits[0].excerpt).toContain("Camada de acesso");
    expect(out.buscaIncompleta).toBe(false);
  });

  test("busca ignora acento e caixa", async () => {
    // As notas sao escritas em portugues por um modelo; casar literalmente
    // faria a busca parecer quebrada justo nas palavras que carregam sentido.
    await seed({ consent: true, vaultPath });
    await seedVault(vaultPath);

    expect((await mcp.call("search_notes", { query: "SERVIÇO" })).hits.length).toBeGreaterThan(0);
  });

  test("busca nao devolve nota de projeto nao exposto", async () => {
    await seed({ consent: true, vaultPath });
    await seedVault(vaultPath);
    // Uma nota do projeto negado, com o mesmo termo da nota exposta.
    const vault = new ObsidianVaultBackend(vaultPath);
    await vault.writeNote(
      {
        relPath: projectNoteRelPath(NEGADO),
        title: "secreto",
        tags: [],
        sourcePaths: [],
        sourceHash: "s",
        generatedBy: "t",
        generatedAt: "2026-08-01T10:00:00.000Z",
        generatedBody: "Servico HTTP secreto que ninguem deveria ver.",
      },
      { reconcileStrategy: "propose" },
    );

    const out = await mcp.call("search_notes", { query: "Servico HTTP" });

    expect(JSON.stringify(out)).not.toContain("secreto");
    expect(out.hits.every((h: any) => h.relPath.startsWith("Sinapse/proj/"))).toBe(true);
  });

  test("sem consentimento nao serve nada e diz o que fazer", async () => {
    // O portao global e o que impede vazamento na primeira execucao, ja que as
    // flags por projeto sao opt-out.
    await seed({ consent: false, vaultPath });
    const erro = await mcp.callExpectingError("list_projects");

    expect(erro).toContain("sinapse mcp setup");
    // Nem caminho na maquina, nem regra declarada — nada do conteudo protegido.
    expect(erro).not.toContain("/home/u/");
    expect(erro).not.toContain("pagamentos");
  });

  test("lista so os projetos expostos", async () => {
    await seed({ consent: true, vaultPath });
    const projetos = await mcp.call("list_projects");

    expect(projetos.map((p: any) => p.name)).toEqual(["proj"]);
    expect(projetos[0].ruleCount).toBe(1);
    expect(projetos[0].relationCount).toBe(1);
  });

  test("projeto negado e invisivel, inclusive por nome direto", async () => {
    await seed({ consent: true, vaultPath });
    const erro = await mcp.callExpectingError("get_project_rules", { project: "secreto" });

    expect(erro).toContain("nao encontrado ou nao exposto");
    expect(erro).not.toContain("Isso nao deveria vazar");
  });

  test("devolve as regras declaradas", async () => {
    await seed({ consent: true, vaultPath });
    const out = await mcp.call("get_project_rules", { project: "proj" });

    expect(out.rules).toEqual(["Nunca chamar a API de pagamentos direto do handler."]);
  });

  test("resolve por id e por caminho, nao so por nome", async () => {
    await seed({ consent: true, vaultPath });

    expect((await mcp.call("get_project_rules", { project: "proj1" })).project).toBe("proj");
    expect((await mcp.call("get_project_rules", { project: "/home/u/proj" })).project).toBe("proj");
  });

  test("relacoes vem so confirmadas, com direcao e evidencia", async () => {
    await seed({ consent: true, vaultPath });
    const out = await mcp.call("get_project_relations", { project: "proj" });

    expect(out.relations).toHaveLength(1);
    expect(out.relations[0].identifier).toBe("@acme/core");
    expect(out.relations[0].direction).toBe("depende-de");
    expect(out.relations[0].evidence[0]).toMatchObject({ file: "package.json", line: 12 });
    // A candidata pendente e hipotese nao revisada; servi-la esvaziaria a
    // confirmacao humana que o produto exige.
    expect(JSON.stringify(out)).not.toContain("hipotese");
  });

  test("relacoes nao carregam wikilink do vault", async () => {
    // Sao referencias mortas fora do Obsidian — mandariam o agente procurar
    // arquivos que nao existem no repositorio.
    await seed({ consent: true, vaultPath });
    const out = await mcp.call("get_project_relations", { project: "proj" });

    expect(JSON.stringify(out)).not.toContain("[[");
  });

  test("visao geral traz arquitetura, estado e a lista de modulos", async () => {
    await seed({ consent: true, vaultPath });
    await seedVault(vaultPath);
    const out = await mcp.call("get_project_overview", { project: "proj" });

    expect(out.arquitetura).toContain("Servico HTTP em Go");
    expect(out.status).toBe("current");
    expect(out.generatedAt).toBe("2026-08-01T10:00:00.000Z");
    expect(out.modulos).toEqual(["src-db"]);
    expect(out.aviso).toBeUndefined();
  });

  test("nota em conflito e servida com aviso, nao escondida", async () => {
    await seed({ consent: true, vaultPath });
    await seedVault(vaultPath, "conflict");
    const out = await mcp.call("get_project_overview", { project: "proj" });

    expect(out.status).toBe("conflict");
    expect(out.aviso).toContain("conflito");
  });

  test("projeto sem analise diz para escanear, em vez de devolver vazio", async () => {
    await seed({ consent: true, vaultPath });
    const erro = await mcp.callExpectingError("get_project_overview", { project: "proj" });

    expect(erro).toContain("sinapse scan");
  });

  test("nota de modulo, e slug errado lista os validos", async () => {
    await seed({ consent: true, vaultPath });
    await seedVault(vaultPath);

    expect((await mcp.call("get_module_note", { project: "proj", module: "src-db" })).descricao).toContain(
      "Camada de acesso",
    );
    expect(await mcp.callExpectingError("get_module_note", { project: "proj", module: "nada" })).toContain(
      "src-db",
    );
  });

  test("revogacao vale na requisicao seguinte, sem reiniciar o servidor", async () => {
    // O cliente mantem o processo vivo pela sessao inteira; cachear o estado na
    // subida faria `projects mcp deny` nao revogar nada ate reiniciar.
    await seed({ consent: true, vaultPath });
    expect(await mcp.call("list_projects")).toHaveLength(1);

    await saveProjects([{ ...PROJ, mcpShared: false }, NEGADO]);

    expect(await mcp.call("list_projects")).toHaveLength(0);
  });
});
