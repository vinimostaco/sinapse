import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs/promises";
import path from "node:path";
import { argsEnvVarName, cliEngineAdapter, geminiCliAdapter } from "../src/adapters/cliEngine.js";
import { tmpDir } from "./helpers.js";

const CONTEXT = { projectName: "p", projectPath: "/tmp/p", files: [], timeoutMs: 5000 };

const savedPath = process.env.PATH;
const savedArgsVar = process.env[argsEnvVarName("motor-falso")];
afterEach(() => {
  process.env.PATH = savedPath;
  if (savedArgsVar === undefined) delete process.env[argsEnvVarName("motor-falso")];
  else process.env[argsEnvVarName("motor-falso")] = savedArgsVar;
});

/**
 * Installs a fake engine executable on PATH that reports back what it received:
 * its argv, how many bytes arrived on stdin, and how many entries exist in its
 * working directory.
 */
async function installFakeEngine(name: string, body?: string): Promise<string> {
  const dir = await tmpDir(`bin-${name}`);
  const script =
    body ??
    [
      "#!/bin/sh",
      // detect() probes --version without writing to stdin, so answering it
      // before reading would-be input keeps the probe from blocking on `cat`.
      '[ "$1" = "--version" ] && { echo "motor-falso 1.2.3"; exit 0; }',
      "prompt=$(cat)",
      "entries=$(ls -A | wc -l | tr -d ' ')",
      `printf '{"summary":"ok","sections":[{"heading":"argv","body":"%s"},{"heading":"cwd_entries","body":"%s"},{"heading":"stdin_len","body":"%s"}],"links":[]}' "$*" "$entries" "\${#prompt}"`,
      "",
    ].join("\n");

  const file = path.join(dir, name);
  await fs.writeFile(file, script, { mode: 0o755 });
  process.env.PATH = `${dir}${path.delimiter}${process.env.PATH}`;
  return dir;
}

function sectionBody(result: { sections: Array<{ heading: string; body: string }> }, heading: string): string {
  return result.sections.find((s) => s.heading === heading)?.body ?? "";
}

const fakeAdapter = cliEngineAdapter({
  id: "motor-falso",
  displayName: "Motor Falso",
  binary: "motor-falso",
  configDir: ".motor-falso",
  defaultArgs: ["exec", "-"],
});

describe("cliEngineAdapter.detect", () => {
  test("binario ausente e reportado com confianca alta", async () => {
    process.env.PATH = "/nao/existe";
    const detection = await geminiCliAdapter.detect();
    expect(detection.installed).toBe(false);
    expect(detection.confidence).toBe("high");
  });

  test("binario presente nunca chega a confianca alta", async () => {
    // Um executavel no PATH nao prova que invoke() funciona, e as flags destes
    // motores nao foram validadas em ambiente real — a ordenacao do onboarding
    // depende de eles ficarem atras dos motores exercitados de ponta a ponta.
    await installFakeEngine("motor-falso");
    const detection = await fakeAdapter.detect();
    expect(detection.installed).toBe(true);
    expect(detection.confidence).not.toBe("high");
    expect(detection.notes).toContain(argsEnvVarName("motor-falso"));
  });
});

describe("cliEngineAdapter.invoke", () => {
  test("passa os argumentos default e o prompt por stdin", async () => {
    await installFakeEngine("motor-falso");
    const result = await fakeAdapter.invoke("analise este projeto", CONTEXT);

    expect(sectionBody(result, "argv")).toBe("exec -");
    // O prompt tem que chegar por stdin: acima de ~128KB argv estoura E2BIG, e
    // o conteudo fica legivel em /proc/<pid>/cmdline enquanto a chamada roda.
    expect(Number(sectionBody(result, "stdin_len"))).toBeGreaterThan(0);
  });

  test("roda em um diretorio vazio, nao dentro do projeto", async () => {
    // Sem flag de desligar ferramentas validada nestes motores, o diretorio
    // vazio e a garantia: as ferramentas de arquivo ficam ancoradas ali e nao ha
    // nada para ler. O que o modelo pode ver ja foi injetado no prompt.
    await installFakeEngine("motor-falso");
    const result = await fakeAdapter.invoke("analise", CONTEXT);
    expect(sectionBody(result, "cwd_entries")).toBe("0");
  });

  test("a env var de argumentos sobrescreve o default", async () => {
    await installFakeEngine("motor-falso");
    process.env[argsEnvVarName("motor-falso")] = "  --print   --json  ";
    const result = await fakeAdapter.invoke("analise", CONTEXT);
    expect(sectionBody(result, "argv")).toBe("--print --json");
  });

  test("env var vazia significa nenhum argumento", async () => {
    await installFakeEngine("motor-falso");
    process.env[argsEnvVarName("motor-falso")] = "";
    const result = await fakeAdapter.invoke("analise", CONTEXT);
    expect(sectionBody(result, "argv")).toBe("");
  });

  test("saida nao-JSON e rejeitada em vez de virar nota", async () => {
    await installFakeEngine("motor-falso", "#!/bin/sh\ncat > /dev/null\necho 'erro: flag desconhecida'\n");
    await expect(fakeAdapter.invoke("analise", CONTEXT)).rejects.toThrow(/interpretar a saida/);
  });

  test("codigo de saida diferente de zero propaga o stderr", async () => {
    await installFakeEngine(
      "motor-falso",
      "#!/bin/sh\ncat > /dev/null\necho 'unknown flag: --json' >&2\nexit 2\n",
    );
    await expect(fakeAdapter.invoke("analise", CONTEXT)).rejects.toThrow(/unknown flag/);
  });

  test("motor travado e morto no prazo, sem prender a fila", async () => {
    await installFakeEngine("motor-falso", "#!/bin/sh\ncat > /dev/null\nsleep 30\n");
    await expect(fakeAdapter.invoke("analise", { ...CONTEXT, timeoutMs: 300 })).rejects.toThrow(
      /nao respondeu/,
    );
  });
});
