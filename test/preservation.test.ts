import { describe, expect, test } from "bun:test";
import fs from "node:fs/promises";
import path from "node:path";
import { ObsidianVaultBackend } from "../src/vault/obsidian.js";
import { renderAnalysisMarkdown, USER_REGION_PLACEHOLDER } from "../src/vault/templates.js";
import { acceptProposed, listConflicts, rejectProposed } from "../src/vault/review.js";
import { tmpDir } from "./helpers.js";

const REL = "Sinapse/proj/_index.md";

function generated(text: string): string {
  return renderAnalysisMarkdown({ summary: text, sections: [], links: [] });
}

async function makeVault() {
  const dir = await tmpDir("preserve");
  const vault = new ObsidianVaultBackend(dir);
  await vault.init();

  const write = (body: string, strategy: "propose" | "auto" = "propose") =>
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

  const read = () => fs.readFile(path.join(dir, REL), "utf8");
  const put = (content: string) => fs.writeFile(path.join(dir, REL), content, "utf8");
  const edit = async (fn: (raw: string) => string) => put(fn(await read()));

  return { dir, write, read, put, edit };
}

describe("preservacao do conteudo do usuario", () => {
  test("propriedades de frontmatter do usuario sobrevivem a regeneracao", async () => {
    // Regression: the note was rebuilt from a template, so every key the template
    // did not know about was deleted — and `tags` was overwritten wholesale.
    const { write, read, edit } = await makeVault();
    await write(generated("v1"));
    await edit((raw) =>
      raw.replace(
        "sinapse:",
        "aliases:\n  - Projeto X\ncssclasses:\n  - wide\nmeu_campo: importante\nsinapse:",
      ),
    );
    await edit((raw) => raw.replace("  - sinapse", "  - sinapse\n  - meus/tag"));

    await write(generated("v2"));

    const after = await read();
    expect(after).toContain("aliases");
    expect(after).toContain("Projeto X");
    expect(after).toContain("cssclasses");
    expect(after).toContain("meu_campo: importante");
    expect(after).toContain("meus/tag");
    expect(after).toContain("v2");
  });

  test("tipos de propriedades do usuario nao sao reinterpretados", async () => {
    // Regression: a parse → dump round-trip turned `created: 2024-01-05` into a
    // full UTC timestamp and `cotacao: 0755` into 755, changing the meaning of
    // properties Dataview/templates read.
    const { write, read, edit } = await makeVault();
    await write(generated("v1"));
    await edit((raw) =>
      raw.replace("sinapse:", "created: 2024-01-05\ncotacao: 0755\npublicado: yes\nsinapse:"),
    );

    await write(generated("v2"));

    const after = await read();
    expect(after).toContain("created: 2024-01-05");
    expect(after).toContain("cotacao: 0755");
    expect(after).toContain("publicado: yes");
  });

  test("conteudo fora das regioes delimitadas sobrevive", async () => {
    // Regression: the body was rebuilt from the three known regions, so a renamed
    // heading and any section the user added were silently deleted — and reported
    // as status "current". The markers are HTML comments Obsidian hides, so the
    // user cannot see where the safe zone ends.
    const { write, read, edit } = await makeVault();
    await write(generated("v1"));
    await edit(
      (raw) =>
        raw
          .replace("# proj", "# proj (legado, ver ADR-14)")
          .replace("## Notas do usuario", "## Links relacionados\n\n- [[ADR-14]]\n\n## Notas do usuario") +
        "\n## Apendice escrito a mao\n\nconteudo do apendice\n",
    );

    await write(generated("v2"));

    const after = await read();
    expect(after).toContain("legado, ver ADR-14");
    expect(after).toContain("[[ADR-14]]");
    expect(after).toContain("Apendice escrito a mao");
    expect(after).toContain("conteudo do apendice");
  });

  test("delimitador digitado pelo usuario nas proprias notas nao corta conteudo", async () => {
    // Regression: Sinapse sanitized only what it wrote, never what it read, so a
    // user documenting the note format truncated their own region.
    const { write, read, edit } = await makeVault();
    await write(generated("v1"));
    await edit((raw) =>
      raw.replace(
        USER_REGION_PLACEHOLDER,
        "Formato:\n\n<!-- sinapse:user:end -->\n\nLEMBRETE CRITICO: rodar migration antes do deploy.",
      ),
    );

    await write(generated("v2"));

    expect(await read()).toContain("LEMBRETE CRITICO");
  });

  test("linhas em branco na regiao do usuario nao sao colapsadas no reject", async () => {
    // Regression: stripProposedBlock collapsed blank runs across the WHOLE body,
    // silently reflowing PEP8 spacing inside the user's fenced code blocks.
    const { dir, write, read, edit } = await makeVault();
    await write(generated("v1"));
    await edit((raw) => raw.replace("v1", "TEXTO DO USUARIO"));
    await edit((raw) =>
      raw.replace(
        USER_REGION_PLACEHOLDER,
        "```python\ndef a():\n    pass\n\n\ndef b():\n    pass\n```",
      ),
    );
    await write(generated("v2"));

    await rejectProposed(dir, REL);

    expect(await read()).toContain("def a():\n    pass\n\n\ndef b():");
  });
});

describe("falha fechada quando a nota nao pode ser verificada", () => {
  test("frontmatter ilegivel nao autoriza sobrescrita", async () => {
    // Regression: a YAML typo (an unquoted colon) made parsing fail, which the
    // code read as "no stored hash" and therefore "safe to overwrite".
    const { write, read, edit } = await makeVault();
    await write(generated("v1"));
    await edit((raw) => raw.replace("v1", "TEXTO DO USUARIO"));
    await edit((raw) => raw.replace("tags:", "titulo: Meu Projeto: v2\ntags:"));

    const outcome = await write(generated("v2"));

    expect(outcome.status).toBe("conflict");
    expect(await read()).toContain("TEXTO DO USUARIO");
  });

  test("note_hash ausente nao autoriza sobrescrita", async () => {
    const { write, read, edit } = await makeVault();
    await write(generated("v1"));
    await edit((raw) => raw.replace("v1", "TEXTO DO USUARIO"));
    await edit((raw) => raw.replace(/^\s+note_hash:.*$/m, ""));

    const outcome = await write(generated("v2"));

    expect(outcome.status).toBe("conflict");
    expect(await read()).toContain("TEXTO DO USUARIO");
  });

  test("delimitador de fim apagado nao gera regiao vazia", async () => {
    // Regression: the region extracted as "" and the conflict path then wrote
    // that empty region, erasing the analysis the user had corrected by hand.
    const { write, read, edit } = await makeVault();
    await write(generated("v1"));
    await edit((raw) => raw.replace("v1", "ANALISE CORRIGIDA A MAO"));
    await edit((raw) => raw.replace("<!-- sinapse:generated:end -->\n", ""));

    const outcome = await write(generated("v2"));

    expect(outcome.status).toBe("conflict");
    expect(await read()).toContain("ANALISE CORRIGIDA A MAO");
  });
});

describe("review resiste a conteudo hostil e notas danificadas", () => {
  test("'$&' na proposta nao corrompe a nota ao aceitar", async () => {
    // Regression: String.replace with a replacement string treats $&, $' and $`
    // as substitution patterns, splicing unrelated parts of the note into the
    // region and duplicating the user block.
    const { dir, write, read, edit } = await makeVault();
    await write(generated("v1"));
    await edit((raw) => raw.replace("v1", "TEXTO DO USUARIO"));
    await edit((raw) => raw.replace(USER_REGION_PLACEHOLDER, "MINHAS NOTAS"));
    await write(generated("Use IFS=$'\\n' e depois $& no sed."));

    await acceptProposed(dir, REL);

    const after = await read();
    expect((after.match(/sinapse:user:start/g) ?? [])).toHaveLength(1);
    expect((after.match(/sinapse:generated:start/g) ?? [])).toHaveLength(1);
    expect(after).toContain("MINHAS NOTAS");
    expect(after).toContain("no sed.");
  });

  test("aceitar sem regiao gerada intacta falha em vez de descartar a proposta", async () => {
    // Regression: the replace was a no-op, so the accepted text vanished and the
    // note was left with no generated region and a note_hash describing nothing.
    const { dir, write, edit } = await makeVault();
    await write(generated("v1"));
    await edit((raw) => raw.replace("v1", "TEXTO DO USUARIO"));
    await write(generated("v2"));
    await edit((raw) =>
      raw.replace(
        /<!-- sinapse:generated:start -->[\s\S]*?<!-- sinapse:generated:end -->\n?/,
        "",
      ),
    );

    await expect(acceptProposed(dir, REL)).rejects.toThrow(/regiao gerada intacta/);
  });

  test("rejeitar sem proposta pendente falha em vez de congelar a nota", async () => {
    const { dir, write } = await makeVault();
    await write(generated("v1"));

    await expect(rejectProposed(dir, REL)).rejects.toThrow(/bloco proposto/);
  });

  test("proposta vazia nao cria conflito invisivel ao review", async () => {
    // Regression: an empty proposal wrote a block listConflicts skipped, so the
    // note sat in `conflict` forever: never auto-updated, never reviewable.
    const { dir, write, read, edit } = await makeVault();
    await write(generated("v1"));
    await edit((raw) => raw.replace("v1", "TEXTO DO USUARIO"));

    await write("   ");

    const conflicts = await listConflicts(dir);
    const raw = await read();
    const stuck = raw.includes("status: conflict") && conflicts.length === 0;
    expect(stuck).toBe(false);
  });

  test("linha do usuario identica ao callout de conflito nao e apagada na regeneracao normal", async () => {
    // Regression: the callout was stripped by filtering every line in the WHOLE
    // body that matched it verbatim — including one the user legitimately wrote
    // themselves, deleted on the ordinary no-conflict regeneration path.
    const { write, read, edit } = await makeVault();
    await write(generated("v1"));
    await edit((raw) =>
      raw.replace(
        USER_REGION_PLACEHOLDER,
        "Como funciona o conflito:\n\n> [!warning] O codigo-fonte mudou mas esta nota foi editada manualmente — revise a atualizacao proposta abaixo (`sinapse review`).\n\nAi eu rodo review.",
      ),
    );

    await write(generated("v2"));

    const after = await read();
    expect(after).toContain("Como funciona o conflito:");
    expect(after).toContain("Ai eu rodo review.");
  });

  test("bloco scalar do usuario no frontmatter nao tem linhas em branco colapsadas", async () => {
    // Regression: the whole-frontmatter `\n{3,}` collapse rewrote the inside of a
    // user's YAML block scalar, silently changing a parsed value.
    const { write, read, edit } = await makeVault();
    await write(generated("v1"));
    await edit((raw) =>
      raw.replace(
        "sinapse:",
        "descricao: |\n  Paragrafo um.\n\n\n  Paragrafo dois.\nsinapse:",
      ),
    );

    await write(generated("v2"));

    expect(await read()).toContain("Paragrafo um.\n\n\n  Paragrafo dois.");
  });

  test("ciclos de propor->aceitar nao acumulam linhas em branco (sem churn no daemon)", async () => {
    // Regression: insert/remove of the proposed block leaked +2 newlines per
    // cycle — a note left in conflict for a while grew a wall of blank lines,
    // and the daemon rewrote it on every single tick even with nothing new to
    // say.
    const { dir, write, read, edit } = await makeVault();
    await write(generated("v1"));
    await edit((raw) => raw.replace("v1", "EDITADO"));

    await write(generated("proposta-a"));
    const afterFirstPropose = await read();
    expect(afterFirstPropose).toContain("EDITADO");

    await acceptProposed(dir, REL);
    const afterFirstAccept = (await read()).length;

    // Second full cycle: hand-edit again, propose, accept.
    await edit((raw) => raw.replace("proposta-a", "EDITADO-2"));
    await write(generated("proposta-b"));
    await acceptProposed(dir, REL);
    const afterSecondAccept = (await read()).length;

    // A stable cycle should not grow the file cycle over cycle — the length
    // difference is only the (bounded) new content, not accumulating markup.
    const growth = afterSecondAccept - afterFirstAccept;
    expect(growth).toBeLessThan(200);
  });

  test("regiao gerada esvaziada pelo usuario e recuperavel, nao presa para sempre", async () => {
    // Regression: the region regex required a newline before the end marker, so
    // an EMPTY region never matched at all. hasRegion/replaceRegionContent both
    // returned null, and the note was stuck reporting "conflict" forever with no
    // write ever happening — status on disk stayed stale and `sinapse review`
    // had nothing to show, because a plausible user gesture (clearing the text
    // to force a fresh analysis) made the delimiters themselves unusable.
    const { write, read, edit } = await makeVault();
    await write(generated("v1"));
    await edit((raw) =>
      raw.replace(
        /<!-- sinapse:generated:start -->\n[\s\S]*?<!-- sinapse:generated:end -->/,
        "<!-- sinapse:generated:start -->\n<!-- sinapse:generated:end -->",
      ),
    );

    const outcome = await write(generated("v2"));

    expect(outcome.status).toBe("conflict");
    expect(outcome.wrote).toBe(true);
    const after = await read();
    expect(after).toContain("sinapse:proposed:start");
    expect(after).toContain("v2");
  });

  test("delimitador duplicado e tratado como nao verificavel, nunca editado pela metade", async () => {
    // Regression: a duplicated delimiter (a plausible sync-merge artifact) meant
    // the non-global region regex only ever touched the FIRST copy on every
    // future write, leaving a second, stale copy that nothing could ever clean
    // up — silent, permanent duplication.
    const { write, read, edit } = await makeVault();
    await write(generated("v1"));
    await edit(
      (raw) =>
        raw +
        "\n<!-- sinapse:generated:start -->\nCOPIA DUPLICADA\n<!-- sinapse:generated:end -->\n",
    );

    const outcome = await write(generated("v2"));

    expect(outcome.status).toBe("conflict");
    const after = await read();
    expect(after).toContain("COPIA DUPLICADA");
    expect(after).toContain("v1");
  });
});
