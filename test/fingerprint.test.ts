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

describe("computeSourceFingerprint", () => {
  test("editar o CONTEUDO de um arquivo muda o fingerprint", async () => {
    // Regression: change detection used to be derived from the AI context
    // (a shallow tree + a few root manifests), so rewriting every function in
    // src/ produced an identical hash and the daemon skipped the analysis —
    // its entire purpose silently did nothing.
    const dir = await project();
    const before = await computeSourceFingerprint(dir);

    await fs.writeFile(path.join(dir, "src", "server.ts"), "export const port = 8080; // reescrito");
    const after = await computeSourceFingerprint(dir);

    expect(after).not.toBe(before);
  });

  test("sem mudanca nenhuma o fingerprint e estavel", async () => {
    const dir = await project();
    expect(await computeSourceFingerprint(dir)).toBe(await computeSourceFingerprint(dir));
  });

  test("adicionar e remover arquivo muda o fingerprint", async () => {
    const dir = await project();
    const before = await computeSourceFingerprint(dir);

    await fs.writeFile(path.join(dir, "src", "novo.ts"), "export {}");
    const added = await computeSourceFingerprint(dir);
    expect(added).not.toBe(before);

    await fs.unlink(path.join(dir, "src", "novo.ts"));
    expect(await computeSourceFingerprint(dir)).toBe(before);
  });

  test("mudanca em arquivo ignorado nao muda o fingerprint", async () => {
    const dir = await project();
    await fs.writeFile(path.join(dir, ".gitignore"), "*.log\n");
    const before = await computeSourceFingerprint(dir);

    await fs.writeFile(path.join(dir, "ruido.log"), "muito barulho");

    expect(await computeSourceFingerprint(dir)).toBe(before);
  });
});
