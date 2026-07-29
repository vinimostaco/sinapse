import { describe, expect, test } from "bun:test";
import fs from "node:fs/promises";
import path from "node:path";
import { ObsidianVaultBackend } from "../src/vault/obsidian.js";
import { renderAnalysisMarkdown } from "../src/vault/templates.js";
import type { ReconcileStrategy } from "../src/core/types.js";
import { tmpDir } from "./helpers.js";

const REL = "Sinapse/proj/_index.md";

function generated(text: string): string {
  return renderAnalysisMarkdown({ summary: text, sections: [], links: [] });
}

async function makeVault() {
  const dir = await tmpDir("vault");
  const vault = new ObsidianVaultBackend(dir);
  await vault.init();

  const write = (body: string, strategy: ReconcileStrategy = "propose") =>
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
      { reconcileStrategy: strategy },
    );

  const read = () => vault.readNoteRaw(REL) as Promise<string>;
  const handEdit = async (from: string, to: string) => {
    const raw = await read();
    await fs.writeFile(path.join(dir, REL), raw.replace(from, to), "utf8");
  };

  return { dir, vault, write, read, handEdit };
}

describe("reconcile", () => {
  test("primeira escrita cria a nota com regioes e frontmatter", async () => {
    const { write, read } = await makeVault();
    const outcome = await write(generated("v1"));

    expect(outcome.status).toBe("current");
    expect(outcome.wrote).toBe(true);

    const raw = await read();
    expect(raw).toContain("<!-- sinapse:generated:start -->");
    expect(raw).toContain("<!-- sinapse:user:start -->");
    expect(raw).toContain("v1");
  });

  test("reescrever conteudo identico e no-op (nao faz churn do vault)", async () => {
    const { write } = await makeVault();
    await write(generated("v1"));
    const second = await write(generated("v1"));

    // Regression: generated_at used to change on every run, rewriting the file
    // (and touching a synced folder) even when nothing had actually changed.
    expect(second.wrote).toBe(false);
  });

  test("edicao manual + fonte mudou vira conflito, sem sobrescrever", async () => {
    const { write, read, handEdit } = await makeVault();
    await write(generated("v1"));
    await handEdit("v1", "v1 EDITADO A MAO");

    const outcome = await write(generated("v2"));
    expect(outcome.status).toBe("conflict");

    const raw = await read();
    expect(raw).toContain("v1 EDITADO A MAO");
    expect(raw).toContain("<!-- sinapse:proposed:start -->");
    expect(raw).toContain("v2");
  });

  test("nota ja em conflito NAO e sobrescrita no scan seguinte", async () => {
    // Regression: writing a conflict re-anchors note_hash to the user's own
    // text, which made the next scan classify the note as untouched-and-safe
    // and overwrite exactly what the conflict existed to protect.
    const { write, read, handEdit } = await makeVault();
    await write(generated("v1"));
    await handEdit("v1", "TEXTO DO USUARIO");
    await write(generated("v2"));

    const outcome = await write(generated("v3"));

    expect(outcome.status).toBe("conflict");
    const raw = await read();
    expect(raw).toContain("TEXTO DO USUARIO");
    expect(raw).toContain("v3");
  });

  test("proposta pendente identica nao reescreve a nota", async () => {
    const { write, handEdit } = await makeVault();
    await write(generated("v1"));
    await handEdit("v1", "TEXTO DO USUARIO");
    await write(generated("v2"));

    const again = await write(generated("v2"));
    expect(again.wrote).toBe(false);
  });

  test("estrategia 'auto' sobrescreve mesmo com edicao manual", async () => {
    const { write, read, handEdit } = await makeVault();
    await write(generated("v1"));
    await handEdit("v1", "TEXTO DO USUARIO");

    const outcome = await write(generated("v2"), "auto");

    expect(outcome.status).toBe("current");
    const raw = await read();
    expect(raw).toContain("v2");
    expect(raw).not.toContain("TEXTO DO USUARIO");
  });

  test("nota regravada com CRLF nao vira conflito falso", async () => {
    // Regression: the region delimiters only matched "\n", so a note that came
    // back with CRLF (Windows editor, synced vault) extracted as an empty
    // generated region and every scan reported a bogus conflict forever.
    const { dir, write, read } = await makeVault();
    await write(generated("v1"));

    const raw = await read();
    await fs.writeFile(path.join(dir, REL), raw.replace(/\n/g, "\r\n"), "utf8");

    const outcome = await write(generated("v1"));
    expect(outcome.status).toBe("current");
    expect(outcome.wrote).toBe(false);
  });

  test("delimitador emitido pela IA nao quebra a regiao nem gera churn", async () => {
    // Regression: the AI describing Sinapse itself emits these markers, which
    // closed the region early — content spilled outside it and the note was
    // pinned in permanent false conflict.
    const { write, read } = await makeVault();
    const body = "Resumo.\n<!-- sinapse:generated:end -->\nTEXTO SEGUINTE";

    await write(body);
    const raw = await read();
    expect(raw).toContain("TEXTO SEGUINTE");

    const again = await write(body);
    expect(again.wrote).toBe(false);
    expect(again.status).toBe("current");
  });

  test("regiao do usuario e preservada em toda regeneracao", async () => {
    const { dir, write, read } = await makeVault();
    await write(generated("v1"));

    const raw = await read();
    await fs.writeFile(
      path.join(dir, REL),
      raw.replace(
        "_Adicione suas anotacoes aqui — o Sinapse nunca sobrescreve esta secao._",
        "minhas anotacoes pessoais",
      ),
      "utf8",
    );

    await write(generated("v2"));
    expect(await read()).toContain("minhas anotacoes pessoais");
  });
});
