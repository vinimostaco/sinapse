import os from "node:os";
import path from "node:path";
import { buildPrompt, parseAnalysisOutput } from "./analysisOutput.js";
import { binaryOnPath, execFileAsync, pathExists } from "./cliProbe.js";
import { DEFAULT_TIMEOUT_MS, runCli, withEmptyCwd } from "./runCli.js";
import type { AdapterDetection, AiEngineAdapter, AnalysisResult, InvokeContext } from "./types.js";

export interface CliEngineSpec {
  id: string;
  displayName: string;
  /** Executable to look for on PATH. */
  binary: string;
  /** Directory under $HOME that indicates the CLI has been configured/logged in. */
  configDir?: string;
  /**
   * Arguments that put this CLI in non-interactive mode. The prompt always goes
   * over stdin, never in here — see runCli().
   */
  defaultArgs: string[];
  /**
   * Whether `defaultArgs` was checked against the real CLI rather than inferred
   * from documentation. Only changes what detect() tells the user — a wrong
   * flag is still fixable through the args override either way.
   */
  argsValidated?: boolean;
  /** Extra sentence for detect()'s notes, when this engine has a caveat of its own. */
  extraNotes?: string;
}

/**
 * Environment variable that overrides `defaultArgs` for one engine, e.g.
 * SINAPSE_GEMINI_CLI_ARGS. Split on whitespace into an argument array — this
 * never reaches a shell (constitution principle 5), so no quoting or expansion
 * is performed or implied.
 *
 * This exists because these CLIs' non-interactive flags could not be validated
 * on the development machine (none of them are installed — see research.md).
 * The defaults below are best-effort; the override is how a user on a machine
 * that *does* have the CLI fixes a wrong flag without waiting for a release.
 */
export function argsEnvVarName(id: string): string {
  return `SINAPSE_${id.toUpperCase().replace(/-/g, "_")}_ARGS`;
}

function resolveArgs(spec: CliEngineSpec, env: NodeJS.ProcessEnv = process.env): string[] {
  const override = env[argsEnvVarName(spec.id)];
  if (override === undefined) return spec.defaultArgs;
  const parsed = override.trim().split(/\s+/).filter((a) => a !== "");
  // An explicitly empty override means "no arguments at all", which is a
  // legitimate choice — distinct from the variable being unset.
  return parsed;
}

export function cliEngineAdapter(spec: CliEngineSpec): AiEngineAdapter {
  return {
    id: spec.id,
    displayName: spec.displayName,

    async detect(): Promise<AdapterDetection> {
      const configDir = spec.configDir ? path.join(os.homedir(), spec.configDir) : null;
      const [hasConfigDir, binPath] = await Promise.all([
        configDir ? pathExists(configDir) : Promise.resolve(false),
        binaryOnPath(spec.binary),
      ]);

      if (!binPath) {
        return {
          installed: false,
          confidence: "high",
          canIncurCost: false,
          notes: `Binario '${spec.binary}' nao encontrado no PATH.`,
        };
      }

      let version: string | undefined;
      try {
        const { stdout } = await execFileAsync(binPath, ["--version"]);
        version = stdout.trim().split(/\r?\n/)[0];
      } catch {
        // Resolved but --version failed — still installed, just less certain.
      }

      const notes = [
        hasConfigDir
          ? `Detectado com ${spec.configDir} configurado.`
          : `Detectado, mas ${spec.configDir ?? "o diretorio de configuracao"} nao existe — pode nao estar autenticado.`,
        spec.argsValidated
          ? `Ajuste os argumentos com ${argsEnvVarName(spec.id)} se uma versao futura mudar as flags.`
          : `Invocacao nao-interativa ainda nao validada em ambiente real; ajuste com ${argsEnvVarName(spec.id)} se os argumentos estiverem errados.`,
        spec.extraNotes,
      ].filter((n): n is string => !!n);

      return {
        installed: true,
        version,
        authStatus: hasConfigDir ? "authenticated" : "unknown",
        // Never "high": a binary on PATH is not proof that invoke() works, and
        // the flags below are unvalidated. detectAllAdapters() sorts by this,
        // so Claude Code stays ahead of these in the onboarding picker.
        confidence: hasConfigDir ? "medium" : "low",
        canIncurCost: true,
        notes: notes.join(" "),
      };
    },

    async invoke(promptSpec: string, context: InvokeContext): Promise<AnalysisResult> {
      const binPath = (await binaryOnPath(spec.binary)) ?? spec.binary;
      const prompt = buildPrompt(promptSpec, context);

      // Unlike Claude Code, none of these have a tool-disabling flag we have
      // verified, so the empty working directory is the guarantee: their file
      // tools are rooted there and it holds nothing. Sinapse already inlined
      // everything the model should see into the prompt.
      const stdout = await withEmptyCwd((cwd) =>
        runCli(binPath, resolveArgs(spec), prompt, {
          cwd,
          timeoutMs: context.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        }),
      );

      return parseAnalysisOutput(stdout);
    },
  };
}

export const geminiCliAdapter = cliEngineAdapter({
  id: "gemini-cli",
  displayName: "Gemini CLI",
  binary: "gemini",
  configDir: ".gemini",
  // Verified against gemini 0.33.0: the CLI defaults to *interactive* mode and
  // only goes headless when -p is present — piping to stdin is not enough on its
  // own. -p takes an empty string and its own help states the prompt is
  // "appended to input on stdin", so the real prompt still travels over stdin
  // and argv stays tiny. -o json makes it emit a parseable envelope.
  defaultArgs: ["-p", "", "-o", "json"],
  argsValidated: true,
  extraNotes:
    "Modo headless verificado nesta versao; a resposta de sucesso em si nao pode ser exercitada sem GEMINI_API_KEY.",
});

export const codexAdapter = cliEngineAdapter({
  id: "codex",
  displayName: "Codex CLI",
  binary: "codex",
  configDir: ".codex",
  // `codex exec` is the documented non-interactive subcommand; "-" makes it
  // take the prompt from stdin instead of argv.
  defaultArgs: ["exec", "-"],
});

export const githubCopilotCliAdapter: AiEngineAdapter = (() => {
  const base = cliEngineAdapter({
    id: "github-copilot-cli",
    displayName: "GitHub Copilot CLI",
    binary: "gh",
    defaultArgs: ["copilot", "-p", "-"],
  });

  return {
    ...base,
    // `gh` being present proves nothing — the copilot extension is what this
    // adapter actually drives, and it is installed separately.
    async detect(): Promise<AdapterDetection> {
      const ghPath = await binaryOnPath("gh");
      if (!ghPath) {
        return {
          installed: false,
          confidence: "high",
          canIncurCost: false,
          notes: "Binario 'gh' nao encontrado no PATH.",
        };
      }

      let hasCopilot: boolean;
      try {
        const { stdout } = await execFileAsync(ghPath, ["extension", "list"]);
        hasCopilot = stdout.toLowerCase().includes("copilot");
      } catch {
        return {
          installed: false,
          confidence: "medium",
          canIncurCost: false,
          notes: "Nao foi possivel listar extensoes do 'gh'.",
        };
      }

      if (!hasCopilot) {
        return {
          installed: false,
          confidence: "high",
          canIncurCost: false,
          notes: "'gh' encontrado, mas a extensao 'copilot' nao esta instalada (`gh extension install github/gh-copilot`).",
        };
      }

      return {
        installed: true,
        authStatus: "unknown",
        confidence: "low",
        canIncurCost: true,
        notes:
          "Extensao 'gh copilot' detectada. Invocacao nao-interativa ainda nao validada em ambiente real; " +
          `ajuste com ${argsEnvVarName("github-copilot-cli")} se os argumentos estiverem errados.`,
      };
    },
  };
})();
