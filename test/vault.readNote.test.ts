import { describe, expect, test } from "bun:test";
import fs from "node:fs/promises";
import path from "node:path";
import { GENERATED_TITLE, NotionVaultBackend } from "../src/vault/notion/backend.js";
import { NotionClient } from "../src/vault/notion/client.js";
import { ObsidianVaultBackend } from "../src/vault/obsidian.js";
import { USER_REGION_PLACEHOLDER } from "../src/vault/templates.js";
import type { GeneratedNoteInput, VaultBackend } from "../src/vault/types.js";
import { tmpDir } from "./helpers.js";
import { PARENT_PAGE, fakeNotion, noteInput } from "./helpers.notion.js";

/**
 * `readNote` exists because the reconciliation state lives in a different place
 * per backend — YAML frontmatter in Obsidian, database properties in Notion —
 * and a consumer that parsed frontmatter itself would work on one and silently
 * report "unknown" on the other.
 *
 * That bug is invisible when each backend is tested alone, so the contract is
 * asserted against both from the same block: every expectation below runs twice.
 */
interface Harness {
  backend: VaultBackend;
  write(input?: Partial<GeneratedNoteInput>): Promise<void>;
  /** Simulates the user rewriting the Sinapse-authored content by hand. */
  handEditGenerated(text: string): Promise<void>;
  /** Simulates the user writing their own prose in the note. */
  addUserNote(text: string): Promise<void>;
  cleanup(): void;
}

const REL = noteInput().relPath;

async function obsidianHarness(): Promise<Harness> {
  const dir = await tmpDir("readnote");
  const backend = new ObsidianVaultBackend(dir);
  await backend.init();
  const file = path.join(dir, REL);

  const patch = async (from: string | RegExp, to: string) => {
    const raw = await fs.readFile(file, "utf8");
    await fs.writeFile(file, raw.replace(from, to), "utf8");
  };

  return {
    backend,
    write: async (overrides) => {
      await backend.writeNote(noteInput(overrides), { reconcileStrategy: "propose" });
    },
    handEditGenerated: (text) => patch("O modulo core faz tres coisas.", text),
    addUserNote: (text) => patch(USER_REGION_PLACEHOLDER, text),
    cleanup: () => {},
  };
}

async function notionHarness(): Promise<Harness> {
  const fake = fakeNotion();
  const backend = new NotionVaultBackend({
    parentPageId: PARENT_PAGE,
    client: new NotionClient({
      token: "secret-teste",
      baseUrl: fake.server.url.origin,
      minIntervalMs: 0,
    }),
  });
  await backend.init();

  const pageId = () => [...fake.pages.keys()][0]!;

  return {
    backend,
    write: async (overrides) => {
      await backend.writeNote(noteInput(overrides), { reconcileStrategy: "propose" });
    },
    handEditGenerated: async (text) => {
      const toggle = fake.findToggle(pageId(), GENERATED_TITLE);
      const child = fake.childrenOf(toggle.id).at(-1);
      fake.humanEdits(child.id, text);
    },
    addUserNote: async (text) => {
      fake.humanBlock(pageId(), text);
    },
    cleanup: () => fake.server.stop(true),
  };
}

const BACKENDS: Array<[string, () => Promise<Harness>]> = [
  ["ObsidianVaultBackend", obsidianHarness],
  ["NotionVaultBackend", notionHarness],
];

for (const [name, makeHarness] of BACKENDS) {
  describe(`readNote — ${name}`, () => {
    async function withHarness(fn: (h: Harness) => Promise<void>): Promise<void> {
      const h = await makeHarness();
      try {
        await fn(h);
      } finally {
        h.cleanup();
      }
    }

    test("nota inexistente devolve null", async () => {
      await withHarness(async (h) => {
        expect(await h.backend.readNote(REL)).toBeNull();
      });
    });

    test("nota recem-escrita vem com estado e procedencia", async () => {
      // O caso que motiva o metodo: sem isso o consumidor nao sabe se pode
      // confiar na nota, e cada backend guarda esses campos em lugar diferente.
      await withHarness(async (h) => {
        await h.write();
        const note = await h.backend.readNote(REL);

        expect(note).not.toBeNull();
        expect(note!.status).toBe("current");
        expect(note!.generatedAt).toBe("2026-07-30T12:00:00.000Z");
        expect(note!.generatedBy).toBe("claude-code");
        expect(note!.title).toBe("core");
        expect(note!.relPath).toBe(REL);
      });
    });

    test("generated traz o conteudo do Sinapse sem delimitador nem metadado", async () => {
      await withHarness(async (h) => {
        await h.write();
        const note = await h.backend.readNote(REL);

        expect(note!.generated).toContain("O modulo core faz tres coisas");
        expect(note!.generated).not.toContain("sinapse:generated");
        expect(note!.generated).not.toContain("source_hash");
        expect(note!.generated).not.toContain(GENERATED_TITLE);
      });
    });

    test("sem prosa do usuario, userNotes e null", async () => {
      // No Obsidian a regiao do usuario nasce com um convite a escrever; devolve-lo
      // como nota do usuario inventaria autoria que nao existe.
      await withHarness(async (h) => {
        await h.write();
        expect((await h.backend.readNote(REL))!.userNotes).toBeNull();
      });
    });

    test("prosa do usuario volta separada do conteudo gerado", async () => {
      await withHarness(async (h) => {
        await h.write();
        await h.addUserNote("Esse modulo e fragil, nao mexer sem falar comigo.");
        const note = await h.backend.readNote(REL);

        expect(note!.userNotes).toContain("nao mexer sem falar comigo");
        expect(note!.generated).not.toContain("nao mexer sem falar comigo");
      });
    });

    test("nota em conflito e servida como conflito, nao como atual", async () => {
      // Servir conteudo defasado como se fosse atual e pior que nao servir: o
      // consumidor age com confianca indevida.
      await withHarness(async (h) => {
        await h.write();
        await h.handEditGenerated("Eu reescrevi isso na mao.");
        await h.write({
          generatedBody: "## Arquitetura\n\nO codigo mudou e a analise tambem.",
          sourceHash: "sha256:outra",
        });

        expect((await h.backend.readNote(REL))!.status).toBe("conflict");
      });
    });
  });
}
