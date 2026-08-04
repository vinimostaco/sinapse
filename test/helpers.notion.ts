import { richTextToPlain } from "../src/vault/notion/blocks.js";
import type { GeneratedNoteInput } from "../src/vault/types.js";

export const BOT_ID = "bot-sinapse";
export const HUMAN_ID = "humano-1";
export const PARENT_PAGE = "11111111-1111-1111-1111-111111111111";

export function noteInput(overrides: Partial<GeneratedNoteInput> = {}): GeneratedNoteInput {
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
 *
 * Lives here rather than beside one test because the `readNote` contract is
 * asserted against both backends at once (vault.readNote.test.ts): the bug it
 * exists to prevent is one that only shows up when the two are compared.
 */
export function fakeNotion() {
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

  /**
   * The real API tags every property it returns with its `type`, and
   * `plainProp` dispatches on that tag. Echoing back exactly what was written
   * (which carries no `type`) made every status read as null, silently masking
   * the branches that depend on it.
   */
  function withTypes(properties: Record<string, any> = {}): Record<string, any> {
    const out: Record<string, any> = {};
    for (const [name, value] of Object.entries(properties)) {
      const type = Object.keys(value ?? {}).find((k) => k !== "type");
      out[name] = type ? { type, ...value } : value;
    }
    return out;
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
          properties: withTypes(body.properties),
        };
        pages.set(id, page);
        children.set(id, []);
        for (const child of body.children ?? []) addBlock(child, id);
        return Response.json(page);
      }

      m = p.match(/^\/v1\/pages\/([^/]+)$/);
      if (m && req.method === "PATCH") {
        const page = pages.get(m[1]);
        page.properties = { ...page.properties, ...withTypes(body.properties) };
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

  /** Appends a block the user authored, outside any Sinapse toggle. */
  function humanBlock(pageId: string, textContent: string): string {
    return addBlock(
      {
        type: "paragraph",
        paragraph: { rich_text: [{ type: "text", text: { content: textContent } }] },
      },
      pageId,
      HUMAN_ID,
    );
  }

  return {
    server,
    blocks,
    children,
    pages,
    databases,
    humanEdits,
    humanBlock,
    findToggle,
    childrenOf: (id: string) => (children.get(id) ?? []).map((c) => blocks.get(c)),
  };
}
