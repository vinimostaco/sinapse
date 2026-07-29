import { describe, expect, test } from "bun:test";
import fs from "node:fs/promises";
import path from "node:path";
import { createIgnoreMatcher } from "../src/core/ignore.js";
import { needsPolling } from "../src/daemon/watcher.js";
import { tmpDir } from "./helpers.js";

async function matcherFor(gitignore: string, sinapseignore = ""): Promise<{
  root: string;
  ignored: (rel: string, isDir?: boolean) => boolean;
}> {
  const root = await tmpDir("ignore");
  await fs.writeFile(path.join(root, ".gitignore"), gitignore);
  if (sinapseignore) await fs.writeFile(path.join(root, ".sinapseignore"), sinapseignore);
  const match = await createIgnoreMatcher(root);
  return { root, ignored: (rel, isDir = false) => match(path.join(root, rel), isDir) };
}

describe("ignore matcher", () => {
  test("glob de extensao vale em qualquer profundidade", async () => {
    const { ignored } = await matcherFor("*.log\n");
    expect(ignored("app.log")).toBe(true);
    expect(ignored("nested/deep/app.log")).toBe(true);
    expect(ignored("src/index.ts")).toBe(false);
  });

  test("regra de diretorio ignora a pasta e o conteudo", async () => {
    const { ignored } = await matcherFor("build/\n");
    expect(ignored("build", true)).toBe(true);
    expect(ignored("build/out.js")).toBe(true);
  });

  test("padrao ancorado so vale na raiz", async () => {
    const { ignored } = await matcherFor("/only-root.txt\n");
    expect(ignored("only-root.txt")).toBe(true);
    expect(ignored("sub/only-root.txt")).toBe(false);
  });

  test("negacao resgata um arquivo", async () => {
    const { ignored } = await matcherFor("*.log\n!keep.log\n");
    expect(ignored("app.log")).toBe(true);
    expect(ignored("keep.log")).toBe(false);
  });

  test("globstar cobre subarvore inteira", async () => {
    const { ignored } = await matcherFor("secrets/**\n");
    expect(ignored("secrets/prod/key.pem")).toBe(true);
  });

  test("comentarios e linhas vazias sao ignorados como regra", async () => {
    const { ignored } = await matcherFor("# comentario\n\n*.tmp\n");
    expect(ignored("comentario")).toBe(false);
    expect(ignored("x.tmp")).toBe(true);
  });

  test(".sinapseignore complementa o .gitignore", async () => {
    const { ignored } = await matcherFor("*.log\n", "docs/rascunho/\n");
    expect(ignored("docs/rascunho/x.md")).toBe(true);
  });

  test("defaults cobrem node_modules e dotfiles mesmo sem regra", async () => {
    const { ignored } = await matcherFor("");
    expect(ignored("node_modules/react/index.js")).toBe(true);
    expect(ignored(".git/config")).toBe(true);
  });
});

describe("needsPolling", () => {
  test("paths montados do Windows exigem polling no WSL", () => {
    expect(needsPolling("/mnt/c/Users/x/proj")).toBe(true);
  });

  test("paths linux nativos usam inotify", () => {
    expect(needsPolling("/home/zed/proj")).toBe(false);
  });
});

describe("descoberta de projetos", () => {
  test("encontra projeto atras de symlink de diretorio sem entrar em loop", async () => {
    // Regression: Dirent reports a symlink as not-a-directory, so the common
    // `~/code/work -> /mnt/d/work` layout yielded zero projects.
    const { discoverProjects } = await import("../src/core/scanner.js");
    const fsp = await import("node:fs/promises");
    const nodePath = await import("node:path");

    const root = await tmpDir("symlink-root");
    const real = await tmpDir("symlink-real");
    await fsp.writeFile(nodePath.join(real, "package.json"), '{"name":"alvo"}');
    await fsp.symlink(real, nodePath.join(root, "atalho"));
    // ciclo: link apontando para a propria raiz
    await fsp.symlink(root, nodePath.join(root, "ciclo"));

    const found = await discoverProjects([root]);

    expect(found.some((p) => p.name === "alvo")).toBe(true);
  });
});
