import { describe, expect, test } from "bun:test";
import fs from "node:fs/promises";
import path from "node:path";
import { ObsidianVaultBackend } from "../src/vault/obsidian.js";
import { renderAnalysisMarkdown } from "../src/vault/templates.js";
import { acceptProposed, listConflicts, rejectProposed } from "../src/vault/review.js";
import { tmpDir } from "./helpers.js";

const REL = "Sinapse/proj/_index.md";

function generated(text: string): string {
  return renderAnalysisMarkdown({ summary: text, sections: [], links: [] });
}

/** Builds a vault holding exactly one note sitting in the conflict state. */
async function vaultWithConflict() {
  const dir = await tmpDir("review");
  const vault = new ObsidianVaultBackend(dir);
  await vault.init();

  const write = (body: string) =>
    vault.writeNote(
      {
        relPath: REL,
        title: "proj",
        tags: ["sinapse"],
        sourcePaths: ["a.ts"],
        sourceHash: `sha256:src-${body.length}`,
        generatedBy: "test",
        generatedAt: new Date().toISOString(),
        generatedBody: body,
      },
      { reconcileStrategy: "propose" },
    );

  await write(generated("v1"));
  const raw = (await vault.readNoteRaw(REL)) as string;
  await fs.writeFile(path.join(dir, REL), raw.replace("v1", "TEXTO DO USUARIO"), "utf8");
  await write(generated("v2"));

  return { dir, vault, write, read: () => vault.readNoteRaw(REL) as Promise<string> };
}

describe("review", () => {
  test("listConflicts encontra a nota em conflito com as duas versoes", async () => {
    const { dir } = await vaultWithConflict();
    const conflicts = await listConflicts(dir);

    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].relPath).toBe(REL);
    expect(conflicts[0].currentGenerated).toContain("TEXTO DO USUARIO");
    expect(conflicts[0].proposed).toContain("v2");
  });

  test("accept promove a proposta para a regiao gerada", async () => {
    const { dir, read } = await vaultWithConflict();
    await acceptProposed(dir, REL);

    const raw = await read();
    expect(raw).toContain("v2");
    expect(raw).not.toContain("TEXTO DO USUARIO");
    expect(raw).not.toContain("sinapse:proposed");
    expect(raw).toContain("status: current");
    expect(await listConflicts(dir)).toHaveLength(0);
  });

  test("apos accept, reescrever o mesmo conteudo e no-op", async () => {
    const { dir, write } = await vaultWithConflict();
    await acceptProposed(dir, REL);

    const outcome = await write(generated("v2"));
    expect(outcome.wrote).toBe(false);
    expect(outcome.status).toBe("current");
  });

  test("reject descarta a proposta e mantem o texto do usuario", async () => {
    const { dir, read } = await vaultWithConflict();
    await rejectProposed(dir, REL);

    const raw = await read();
    expect(raw).toContain("TEXTO DO USUARIO");
    expect(raw).not.toContain("sinapse:proposed");
    expect(raw).toContain("status: user-override");
    expect(await listConflicts(dir)).toHaveLength(0);
  });

  test("apos reject, nova mudanca de fonte propoe de novo em vez de sobrescrever", async () => {
    // Regression: reject re-anchors note_hash to the user's text, so without
    // honouring user-override the next scan would silently discard the very
    // version the user just chose to keep.
    const { dir, write, read } = await vaultWithConflict();
    await rejectProposed(dir, REL);

    const outcome = await write(generated("v3"));

    expect(outcome.status).toBe("conflict");
    const raw = await read();
    expect(raw).toContain("TEXTO DO USUARIO");
    expect(raw).toContain("v3");
  });
});
