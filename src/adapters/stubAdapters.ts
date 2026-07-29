import os from "node:os";
import path from "node:path";
import { binaryOnPath, execFileAsync, pathExists } from "./cliProbe.js";
import type { AdapterDetection, AiEngineAdapter, AnalysisResult, InvokeContext } from "./types.js";

function notImplemented(displayName: string): Promise<AnalysisResult> {
  return Promise.reject(
    new Error(`${displayName}: invoke() ainda nao implementado (planejado para a Fase 3).`),
  );
}

/**
 * Detect-only adapter for a CLI-based engine not yet wired up to invoke().
 * Phase 1 only ships a working ClaudeCodeAdapter; these exist so onboarding
 * can already show the user what's installed on their machine.
 */
function cliDetectOnlyAdapter(opts: {
  id: string;
  displayName: string;
  binary: string;
  configDir?: string;
}): AiEngineAdapter {
  return {
    id: opts.id,
    displayName: opts.displayName,
    async detect(): Promise<AdapterDetection> {
      const configDir = opts.configDir ? path.join(os.homedir(), opts.configDir) : null;
      const [hasConfigDir, binPath] = await Promise.all([
        configDir ? pathExists(configDir) : Promise.resolve(false),
        binaryOnPath(opts.binary),
      ]);

      if (!binPath) {
        return {
          installed: false,
          confidence: "high",
          canIncurCost: false,
          notes: `Binario '${opts.binary}' nao encontrado no PATH.`,
        };
      }

      return {
        installed: true,
        authStatus: hasConfigDir ? "authenticated" : "unknown",
        confidence: hasConfigDir ? "high" : "medium",
        canIncurCost: true,
        notes: `Detectado, mas o adapter de ${opts.displayName} ainda nao suporta invoke() nesta versao.`,
      };
    },
    invoke: () => notImplemented(opts.displayName),
  };
}

export const geminiCliAdapter = cliDetectOnlyAdapter({
  id: "gemini-cli",
  displayName: "Gemini CLI",
  binary: "gemini",
  configDir: ".gemini",
});

export const codexAdapter = cliDetectOnlyAdapter({
  id: "codex",
  displayName: "Codex CLI",
  binary: "codex",
  configDir: ".codex",
});

export const ollamaAdapter: AiEngineAdapter = {
  id: "ollama",
  displayName: "Ollama (local)",
  async detect(): Promise<AdapterDetection> {
    const binPath = await binaryOnPath("ollama");
    if (!binPath) {
      return {
        installed: false,
        confidence: "high",
        canIncurCost: false,
        notes: "Binario 'ollama' nao encontrado no PATH.",
      };
    }

    try {
      const res = await fetch("http://localhost:11434/api/tags", { signal: AbortSignal.timeout(1000) });
      if (!res.ok) throw new Error(String(res.status));
      return {
        installed: true,
        confidence: "high",
        canIncurCost: false,
        authStatus: "authenticated",
        notes: "Servidor local do Ollama respondendo — unica opcao totalmente local, sem envio de codigo a terceiros.",
      };
    } catch {
      return {
        installed: true,
        confidence: "low",
        canIncurCost: false,
        notes: "Binario 'ollama' encontrado, mas o servidor local (porta 11434) nao respondeu.",
      };
    }
  },
  invoke: () => notImplemented("Ollama"),
};

export const githubCopilotCliAdapter: AiEngineAdapter = {
  id: "github-copilot-cli",
  displayName: "GitHub Copilot CLI",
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

    try {
      const { stdout } = await execFileAsync(ghPath, ["extension", "list"]);
      const hasCopilot = stdout.toLowerCase().includes("copilot");
      return {
        installed: hasCopilot,
        confidence: hasCopilot ? "medium" : "high",
        canIncurCost: true,
        notes: hasCopilot
          ? "Extensao 'gh copilot' detectada; adapter ainda nao suporta invoke() nesta versao."
          : "'gh' encontrado, mas a extensao 'copilot' nao esta instalada.",
      };
    } catch {
      return {
        installed: false,
        confidence: "medium",
        canIncurCost: false,
        notes: "Nao foi possivel listar extensoes do 'gh'.",
      };
    }
  },
  invoke: () => notImplemented("GitHub Copilot CLI"),
};

const DIRECT_API_KEY_ENV_VARS = ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GOOGLE_API_KEY"] as const;

export const directApiKeyAdapter: AiEngineAdapter = {
  id: "direct-api-key",
  displayName: "API key direta (fallback)",
  async detect(): Promise<AdapterDetection> {
    const present = DIRECT_API_KEY_ENV_VARS.filter((name) => !!process.env[name]);
    if (present.length === 0) {
      return {
        installed: false,
        confidence: "high",
        canIncurCost: true,
        notes: "Nenhuma env var de API key encontrada (ANTHROPIC_API_KEY / OPENAI_API_KEY / GOOGLE_API_KEY).",
      };
    }
    return {
      installed: true,
      confidence: "medium",
      canIncurCost: true,
      authStatus: "authenticated",
      notes: `Env var(s) encontrada(s): ${present.join(", ")}. Chamada direta a provedor ainda nao implementada nesta versao.`,
    };
  },
  invoke: () => notImplemented("API key direta"),
};
