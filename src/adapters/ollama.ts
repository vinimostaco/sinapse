import { buildPrompt, parseAnalysisOutput } from "./analysisOutput.js";
import { binaryOnPath } from "./cliProbe.js";
import { DEFAULT_TIMEOUT_MS } from "./runCli.js";
import type { AdapterDetection, AiEngineAdapter, AnalysisResult, InvokeContext } from "./types.js";

const DEFAULT_HOST = "http://127.0.0.1:11434";
/** Detection must not stall onboarding if nothing is listening on the port. */
const PROBE_TIMEOUT_MS = 1000;

/**
 * Honors OLLAMA_HOST, the variable Ollama's own CLI uses, so a server on
 * another port or machine works without Sinapse inventing its own setting.
 * That variable is conventionally written bare ("localhost:11434"), which is
 * not a valid URL — normalize it instead of failing on it.
 */
export function ollamaBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.OLLAMA_HOST?.trim();
  if (!raw) return DEFAULT_HOST;
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
  return withScheme.replace(/\/+$/, "");
}

async function listModels(baseUrl: string, timeoutMs: number): Promise<string[]> {
  const res = await fetch(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`servidor Ollama respondeu ${res.status}`);
  const body = (await res.json()) as { models?: Array<{ name?: unknown }> };
  return Array.isArray(body.models)
    ? body.models.map((m) => m.name).filter((n): n is string => typeof n === "string")
    : [];
}

/**
 * Picks which local model to drive: SINAPSE_OLLAMA_MODEL when set, otherwise
 * the first model the server reports. Choosing implicitly beats refusing to
 * run — a machine with exactly one pulled model is the common case, and the
 * chosen name is echoed in the error when a call fails.
 */
async function resolveModel(baseUrl: string, timeoutMs: number): Promise<string> {
  const configured = process.env.SINAPSE_OLLAMA_MODEL?.trim();
  if (configured) return configured;

  const models = await listModels(baseUrl, timeoutMs);
  if (models.length === 0) {
    throw new Error(
      "Nenhum modelo disponivel no Ollama. Rode `ollama pull <modelo>` ou defina SINAPSE_OLLAMA_MODEL.",
    );
  }
  return models[0];
}

/** Exported for tests: the response envelope is what has to survive a bad reply. */
export function extractChatContent(body: unknown): string {
  if (!body || typeof body !== "object") {
    throw new Error("Resposta do Ollama nao e um objeto JSON.");
  }
  const message = (body as { message?: unknown }).message;
  const content =
    message && typeof message === "object" ? (message as { content?: unknown }).content : undefined;
  if (typeof content !== "string" || content.trim() === "") {
    throw new Error("Resposta do Ollama nao trouxe conteudo.");
  }
  return content;
}

export const ollamaAdapter: AiEngineAdapter = {
  id: "ollama",
  displayName: "Ollama (local)",

  async detect(): Promise<AdapterDetection> {
    const baseUrl = ollamaBaseUrl();
    const binPath = await binaryOnPath("ollama");

    let models: string[] | null = null;
    try {
      models = await listModels(baseUrl, PROBE_TIMEOUT_MS);
    } catch {
      models = null;
    }

    // A reachable server is what matters, not the binary: OLLAMA_HOST may point
    // at another machine, where no local `ollama` executable exists at all.
    if (models === null) {
      return {
        installed: false,
        confidence: "high",
        canIncurCost: false,
        notes: binPath
          ? `Binario 'ollama' encontrado, mas o servidor em ${baseUrl} nao respondeu. Rode \`ollama serve\`.`
          : `Nenhum servidor Ollama respondendo em ${baseUrl}.`,
      };
    }

    if (models.length === 0) {
      return {
        installed: true,
        authStatus: "authenticated",
        confidence: "low",
        canIncurCost: false,
        notes: "Servidor Ollama respondendo, mas sem nenhum modelo baixado. Rode `ollama pull <modelo>`.",
      };
    }

    return {
      installed: true,
      authStatus: "authenticated",
      confidence: "high",
      canIncurCost: false,
      notes:
        `Servidor respondendo com ${models.length} modelo(s); usara '${models[0]}' salvo SINAPSE_OLLAMA_MODEL. ` +
        "Unica opcao 100% local — nenhum codigo sai da maquina, e sem ferramentas para o modelo acionar.",
    };
  },

  async invoke(promptSpec: string, context: InvokeContext): Promise<AnalysisResult> {
    const baseUrl = ollamaBaseUrl();
    const timeoutMs = context.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const model = await resolveModel(baseUrl, PROBE_TIMEOUT_MS);

    // No tool surface exists here at all: this is a plain completion endpoint,
    // so the "engine decides what it may read" problem the CLI adapters have to
    // defend against simply cannot arise. `format: "json"` makes the server
    // constrain decoding to valid JSON, which is exactly our output contract.
    const res = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model,
        stream: false,
        format: "json",
        messages: [{ role: "user", content: buildPrompt(promptSpec, context) }],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) {
      const detail = (await res.text().catch(() => "")).trim().slice(0, 300);
      throw new Error(`Ollama respondeu ${res.status} para o modelo '${model}': ${detail}`);
    }

    return parseAnalysisOutput(extractChatContent(await res.json()));
  },
};
