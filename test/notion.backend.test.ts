import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { NotionClient } from "../src/vault/notion/client.js";
import { GENERATED_TITLE, NotionVaultBackend, PROPOSED_TITLE } from "../src/vault/notion/backend.js";
import { richTextToPlain } from "../src/vault/notion/blocks.js";
import type { GeneratedNoteInput } from "../src/vault/types.js";

const BOT_ID = "bot-sinapse";
const HUMAN_ID = "humano-1";
const PARENT_PAGE = "11111111-1111-1111-1111-111111111111";

function noteInput(overrides: Partial<GeneratedNoteInput> = {}): GeneratedNoteInput {
  return {
    relPath: "Sinapse/projeto/Modules/core.md",
    title: "core",
    tags: ["sinapse"],
    sourcePaths: ["src/core/a.ts"],
    sourceHash: "sha256:fonte",
    generatedBy: "claude-code",
    generatedAt: "2026-07-30T12:00:00.000Z",
    generatedBody: "## Arquitetura\n\nO modulo core faz tres coisas.",
    ...overrides,
  };
}

/**
 * In-memory stand-in for the Notion API — enough of pages, databases and blocks
 * to drive the reconciliation state machine, including the `last_edited_by`
 * authorship that the backend relies on.
 */
function fakeNotion() {
  const databases = new Map<string, any>();
  const pages = new Map<string, any>();
  const blocks = new Map<string, any>();
  const children = new Map<string, string[]>();
  let seq = 0;
  const nextId = (prefix: string) => `${prefix}-${++seq}`;

  function addBlock(spec: any, parentId: string, editor = BOT_ID): string {
    const type = spec.type;
    const { children: nested, ...payload } = spec[type] ?? {};
    const id = nextId("block");
    blocks.set(id, {
      object: "block",
      id,
      type,
      [type]: payload,
      has_children: Array.isArray(nested) && nested.length > 0,
      last_edited_by: { object: "user", id: editor },
      created_by: { object: "user", id: editor },
    });
    children.set(parentId, [...(children.get(parentId) ?? []), id]);
    children.set(id, []);
    for (const child of nested ?? []) addBlock(child, id, editor);
    return id;
  }

  function removeBlock(id: string): void {
    for (const child of children.get(id) ?? []) removeBlock(child);
    children.delete(id);
    blocks.delete(id);
    for (const [parent, list] of children) {
      if (list.includes(id)) children.set(parent, list.filter((c) => c !== id));
    }
  }

  function matches(page: any, filter: any): boolean {
    if (!filter) return true;
    const prop = page.properties[filter.property];
    if (filter.rich_text?.equals !== undefined) {
      return richTextToPlain(prop?.rich_text) === filter.rich_text.equals;
    }
    if (filter.select?.equals !== undefined) return prop?.select?.name === filter.select.equals;
    return true;
  }

  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const p = url.pathname;
      const body: any = req.method === "GET" || req.method === "DELETE" ? null : await req.json();

      if (p === "/v1/users/me") return Response.json({ object: "user", id: BOT_ID, type: "bot" });

      if (p === "/v1/search") {
        return Response.json({
          results: [...databases.values()].filter((d) => richTextToPlain(d.title).includes(body.query)),
          has_more: false,
        });
      }

      if (p === "/v1/databases" && req.method === "POST") {
        const id = nextId("db");
        const db = { object: "database", id, title: body.title, parent: { page_id: body.parent.page_id } };
        databases.set(id, db);
        return Response.json(db);
      }

      let m = p.match(/^\/v1\/databases\/([^/]+)$/);
      if (m) {
        const db = databases.get(m[1]);
        return db
          ? Response.json(db)
          : Response.json({ code: "object_not_found", message: "nao existe" }, { status: 404 });
      }

      m = p.match(/^\/v1\/databases\/([^/]+)\/query$/);
      if (m) {
        const results = [...pages.values()].filter(
          (pg) => pg.parent.database_id === m![1] && matches(pg, body.filter),
        );
        return Response.json({ results, has_more: false });
      }

      if (p === "/v1/pages" && req.method === "POST") {
        const id = nextId("page");
        const page = {
          object: "page",
          id,
          parent: { database_id: body.parent.database_id },
          properties: body.properties,
        };
        pages.set(id, page);
        children.set(id, []);
        for (const child of body.children ?? []) addBlock(child, id);
        return Response.json(page);
      }

      m = p.match(/^\/v1\/pages\/([^/]+)$/);
      if (m && req.method === "PATCH") {
        const page = pages.get(m[1]);
        page.properties = { ...page.properties, ...body.properties };
        return Response.json(page);
      }

      m = p.match(/^\/v1\/blocks\/([^/]+)\/children$/);
      if (m && req.method === "GET") {
        return Response.json({
          results: (children.get(m[1]) ?? []).map((id) => blocks.get(id)),
          has_more: false,
        });
      }
      if (m && req.method === "PATCH") {
        for (const child of body.children) addBlock(child, m[1]);
        return Response.json({ results: [] });
      }

      m = p.match(/^\/v1\/blocks\/([^/]+)$/);
      if (m && req.method === "DELETE") {
        removeBlock(m[1]);
        return Response.json({ object: "block", id: m[1], archived: true });
      }

      return Response.json({ code: "not_found", message: p }, { status: 404 });
    },
  });

  /** Simulates a person editing a block in the Notion UI. */
  function humanEdits(blockId: string, newText?: string): void {
    const b = blocks.get(blockId);
    b.last_edited_by = { object: "user", id: HUMAN_ID };
    if (newText !== undefined) b[b.type].rich_text = [{ type: "text", text: { content: newText } }];
  }

  function findToggle(pageId: string, title: string): any | undefined {
    return (children.get(pageId) ?? [])
      .map((id) => blocks.get(id))
      .find((b) => b.type === "toggle" && richTextToPlain(b.toggle.rich_text) === title);
  }

  return {
    server,
    blocks,
    children,
    pages,
    databases,
    humanEdits,
    findToggle,
    childrenOf: (id: string) => (children.get(id) ?? []).map((c) => blocks.get(c)),
  };
}

describe("NotionVaultBackend", () => {
  let fake: ReturnType<typeof fakeNotion>;
  let backend: NotionVaultBackend;

  beforeEach(async () => {
    fake = fakeNotion();
    backend = new NotionVaultBackend({
      parentPageId: PARENT_PAGE,
      client: new NotionClient({
        token: "secret-teste",
        baseUrl: fake.server.url.origin,
        minIntervalMs: 0,
      }),
    });
    await backend.init();
  });

  afterEach(() => fake.server.stop(true));

  test("init cria o banco sob a pagina-raiz", () => {
    expect(fake.databases.size).toBe(1);
    const db = [...fake.databases.values()][0];
    expect(db.parent.page_id).toBe(PARENT_PAGE);
  });

  test("init reaproveita o banco existente em vez de criar outro", async () => {
    const outro = new NotionVaultBackend({
      parentPageId: PARENT_PAGE,
      client: new NotionClient({ token: "t", baseUrl: fake.server.url.origin, minIntervalMs: 0 }),
    });
    await outro.init();
    expect(fake.databases.size).toBe(1);
  });

  test("banco configurado que sumiu nao trava o scan", async () => {
    // Um banco apagado ou que a integracao perdeu acesso devolve 404; travar ali
    // deixaria o daemon inoperante para sempre.
    const orfao = new NotionVaultBackend({
      parentPageId: PARENT_PAGE,
      databaseId: "db-que-nao-existe",
      client: new NotionClient({ token: "t", baseUrl: fake.server.url.origin, minIntervalMs: 0 }),
    });
    await orfao.init();
    expect(fake.databases.size).toBe(1);
  });

  test("primeira escrita cria a pagina com o bloco gerado", async () => {
    const out = await backend.writeNote(noteInput(), { reconcileStrategy: "propose" });
    expect(out).toEqual({ relPath: noteInput().relPath, status: "current", wrote: true });

    const page = [...fake.pages.values()][0];
    const generated = fake.findToggle(page.id, GENERATED_TITLE);
    expect(generated).toBeDefined();
    expect(fake.childrenOf(generated.id).map((b) => b.type)).toEqual(["heading_2", "paragraph"]);
  });

  test("rescan sem mudanca nao reescreve nada", async () => {
    await backend.writeNote(noteInput(), { reconcileStrategy: "propose" });
    const out = await backend.writeNote(noteInput(), { reconcileStrategy: "propose" });
    expect(out.wrote).toBe(false);
    expect(out.status).toBe("current");
  });

  test("codigo mudou e ninguem editou: substitui em silencio", async () => {
    await backend.writeNote(noteInput(), { reconcileStrategy: "propose" });
    const out = await backend.writeNote(noteInput({ generatedBody: "## Arquitetura\n\nAgora sao quatro." }), {
      reconcileStrategy: "propose",
    });

    expect(out).toEqual({ relPath: noteInput().relPath, status: "current", wrote: true });
    const page = [...fake.pages.values()][0];
    expect(fake.findToggle(page.id, PROPOSED_TITLE)).toBeUndefined();
    const texto = fake.childrenOf(fake.findToggle(page.id, GENERATED_TITLE).id)
      .map((b) => richTextToPlain(b[b.type].rich_text))
      .join(" ");
    expect(texto).toContain("Agora sao quatro");
  });

  test("edicao humana no bloco gerado vira proposta, nao sobrescrita", async () => {
    await backend.writeNote(noteInput(), { reconcileStrategy: "propose" });
    const page = [...fake.pages.values()][0];
    const generated = fake.findToggle(page.id, GENERATED_TITLE);
    fake.humanEdits(fake.childrenOf(generated.id)[1].id, "Eu reescrevi isso a mao.");

    const out = await backend.writeNote(noteInput({ generatedBody: "## Arquitetura\n\nAgora sao quatro." }), {
      reconcileStrategy: "propose",
    });

    expect(out.status).toBe("conflict");
    // O texto do usuario continua exatamente onde estava.
    const mantido = fake.childrenOf(generated.id).map((b) => richTextToPlain(b[b.type].rich_text));
    expect(mantido).toContain("Eu reescrevi isso a mao.");
    // E a proposta aparece num bloco separado, com o aviso.
    const proposed = fake.findToggle(page.id, PROPOSED_TITLE);
    expect(proposed).toBeDefined();
    expect(fake.childrenOf(proposed.id)[0].type).toBe("callout");
  });

  test("autoria sozinha basta para propor, mesmo com o texto igual", async () => {
    // Alguem pode mexer e desfazer, ou reformatar sem mudar o texto. O hash nao
    // ve isso; o last_edited_by ve — e e o unico sinal que o Obsidian nao tem.
    await backend.writeNote(noteInput(), { reconcileStrategy: "propose" });
    const page = [...fake.pages.values()][0];
    const generated = fake.findToggle(page.id, GENERATED_TITLE);
    fake.humanEdits(fake.childrenOf(generated.id)[0].id);

    const out = await backend.writeNote(noteInput({ generatedBody: "## Outra coisa\n\nMudou." }), {
      reconcileStrategy: "propose",
    });
    expect(out.status).toBe("conflict");
  });

  test("a mesma proposta duas vezes nao reescreve a pagina", async () => {
    await backend.writeNote(noteInput(), { reconcileStrategy: "propose" });
    const page = [...fake.pages.values()][0];
    fake.humanEdits(fake.childrenOf(fake.findToggle(page.id, GENERATED_TITLE).id)[1].id, "meu texto");

    const novo = noteInput({ generatedBody: "## Arquitetura\n\nAgora sao quatro." });
    await backend.writeNote(novo, { reconcileStrategy: "propose" });
    const out = await backend.writeNote(novo, { reconcileStrategy: "propose" });
    expect(out.wrote).toBe(false);
  });

  test("estrategia auto sobrescreve mesmo com edicao humana", async () => {
    // Opcao documentada como "com perda" — quem escolhe isso nunca edita a nota.
    await backend.writeNote(noteInput(), { reconcileStrategy: "propose" });
    const page = [...fake.pages.values()][0];
    const generated = fake.findToggle(page.id, GENERATED_TITLE);
    fake.humanEdits(fake.childrenOf(generated.id)[1].id, "meu texto");

    const out = await backend.writeNote(noteInput({ generatedBody: "## Novo\n\nConteudo novo." }), {
      reconcileStrategy: "auto",
    });
    expect(out.status).toBe("current");
    expect(fake.findToggle(page.id, PROPOSED_TITLE)).toBeUndefined();
  });

  test("bloco gerado apagado pelo usuario nao e recriado em silencio", async () => {
    await backend.writeNote(noteInput(), { reconcileStrategy: "propose" });
    const page = [...fake.pages.values()][0];
    const generated = fake.findToggle(page.id, GENERATED_TITLE);
    // Simula o usuario deletando o toggle inteiro na UI.
    fake.children.set(page.id, (fake.children.get(page.id) ?? []).filter((c) => c !== generated.id));

    const out = await backend.writeNote(noteInput({ generatedBody: "## Novo\n\nOutro texto." }), {
      reconcileStrategy: "propose",
    });
    expect(out.status).toBe("conflict");
    expect(fake.findToggle(page.id, PROPOSED_TITLE)).toBeDefined();
  });

  test("proposta vazia nao e escrita", async () => {
    // Um bloco proposto vazio deixaria a nota num conflito que a revisao pula e
    // ninguem consegue limpar.
    await backend.writeNote(noteInput(), { reconcileStrategy: "propose" });
    const page = [...fake.pages.values()][0];
    fake.humanEdits(fake.childrenOf(fake.findToggle(page.id, GENERATED_TITLE).id)[1].id, "meu texto");

    const out = await backend.writeNote(noteInput({ generatedBody: "   " }), {
      reconcileStrategy: "propose",
    });
    expect(out.wrote).toBe(false);
    expect(fake.findToggle(page.id, PROPOSED_TITLE)).toBeUndefined();
  });
});

describe("revisao de conflito no Notion", () => {
  let fake: ReturnType<typeof fakeNotion>;
  let backend: NotionVaultBackend;

  async function criarConflito(): Promise<string> {
    await backend.writeNote(noteInput(), { reconcileStrategy: "propose" });
    const page = [...fake.pages.values()][0];
    fake.humanEdits(fake.childrenOf(fake.findToggle(page.id, GENERATED_TITLE).id)[1].id, "meu texto");
    await backend.writeNote(noteInput({ generatedBody: "## Arquitetura\n\nAgora sao quatro." }), {
      reconcileStrategy: "propose",
    });
    return page.id;
  }

  beforeEach(async () => {
    fake = fakeNotion();
    backend = new NotionVaultBackend({
      parentPageId: PARENT_PAGE,
      client: new NotionClient({ token: "t", baseUrl: fake.server.url.origin, minIntervalMs: 0 }),
    });
    await backend.init();
  });

  afterEach(() => fake.server.stop(true));

  test("listConflicts traz o atual e o proposto, sem o aviso", async () => {
    await criarConflito();
    const conflitos = await backend.listConflicts();

    expect(conflitos).toHaveLength(1);
    expect(conflitos[0].relPath).toBe(noteInput().relPath);
    expect(conflitos[0].currentGenerated).toContain("meu texto");
    expect(conflitos[0].proposed).toContain("Agora sao quatro");
    // O callout e explicacao do Sinapse, nao conteudo que o usuario esta decidindo.
    expect(conflitos[0].proposed).not.toContain("sinapse review");
  });

  test("aceitar promove a proposta e limpa o bloco de revisao", async () => {
    const pageId = await criarConflito();
    await backend.acceptProposed(noteInput().relPath);

    expect(fake.findToggle(pageId, PROPOSED_TITLE)).toBeUndefined();
    const texto = fake.childrenOf(fake.findToggle(pageId, GENERATED_TITLE).id)
      .map((b) => richTextToPlain(b[b.type].rich_text))
      .join(" ");
    expect(texto).toContain("Agora sao quatro");
    expect(texto).not.toContain("meu texto");
    expect(await backend.listConflicts()).toHaveLength(0);
  });

  test("aceitar deixa a nota atualizavel de novo no scan seguinte", async () => {
    // Regressao que importa: se aceitar nao regravasse o hash e a autoria, a
    // proxima varredura veria "editado a mao" e proporia de novo — para sempre.
    await criarConflito();
    await backend.acceptProposed(noteInput().relPath);

    const out = await backend.writeNote(noteInput({ generatedBody: "## Arquitetura\n\nAgora sao cinco." }), {
      reconcileStrategy: "propose",
    });
    expect(out.status).toBe("current");
  });

  test("rejeitar descarta a proposta e marca a nota como do usuario", async () => {
    const pageId = await criarConflito();
    await backend.rejectProposed(noteInput().relPath);

    expect(fake.findToggle(pageId, PROPOSED_TITLE)).toBeUndefined();
    const texto = fake.childrenOf(fake.findToggle(pageId, GENERATED_TITLE).id)
      .map((b) => richTextToPlain(b[b.type].rich_text))
      .join(" ");
    expect(texto).toContain("meu texto");
  });

  test("depois de rejeitar, o scan seguinte propoe em vez de sobrescrever", async () => {
    await criarConflito();
    await backend.rejectProposed(noteInput().relPath);

    const out = await backend.writeNote(noteInput({ generatedBody: "## Arquitetura\n\nAgora sao cinco." }), {
      reconcileStrategy: "propose",
    });
    expect(out.status).toBe("conflict");
  });
});
