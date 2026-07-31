import { describe, expect, test } from "bun:test";
import {
  blocksToMarkdown,
  canonicalize,
  markdownToBlocks,
  markdownToRichText,
} from "../src/vault/notion/blocks.js";
import { notionPageIdFrom } from "../src/vault/notion/pageId.js";

describe("markdownToBlocks", () => {
  test("converte a estrutura basica que as notas usam", () => {
    const blocks = markdownToBlocks(
      ["## Arquitetura", "", "O servico expoe tres modulos.", "", "- core", "- cli", "", "1. primeiro"].join("\n"),
    );
    expect(blocks.map((b) => b.type)).toEqual([
      "heading_2",
      "paragraph",
      "bulleted_list_item",
      "bulleted_list_item",
      "numbered_list_item",
    ]);
  });

  test("heading alem de h3 vira heading_3 em vez de sumir", () => {
    // O Notion nao tem heading_4; descartar a linha perderia conteudo da nota.
    expect(markdownToBlocks("##### Detalhe").map((b) => b.type)).toEqual(["heading_3"]);
  });

  test("bloco de codigo preserva o corpo e cai para plain text em linguagem desconhecida", () => {
    const [block] = markdownToBlocks("```brainfuck\n+++...\n```");
    expect(block.type).toBe("code");
    expect((block as any).code.language).toBe("plain text");
    expect((block as any).code.rich_text[0].text.content).toBe("+++...");
  });

  test("linhas seguidas viram um paragrafo so", () => {
    const blocks = markdownToBlocks("primeira linha\nsegunda linha");
    expect(blocks).toHaveLength(1);
    expect((blocks[0] as any).paragraph.rich_text[0].text.content).toBe("primeira linha segunda linha");
  });

  test("texto acima do limite do Notion e fatiado, nao truncado", () => {
    // Um item de rich_text acima de 2000 chars faz o Notion rejeitar a
    // requisicao inteira — perder a nota toda por causa de um paragrafo longo.
    const blocks = markdownToBlocks("x".repeat(5000));
    const items = (blocks[0] as any).paragraph.rich_text;
    expect(items.length).toBeGreaterThan(1);
    expect(items.every((i: any) => i.text.content.length <= 2000)).toBe(true);
    expect(items.map((i: any) => i.text.content).join("")).toHaveLength(5000);
  });
});

describe("markdownToRichText", () => {
  test("marca negrito, italico e codigo inline", () => {
    const rt = markdownToRichText("um **forte** e um `codigo`");
    expect(rt.find((r) => r.text.content === "forte")?.annotations).toEqual({ bold: true });
    expect(rt.find((r) => r.text.content === "codigo")?.annotations).toEqual({ code: true });
  });

  test("wikilink vira texto estavel, nao link inventado", () => {
    // Criar um link exigiria saber o id da pagina destino no momento da escrita,
    // e isso faria a forma canonica depender de quais paginas ja existem.
    const rt = markdownToRichText("veja [[Sinapse/projeto/_index]] aqui");
    const item = rt.find((r) => r.text.content === "Sinapse/projeto/_index");
    expect(item?.annotations).toEqual({ code: true });
    expect(item?.text.link).toBeUndefined();
  });

  test("link http vira link do Notion", () => {
    const rt = markdownToRichText("veja [os docs](https://exemplo.com/a)");
    expect(rt.find((r) => r.text.content === "os docs")?.text.link).toEqual({ url: "https://exemplo.com/a" });
  });

  test("link relativo degrada para texto em vez de ser rejeitado", () => {
    // O Notion so aceita URL absoluta; mandar "./outro.md" derruba a chamada.
    const rt = markdownToRichText("veja [outro](./outro.md)");
    expect(rt[1].text.link).toBeUndefined();
    expect(rt[1].text.content).toBe("outro");
  });
});

describe("canonicalize", () => {
  test("mesma nota escrita duas vezes tem a mesma forma canonica", () => {
    const md = "## Titulo\n\nCorpo com **enfase**.\n\n- item";
    expect(canonicalize(markdownToBlocks(md))).toBe(canonicalize(markdownToBlocks(md)));
  });

  test("ignora id, timestamp e autoria que o servidor adiciona", () => {
    // Esta e a propriedade que substitui o hash do arquivo: o que o Sinapse
    // escreveu e o que a API devolve tem que canonicalizar igual, senao toda
    // varredura reportaria conflito falso e a nota nunca mais seria atualizada.
    const escrito = markdownToBlocks("## Titulo\n\nCorpo.");
    const devolvidoPeloServidor = escrito.map((b, i) => ({
      ...b,
      id: `bloco-${i}`,
      created_time: "2026-07-30T12:00:00.000Z",
      last_edited_time: "2026-07-30T12:00:00.000Z",
      last_edited_by: { object: "user", id: "bot-1" },
      has_children: false,
    }));
    expect(canonicalize(devolvidoPeloServidor)).toBe(canonicalize(escrito));
  });

  test("distingue conteudo diferente", () => {
    expect(canonicalize(markdownToBlocks("## A"))).not.toBe(canonicalize(markdownToBlocks("## B")));
  });

  test("distingue mesmo texto em tipo de bloco diferente", () => {
    expect(canonicalize(markdownToBlocks("- item"))).not.toBe(canonicalize(markdownToBlocks("item")));
  });
});

describe("blocksToMarkdown", () => {
  test("renderiza os tipos que o Sinapse escreve", () => {
    const md = blocksToMarkdown(markdownToBlocks("## Titulo\n\n- um\n\n> nota"));
    expect(md).toContain("## Titulo");
    expect(md).toContain("- um");
    expect(md).toContain("> nota");
  });
});

describe("notionPageIdFrom", () => {
  test("extrai o id de uma URL com titulo no slug", () => {
    expect(notionPageIdFrom("https://www.notion.so/Minha-Pagina-1234567890abcdef1234567890abcdef?pvs=4")).toBe(
      "12345678-90ab-cdef-1234-567890abcdef",
    );
  });

  test("aceita o id ja em forma tracejada", () => {
    expect(notionPageIdFrom("12345678-90ab-cdef-1234-567890abcdef")).toBe(
      "12345678-90ab-cdef-1234-567890abcdef",
    );
  });

  test("pega o ultimo bloco hex, nao um pedaco do titulo", () => {
    // Um slug pode conter algo que parece hex; casar o primeiro daria o id errado.
    expect(
      notionPageIdFrom("https://notion.so/abcdefabcdefabcdefabcdefabcdefab-Real-1234567890abcdef1234567890abcdef"),
    ).toBe("12345678-90ab-cdef-1234-567890abcdef");
  });

  test("texto sem id vira erro explicativo", () => {
    expect(() => notionPageIdFrom("minha pagina")).toThrow(/Copiar link/);
  });
});
