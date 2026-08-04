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

  test("le a remote url de origin quando o projeto tem .git", async () => {
    const { discoverProjects } = await import("../src/core/scanner.js");
    const fsp = await import("node:fs/promises");
    const nodePath = await import("node:path");

    const withRemote = await tmpDir("git-com-remote");
    await fsp.writeFile(nodePath.join(withRemote, "package.json"), '{"name":"com-remote"}');
    await fsp.mkdir(nodePath.join(withRemote, ".git"));
    await fsp.writeFile(
      nodePath.join(withRemote, ".git", "config"),
      '[core]\n\trepositoryformatversion = 0\n[remote "origin"]\n\turl = git@github.com:user/com-remote.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n',
    );

    const semRemote = await tmpDir("git-sem-remote");
    await fsp.writeFile(nodePath.join(semRemote, "package.json"), '{"name":"sem-remote"}');
    await fsp.mkdir(nodePath.join(semRemote, ".git"));

    const semGit = await tmpDir("sem-git");
    await fsp.writeFile(nodePath.join(semGit, "package.json"), '{"name":"sem-git"}');

    const found = await discoverProjects([withRemote, semRemote, semGit]);

    expect(found.find((p) => p.name === "com-remote")?.remoteUrl).toBe(
      "git@github.com:user/com-remote.git",
    );
    expect(found.find((p) => p.name === "sem-remote")?.remoteUrl).toBeNull();
    expect(found.find((p) => p.name === "sem-git")?.remoteUrl).toBeNull();
  });

  test("nome vem da remote url, nao do package.json, quando eles divergem", async () => {
    const { discoverProjects } = await import("../src/core/scanner.js");
    const fsp = await import("node:fs/promises");
    const nodePath = await import("node:path");

    const dir = await tmpDir("ads-propostas");
    // Pacote real da eletromidia: package.json tem "name":"eletro" mas o repo
    // no GitHub (e a pasta local) se chama "ads-propostas" — o nome exibido
    // precisa ser o do repo, nao esse valor generico interno.
    await fsp.writeFile(nodePath.join(dir, "package.json"), '{"name":"eletro"}');
    await fsp.mkdir(nodePath.join(dir, ".git"));
    await fsp.writeFile(
      nodePath.join(dir, ".git", "config"),
      '[remote "origin"]\n\turl = https://github.com/eletromidia/ads-propostas.git\n',
    );

    const found = await discoverProjects([dir]);

    expect(found[0]?.name).toBe("ads-propostas");
  });

  test("marcador sem remote nao interrompe a busca por repos reais mais fundo", async () => {
    // Regression: um package.json perdido direto na raiz do scan (ex: $HOME)
    // fazia a busca parar ali mesmo, escondendo todo repo de verdade abaixo.
    const { discoverProjects } = await import("../src/core/scanner.js");
    const fsp = await import("node:fs/promises");
    const nodePath = await import("node:path");

    const root = await tmpDir("home-com-lixo");
    await fsp.writeFile(nodePath.join(root, "package.json"), '{"dependencies":{}}');

    const realRepo = nodePath.join(root, "projetos", "meu-repo");
    await fsp.mkdir(realRepo, { recursive: true });
    await fsp.mkdir(nodePath.join(realRepo, ".git"));
    await fsp.writeFile(
      nodePath.join(realRepo, ".git", "config"),
      '[remote "origin"]\n\turl = https://github.com/user/meu-repo.git\n',
    );

    const found = await discoverProjects([root]);

    expect(found.some((p) => p.name === "meu-repo" && p.remoteUrl)).toBe(true);
  });

  test("worktree vinculado nao vira projeto separado nem e descido", async () => {
    // Uma linked worktree tem ".git" como ARQUIVO (nao pasta) com
    // "gitdir: <caminho>" apontando pro checkout principal — mesmo codigo do
    // projeto ja descoberto, nao um projeto a mais. Confirma que nem ela nem
    // um marcador aninhado dentro dela aparecem no resultado.
    const { discoverProjects } = await import("../src/core/scanner.js");
    const fsp = await import("node:fs/promises");
    const nodePath = await import("node:path");

    const root = await tmpDir("worktree-root");
    const main = nodePath.join(root, "principal");
    await fsp.mkdir(nodePath.join(main, ".git"), { recursive: true });
    await fsp.writeFile(
      nodePath.join(main, ".git", "config"),
      '[remote "origin"]\n\turl = git@github.com:user/principal.git\n',
    );
    await fsp.writeFile(nodePath.join(main, "package.json"), '{"name":"principal"}');

    const worktree = nodePath.join(root, "worktree-linked");
    await fsp.mkdir(worktree, { recursive: true });
    await fsp.writeFile(nodePath.join(worktree, ".git"), `gitdir: ${main}/.git/worktrees/linked\n`);
    // Marcador aninhado dentro da worktree nao deve ser alcancado.
    await fsp.mkdir(nodePath.join(worktree, "pacote-aninhado"));
    await fsp.writeFile(
      nodePath.join(worktree, "pacote-aninhado", "package.json"),
      '{"name":"nao-deveria-aparecer"}',
    );

    const found = await discoverProjects([root]);

    expect(found.some((p) => p.name === "principal")).toBe(true);
    expect(found.some((p) => p.name === "nao-deveria-aparecer")).toBe(false);
    expect(found.length).toBe(1);
  });
});

describe("linked git worktrees", () => {
  /**
   * Builds a project with N linked worktrees checked out inside it, registered
   * the way git does: `.git/worktrees/<nome>/gitdir` pointing at the worktree's
   * own `.git` file.
   */
  async function projectWithWorktrees(names: string[], where = ".claude/worktrees") {
    const fsp = await import("node:fs/promises");
    const nodePath = await import("node:path");
    const root = await tmpDir("wt-ignore");

    await fsp.mkdir(nodePath.join(root, ".git", "worktrees"), { recursive: true });
    await fsp.writeFile(nodePath.join(root, "package.json"), '{"name":"principal"}');
    await fsp.mkdir(nodePath.join(root, "src"), { recursive: true });

    for (const name of names) {
      const dir = nodePath.join(root, where, name);
      await fsp.mkdir(nodePath.join(dir, "src"), { recursive: true });
      await fsp.writeFile(nodePath.join(dir, ".git"), `gitdir: ${root}/.git/worktrees/${name}\n`);
      await fsp.mkdir(nodePath.join(root, ".git", "worktrees", name), { recursive: true });
      await fsp.writeFile(
        nodePath.join(root, ".git", "worktrees", name, "gitdir"),
        `${dir}/.git\n`,
      );
    }

    const { createIgnoreMatcher } = await import("../src/core/ignore.js");
    const matcher = await createIgnoreMatcher(root);
    return {
      root,
      ignored: (rel: string, isDir = false) => matcher(nodePath.join(root, rel), isDir),
    };
  }

  test("a worktree e tudo dentro dela sao ignorados", async () => {
    // Uma worktree e outro checkout do MESMO repositorio: descer nela analisa o
    // codigo de novo, uma vez por worktree. Num repo com 42 delas isso encheu
    // todos os slots de modulo com duplicatas e deixou o src/ real de fora.
    const { ignored } = await projectWithWorktrees(["feature-a"]);

    expect(ignored(".claude/worktrees/feature-a", true)).toBe(true);
    expect(ignored(".claude/worktrees/feature-a/src/app.ts")).toBe(true);
  });

  test("o codigo do checkout principal continua visivel", async () => {
    const { ignored } = await projectWithWorktrees(["feature-a"]);

    expect(ignored("src/app.ts")).toBe(false);
    expect(ignored("package.json")).toBe(false);
  });

  test("irmao com nome parecido nao e varrido junto", async () => {
    // Comparado por segmento de caminho, nao por prefixo de string: senao
    // `worktrees/feature-a-antigo` cairia junto com `worktrees/feature-a`.
    const { ignored } = await projectWithWorktrees(["feature-a"]);

    expect(ignored(".claude/worktrees/feature-a-antigo/src/app.ts")).toBe(false);
  });

  test("worktree fora do projeto nao afeta nada", async () => {
    // O caso comum: `git worktree add ../outra-pasta`. O caminho relativo sai
    // do projeto e nao pode virar uma regra que ignora coisa de dentro.
    const { ignored } = await projectWithWorktrees(["fora"], "../vizinho");

    expect(ignored("src/app.ts")).toBe(false);
    expect(ignored("package.json")).toBe(false);
  });

  test("projeto sem worktree nenhuma segue normal", async () => {
    const { ignored } = await projectWithWorktrees([]);
    expect(ignored("src/app.ts")).toBe(false);
  });
});
