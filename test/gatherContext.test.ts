import { describe, expect, test } from "bun:test";
import fs from "node:fs/promises";
import path from "node:path";
import { gatherProjectContext } from "../src/core/gatherContext.js";
import { tmpDir } from "./helpers.js";

describe("gatherProjectContext", () => {
  test("nao envia a IA nomes de arquivos ignorados pelo .gitignore", async () => {
    // Regression: the directory tree goes verbatim to a third-party AI, and it
    // used to list gitignored paths — filenames alone can disclose plenty.
    const proj = await tmpDir("ctx");
    await fs.writeFile(path.join(proj, "package.json"), '{"name":"x"}');
    await fs.writeFile(path.join(proj, ".gitignore"), "segredos/\n");
    await fs.mkdir(path.join(proj, "segredos"));
    await fs.writeFile(path.join(proj, "segredos", "prod-key.pem"), "SECRETO");

    const ctx = await gatherProjectContext(proj);

    expect(ctx.tree).not.toContain("prod-key");
    expect(ctx.tree).not.toContain("segredos");
    expect(ctx.tree).toContain("package.json");
  });

  test("nunca envia .env nem seu conteudo", async () => {
    const proj = await tmpDir("ctx-env");
    await fs.writeFile(path.join(proj, "package.json"), '{"name":"x"}');
    await fs.writeFile(path.join(proj, ".env"), "API_KEY=supersecreto");

    const ctx = await gatherProjectContext(proj);

    expect(ctx.tree).not.toContain(".env");
    expect(ctx.files.some((f) => f.path === ".env")).toBe(false);
    expect(JSON.stringify(ctx)).not.toContain("supersecreto");
  });

  test("le arquivos de manifesto e README da raiz", async () => {
    const proj = await tmpDir("ctx-root");
    await fs.writeFile(path.join(proj, "package.json"), '{"name":"x"}');
    await fs.writeFile(path.join(proj, "README.md"), "# Projeto");
    await fs.mkdir(path.join(proj, "src"));
    await fs.writeFile(path.join(proj, "src", "index.ts"), "export {}");

    const ctx = await gatherProjectContext(proj);

    expect(ctx.files.map((f) => f.path).sort()).toEqual(["README.md", "package.json"]);
    expect(ctx.tree).toContain("src/");
  });
});
