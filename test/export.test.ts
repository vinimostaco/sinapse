import { describe, expect, test } from "bun:test";
import fs from "node:fs/promises";
import path from "node:path";
import { parseExportArgs } from "../src/cli/commands/export.js";
import { renderContextContent } from "../src/export/content.js";
import { writeContextFile } from "../src/export/contextFile.js";
import type { ProjectRecord } from "../src/core/types.js";
import type { StoredNote } from "../src/vault/types.js";
import { tmpDir } from "./helpers.js";

function project(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id: "p1",
    path: "/tmp/proj",
    name: "proj",
    enabledAt: "2026-07-30T12:00:00.000Z",
    vaultSubpath: "proj",
    lastFullScan: null,
    ...overrides,
  };
}

function note(overrides: Partial<StoredNote> = {}): StoredNote {
  return {
    relPath: "Sinapse/proj/_index.md",
    title: "proj",
    generated: "Um servico HTTP em Go.",
    userNotes: null,
    status: "current",
    generatedAt: "2026-07-30T12:00:00.000Z",
    generatedBy: "claude-code",
    ...overrides,
  };
}

async function file() {
  const dir = await tmpDir("export");
  const filePath = path.join(dir, "CLAUDE.md");
  return {
    filePath,
    read: () => fs.readFile(filePath, "utf8"),
    seed: (content: string) => fs.writeFile(filePath, content, "utf8"),
  };
}

describe("writeContextFile", () => {
  test("arquivo inexistente e criado so com a regiao", async () => {
    const f = await file();
    const out = await writeContextFile(f.filePath, "conteudo", {});

    expect(out.action).toBe("created");
    expect(await f.read()).toContain("<!-- sinapse:generated:start -->");
    expect(await f.read()).toContain("conteudo");
  });

  test("arquivo existente sem regiao recebe a secao no fim, preservando o resto", async () => {
    // Dentro do vault isso seria uma nota mutilada; aqui e o primeiro export
    // normal, e o que ja estava escrito e do usuario.
    const f = await file();
    await f.seed("# Meu projeto\n\nInstrucoes que eu escrevi.\n");

    const out = await writeContextFile(f.filePath, "conteudo do sinapse", {});
    const raw = await f.read();

    expect(out.action).toBe("appended");
    expect(raw).toStartWith("# Meu projeto\n\nInstrucoes que eu escrevi.\n");
    expect(raw).toContain("conteudo do sinapse");
  });

  test("regiao existente tem so o interior trocado", async () => {
    const f = await file();
    await f.seed("# Meu projeto\n\nTexto meu.\n");
    const first = await writeContextFile(f.filePath, "versao 1", {});
    await writeContextFile(f.filePath, "versao 2", { knownHash: first.hash });

    const raw = await f.read();
    expect(raw).toContain("versao 2");
    expect(raw).not.toContain("versao 1");
    expect(raw).toContain("Texto meu.");
  });

  test("conteudo identico nao reescreve o arquivo", async () => {
    const f = await file();
    const first = await writeContextFile(f.filePath, "estavel", {});
    const before = await f.read();

    const second = await writeContextFile(f.filePath, "estavel", { knownHash: first.hash });

    expect(second.action).toBe("unchanged");
    expect(await f.read()).toBe(before);
  });

  test("marcadores apagados depois de um export viram recusa, nao reescrita", async () => {
    // O usuario tirou a secao de proposito. Recriar seria sobrescrever uma
    // decisao dele, e aqui nao existe `sinapse review` para propor.
    const f = await file();
    const first = await writeContextFile(f.filePath, "v1", {});
    await f.seed("# So o meu texto agora.\n");

    const out = await writeContextFile(f.filePath, "v2", { knownHash: first.hash });

    expect(out.action).toBe("refused");
    expect(out.reason).toContain("marcadores");
    expect(await f.read()).toBe("# So o meu texto agora.\n");
  });

  test("edicao dentro da regiao vira recusa", async () => {
    const f = await file();
    const first = await writeContextFile(f.filePath, "v1", {});
    const raw = await f.read();
    await f.seed(raw.replace("v1", "v1 com a minha correcao"));

    const out = await writeContextFile(f.filePath, "v2", { knownHash: first.hash });

    expect(out.action).toBe("refused");
    expect(await f.read()).toContain("v1 com a minha correcao");
  });

  test("--force sobrescreve a edicao manual", async () => {
    const f = await file();
    const first = await writeContextFile(f.filePath, "v1", {});
    const raw = await f.read();
    await f.seed(raw.replace("v1", "minha correcao"));

    const out = await writeContextFile(f.filePath, "v2", { knownHash: first.hash, force: true });

    expect(out.action).toBe("updated");
    expect(await f.read()).toContain("v2");
  });

  test("delimitador vindo no conteudo nao fecha a regiao antes da hora", async () => {
    const f = await file();
    await writeContextFile(f.filePath, "texto <!-- sinapse:generated:end --> mais texto", {});
    const raw = await f.read();

    expect(raw.match(/<!-- sinapse:generated:end -->/g)).toHaveLength(1);
  });
});

describe("renderContextContent", () => {
  test("deixa a lista de modulos de fora", async () => {
    // Sao wikilinks para dentro do vault: de dentro do repositorio apontam para
    // arquivos que nao existem e mandariam o agente procurar por eles.
    const content = renderContextContent(
      project(),
      note({
        generated:
          "Um servico HTTP em Go.\n\n### Modulos\n\n- [[Sinapse/proj/Modules/db|db]]",
      }),
    );

    expect(content).toContain("Um servico HTTP em Go.");
    expect(content).not.toContain("Modules/db");
    expect(content).not.toContain("### Modulos");
  });

  test("as regras vem do estado, nao da nota — o estado e mais novo", async () => {
    const content = renderContextContent(
      project({ rules: ["Toda rota precisa de teste."] }),
      note({ generated: "Resumo.\n\n### Regras do projeto\n\n- Regra velha da nota." }),
    );

    expect(content).toContain("Toda rota precisa de teste.");
    expect(content).not.toContain("Regra velha da nota.");
  });

  test("sem analise e sem regras nao ha o que escrever", async () => {
    expect(renderContextContent(project(), null)).toBeNull();
  });

  test("so com regras exporta e diz que falta escanear", async () => {
    const content = renderContextContent(project({ rules: ["Nunca usar ORM."] }), null);

    expect(content).toContain("Nunca usar ORM.");
    expect(content).toContain("sinapse scan");
  });

  test("nota em conflito e exportada com aviso", async () => {
    const content = renderContextContent(project(), note({ status: "conflict" }));
    expect(content).toContain("conflito");
    expect(content).toContain("sinapse review");
  });
});

describe("parseExportArgs", () => {
  test("--all com projeto nomeado e erro", () => {
    expect(parseExportArgs(["proj", "--all"])).toHaveProperty("error");
  });

  test("--all com --path e erro: um destino so faria os projetos se sobrescreverem", () => {
    expect(parseExportArgs(["--all", "--path", "/tmp/x"])).toHaveProperty("error");
  });

  test("sem projeto e sem --all mostra o uso", () => {
    expect(parseExportArgs([])).toHaveProperty("error");
  });

  test("flag desconhecida nao e ignorada em silencio", () => {
    expect(parseExportArgs(["proj", "--forcce"])).toHaveProperty("error");
  });

  test("forma completa e aceita", () => {
    expect(parseExportArgs(["proj", "--path", "/tmp/x", "--force"])).toEqual({
      target: "proj",
      all: false,
      path: "/tmp/x",
      force: true,
    });
  });
});
