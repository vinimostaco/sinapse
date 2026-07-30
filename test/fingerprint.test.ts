import { describe, expect, test } from "bun:test";
import fs from "node:fs/promises";
import path from "node:path";
import { computeSourceFingerprint } from "../src/core/fingerprint.js";
import { tmpDir } from "./helpers.js";

async function project(): Promise<string> {
  const dir = await tmpDir("fp");
  await fs.writeFile(path.join(dir, "package.json"), '{"name":"x"}');
  await fs.mkdir(path.join(dir, "src"));
  await fs.writeFile(path.join(dir, "src", "server.ts"), "export const port = 3000;");
  return dir;
}

const hashOf = async (dir: string) => (await computeSourceFingerprint(dir)).hash;

describe("computeSourceFingerprint", () => {
  test("editar o CONTEUDO de um arquivo muda o fingerprint", async () => {
    // Regression: change detection used to be derived from the AI context
    // (a shallow tree + a few root manifests), so rewriting every function in
    // src/ produced an identical hash and the daemon skipped the analysis —
    // its entire purpose silently did nothing.
    const dir = await project();
    const before = await hashOf(dir);

    await fs.writeFile(path.join(dir, "src", "server.ts"), "export const port = 8080; // reescrito");
    const after = await hashOf(dir);

    expect(after).not.toBe(before);
  });

  test("sem mudanca nenhuma o fingerprint e estavel", async () => {
    const dir = await project();
    expect(await hashOf(dir)).toBe(await hashOf(dir));
  });

  test("adicionar e remover arquivo muda o fingerprint", async () => {
    const dir = await project();
    const before = await hashOf(dir);

    await fs.writeFile(path.join(dir, "src", "novo.ts"), "export {}");
    const added = await hashOf(dir);
    expect(added).not.toBe(before);

    await fs.unlink(path.join(dir, "src", "novo.ts"));
    expect(await hashOf(dir)).toBe(before);
  });

  test("mudanca em arquivo ignorado nao muda o fingerprint", async () => {
    const dir = await project();
    await fs.writeFile(path.join(dir, ".gitignore"), "*.log\n");
    const before = await hashOf(dir);

    await fs.writeFile(path.join(dir, "ruido.log"), "muito barulho");

    expect(await hashOf(dir)).toBe(before);
  });

  test("truncated e false para um projeto pequeno", async () => {
    const dir = await project();
    const result = await computeSourceFingerprint(dir);
    expect(result.truncated).toBe(false);
    expect(result.filesTracked).toBe(2);
  });

  test("truncated e reportado (nunca silencioso) quando o orcamento estoura", async () => {
    // Regression: hitting the file cap was completely invisible — a change past
    // the budget was simply never detected, with nothing telling the user.
    const dir = await tmpDir("fp-truncate");
    for (let i = 0; i < 5; i++) {
      await fs.writeFile(path.join(dir, `f${i}.ts`), `export const v = ${i};`);
    }

    const result = await computeSourceFingerprint(dir, 3);

    expect(result.truncated).toBe(true);
    expect(result.filesTracked).toBe(3);
  });

  test("arquivo grande: mudar o inicio muda o fingerprint", async () => {
    // Regression: large files were keyed on size+mtime, which misses a same-size
    // content change entirely (a sync tool can restore mtime too).
    const dir = await tmpDir("fp-large");
    const big = "x".repeat(3_000_000);
    await fs.writeFile(path.join(dir, "dados.bin"), `INICIO${big}`);
    const before = await hashOf(dir);

    await fs.writeFile(path.join(dir, "dados.bin"), `MUDOU!${big}`);
    const after = await hashOf(dir);

    expect(after).not.toBe(before);
  });

  test("arquivo grande: mudar o fim muda o fingerprint", async () => {
    const dir = await tmpDir("fp-large-tail");
    const big = "y".repeat(3_000_000);
    await fs.writeFile(path.join(dir, "dados.bin"), `${big}FIM-A`);
    const before = await hashOf(dir);

    await fs.writeFile(path.join(dir, "dados.bin"), `${big}FIM-B`);
    const after = await hashOf(dir);

    expect(after).not.toBe(before);
  });

  test("arquivo grande: reescrever com o MESMO conteudo e estavel", async () => {
    const dir = await tmpDir("fp-large-stable");
    const content = `Z${"w".repeat(3_000_000)}`;
    await fs.writeFile(path.join(dir, "dados.bin"), content);
    const before = await hashOf(dir);

    // Simulates a sync tool / checkout rewriting the file without changing bytes.
    await fs.writeFile(path.join(dir, "dados.bin"), content);
    const after = await hashOf(dir);

    expect(after).toBe(before);
  });

  test("segue arquivo atras de symlink", async () => {
    // Regression: symlinked files were skipped entirely, so a project whose
    // source lives behind a symlink had a near-constant fingerprint.
    const dir = await tmpDir("fp-symlink");
    const real = await tmpDir("fp-symlink-target");
    await fs.writeFile(path.join(real, "modulo.ts"), "export const v = 1;");
    await fs.symlink(path.join(real, "modulo.ts"), path.join(dir, "modulo.ts"));

    const before = await hashOf(dir);
    await fs.writeFile(path.join(real, "modulo.ts"), "export const v = 2;");
    const after = await hashOf(dir);

    expect(after).not.toBe(before);
  });
});
