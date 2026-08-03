import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { NotionClient } from "../src/vault/notion/client.js";
import { GENERATED_TITLE, NotionVaultBackend, PROPOSED_TITLE } from "../src/vault/notion/backend.js";
import { richTextToPlain } from "../src/vault/notion/blocks.js";
import { BOT_ID, HUMAN_ID, PARENT_PAGE, fakeNotion, noteInput } from "./helpers.notion.js";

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
