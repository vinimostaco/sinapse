import { describe, expect, test } from "bun:test";
import fs from "node:fs/promises";
import path from "node:path";
import { NotionVaultBackend } from "../src/vault/notion/backend.js";
import { NotionClient } from "../src/vault/notion/client.js";
import { ObsidianVaultBackend } from "../src/vault/obsidian.js";
import { matchExcerpt } from "../src/vault/search.js";
import type { GeneratedNoteInput, VaultBackend } from "../src/vault/types.js";
import { tmpDir } from "./helpers.js";
import { PARENT_PAGE, fakeNotion } from "./helpers.notion.js";

function note(relPath: string, body: string): GeneratedNoteInput {
  return {
    relPath,
    title: path.basename(relPath, ".md"),
    tags: ["sinapse"],
    sourcePaths: [],
    sourceHash: `sha256:${relPath}`,
    generatedBy: "claude-code",
    generatedAt: "2026-08-01T10:00:00.000Z",
    generatedBody: body,
  };
}

interface Harness {
  backend: VaultBackend;
  write(relPath: string, body: string): Promise<void>;
  addUserNote(relPath: string, text: string): Promise<void>;
  cleanup(): void;
}

async function obsidian(): Promise<Harness> {
  const dir = await tmpDir("search");
  const backend = new ObsidianVaultBackend(dir);
  await backend.init();
  return {
    backend,
    write: async (relPath, body) => {
      await backend.writeNote(note(relPath, body), { reconcileStrategy: "propose" });
    },
    addUserNote: async (relPath, text) => {
      const file = path.join(dir, relPath);
      const raw = await fs.readFile(file, "utf8");
      await fs.writeFile(file, raw.replace(/(<!-- sinapse:user:start -->\n)[\s\S]*?(\n<!-- sinapse:user:end -->)/, `$1${text}$2`), "utf8");
    },
    cleanup: () => {},
  };
}

async function notion(): Promise<Harness> {
  const fake = fakeNotion();
  const backend = new NotionVaultBackend({
    parentPageId: PARENT_PAGE,
    client: new NotionClient({ token: "t", baseUrl: fake.server.url.origin, minIntervalMs: 0 }),
  });
  await backend.init();
  return {
    backend,
    write: async (relPath, body) => {
      await backend.writeNote(note(relPath, body), { reconcileStrategy: "propose" });
    },
    addUserNote: async (relPath, text) => {
      // No Notion a "regiao do usuario" e a pagina fora dos toggles do Sinapse.
      const pageId = [...fake.pages.entries()].find(
        ([, p]) => p.properties?.["Caminho"]?.rich_text?.[0]?.text?.content === relPath,
      )![0];
      fake.humanBlock(pageId, text);
    },
    cleanup: () => fake.server.stop(true),
  };
}

const BACKENDS: Array<[string, () => Promise<Harness>]> = [
  ["ObsidianVaultBackend", obsidian],
  ["NotionVaultBackend", notion],
];

for (const [name, make] of BACKENDS) {
  describe(`searchNotes — ${name}`, () => {
    async function withHarness(fn: (h: Harness) => Promise<void>) {
      const h = await make();
      try {
        await fn(h);
      } finally {
        h.cleanup();
      }
    }

    test("acha o termo no conteudo gerado", async () => {
      await withHarness(async (h) => {
        await h.write("Sinapse/a/_index.md", "Servico que grava na tabela pagamentos.");
        await h.write("Sinapse/b/_index.md", "Worker de emails.");

        const out = await h.backend.searchNotes("pagamentos");

        expect(out.hits).toHaveLength(1);
        expect(out.hits[0]!.relPath).toBe("Sinapse/a/_index.md");
        expect(out.hits[0]!.excerpt).toContain("pagamentos");
        expect(out.hits[0]!.origem).toBe("gerado");
      });
    });

    test("nao acha o que nao existe, e nao mente sobre ter varrido", async () => {
      await withHarness(async (h) => {
        await h.write("Sinapse/a/_index.md", "Worker de emails.");
        const out = await h.backend.searchNotes("kubernetes");

        expect(out.hits).toEqual([]);
        expect(out.scanned).toBeGreaterThan(0);
        expect(out.truncated).toBe(false);
      });
    });

    test("anotacao do usuario ganha do texto gerado e e marcada como tal", async () => {
      // Quem escreveu foi uma pessoa; e a mencao mais autoritativa das duas.
      await withHarness(async (h) => {
        await h.write("Sinapse/a/_index.md", "Servico HTTP comum.");
        await h.addUserNote("Sinapse/a/_index.md", "O retry de pagamentos nao e idempotente.");

        const out = await h.backend.searchNotes("idempotente");

        expect(out.hits).toHaveLength(1);
        expect(out.hits[0]!.origem).toBe("anotacao-do-usuario");
        expect(out.hits[0]!.excerpt).toContain("idempotente");
      });
    });

    test("o estado da nota vem junto do resultado", async () => {
      await withHarness(async (h) => {
        await h.write("Sinapse/a/_index.md", "Servico de cobranca.");
        const out = await h.backend.searchNotes("cobranca");

        expect(out.hits[0]!.status).toBe("current");
        expect(out.hits[0]!.generatedAt).toBe("2026-08-01T10:00:00.000Z");
      });
    });

    test("limite corta e o corte e declarado", async () => {
      // Truncamento silencioso se le como "nao ha mais nada", que e uma resposta
      // diferente e bem pior do que "nao terminei de olhar".
      await withHarness(async (h) => {
        for (const n of ["a", "b", "c"]) {
          await h.write(`Sinapse/${n}/_index.md`, "Servico de cobranca.");
        }

        const out = await h.backend.searchNotes("cobranca", { limit: 2 });

        expect(out.hits).toHaveLength(2);
        expect(out.truncated).toBe(true);
      });
    });
  });
}

describe("matchExcerpt", () => {
  test("ignora acento e caixa nos dois lados", () => {
    expect(matchExcerpt("Toda migração precisa de rollback", "MIGRACAO")).toContain("migração");
    expect(matchExcerpt("Toda migracao precisa de rollback", "migração")).toContain("migracao");
  });

  test("a janela do trecho cai no lugar certo mesmo com acento antes", () => {
    // Normalizar com NFD dividiria "ç" em dois code points e deslocaria todos os
    // indices seguintes, jogando a janela para o lugar errado.
    const texto = `${"ç".repeat(40)} ALVO ${"x".repeat(200)}`;
    expect(matchExcerpt(texto, "alvo")).toContain("ALVO");
  });

  test("marca com reticencias quando corta", () => {
    const excerpt = matchExcerpt(`${"a".repeat(300)} alvo ${"b".repeat(300)}`, "alvo");
    expect(excerpt).toStartWith("…");
    expect(excerpt).toEndWith("…");
  });

  test("consulta vazia nao casa com tudo", () => {
    expect(matchExcerpt("qualquer coisa", "")).toBeNull();
  });
});
