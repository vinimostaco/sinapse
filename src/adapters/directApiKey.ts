import { buildPrompt, parseAnalysisOutput } from "./analysisOutput.js";
import { DEFAULT_TIMEOUT_MS } from "./runCli.js";
import type { AdapterDetection, AiEngineAdapter, AnalysisResult, InvokeContext } from "./types.js";

/**
 * Shape the models are asked to produce. Providers that can enforce a schema
 * server-side get this; the rest fall back to a JSON-only instruction plus
 * parseAnalysisOutput's tolerant parsing.
 */
const ANALYSIS_SCHEMA = {
  type: "object",
  properties: {
    summary: { type: "string" },
    sections: {
      type: "array",
      items: {
        type: "object",
        properties: { heading: { type: "string" }, body: { type: "string" } },
        required: ["heading", "body"],
        additionalProperties: false,
      },
    },
    links: { type: "array", items: { type: "string" } },
  },
  required: ["summary", "sections", "links"],
  additionalProperties: false,
} as const;

/** Generous enough that a thinking model has room before the answer is cut off. */
const MAX_OUTPUT_TOKENS = 16000;

interface Provider {
  id: string;
  displayName: string;
  keyEnvVar: string;
  modelEnvVar: string;
  baseUrlEnvVar: string;
  defaultModel: string;
  defaultBaseUrl: string;
  /** Drives the provider and returns the raw text to hand to parseAnalysisOutput. */
  call(params: {
    apiKey: string;
    model: string;
    baseUrl: string;
    prompt: string;
    timeoutMs: number;
  }): Promise<string>;
}

async function postJson(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  timeoutMs: number,
): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
}

async function failureDetail(res: Response): Promise<string> {
  return (await res.text().catch(() => "")).trim().slice(0, 300);
}

const anthropicProvider: Provider = {
  id: "anthropic",
  displayName: "Anthropic",
  keyEnvVar: "ANTHROPIC_API_KEY",
  modelEnvVar: "SINAPSE_ANTHROPIC_MODEL",
  baseUrlEnvVar: "ANTHROPIC_BASE_URL",
  defaultModel: "claude-opus-5",
  defaultBaseUrl: "https://api.anthropic.com",

  async call({ apiKey, model, baseUrl, prompt, timeoutMs }): Promise<string> {
    const body: Record<string, unknown> = {
      model,
      max_tokens: MAX_OUTPUT_TOKENS,
      // Structured outputs: the provider itself constrains the reply to our
      // schema, so a malformed analysis is prevented rather than merely caught.
      // parseAnalysisOutput still runs — engine output stays untrusted input.
      output_config: { format: { type: "json_schema", schema: ANALYSIS_SCHEMA } },
      messages: [{ role: "user", content: prompt }],
      // Safety classifiers can decline a request outright; letting the API rerun
      // it on the recommended fallback model keeps an unattended daemon working
      // instead of parking the note in an error state. Matters here because
      // Sinapse analyzes arbitrary source code, security tooling included.
      fallbacks: "default",
    };
    const headers: Record<string, string> = {
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "anthropic-beta": "server-side-fallback-2026-07-01",
    };

    let res = await postJson(`${baseUrl}/v1/messages`, headers, body, timeoutMs);

    // Server-side fallback is a beta; an account without it rejects the request.
    // Retry once plainly rather than making the whole adapter unusable.
    if (res.status === 400) {
      const detail = await failureDetail(res);
      if (/fallback|beta/i.test(detail)) {
        delete body.fallbacks;
        delete headers["anthropic-beta"];
        res = await postJson(`${baseUrl}/v1/messages`, headers, body, timeoutMs);
      } else {
        throw new Error(`Anthropic respondeu 400: ${detail}`);
      }
    }

    if (!res.ok) throw new Error(`Anthropic respondeu ${res.status}: ${await failureDetail(res)}`);

    const payload = (await res.json()) as {
      stop_reason?: string;
      content?: Array<{ type?: string; text?: string }>;
    };

    // A refusal is a successful HTTP 200 with empty or partial content — reading
    // content[0] blindly would turn it into a confusing parse error.
    if (payload.stop_reason === "refusal") {
      throw new Error("Anthropic recusou a analise deste projeto (classificador de seguranca).");
    }

    const text = (payload.content ?? [])
      .filter((b) => b.type === "text" && typeof b.text === "string")
      .map((b) => b.text as string)
      .join("");
    if (text.trim() === "") throw new Error("Anthropic retornou uma resposta sem texto.");
    return text;
  },
};

const openaiProvider: Provider = {
  id: "openai",
  displayName: "OpenAI",
  keyEnvVar: "OPENAI_API_KEY",
  modelEnvVar: "SINAPSE_OPENAI_MODEL",
  baseUrlEnvVar: "OPENAI_BASE_URL",
  defaultModel: "gpt-5",
  defaultBaseUrl: "https://api.openai.com",

  async call({ apiKey, model, baseUrl, prompt, timeoutMs }): Promise<string> {
    const res = await postJson(
      `${baseUrl}/v1/chat/completions`,
      { authorization: `Bearer ${apiKey}` },
      {
        model,
        response_format: { type: "json_object" },
        messages: [{ role: "user", content: prompt }],
      },
      timeoutMs,
    );
    if (!res.ok) throw new Error(`OpenAI respondeu ${res.status}: ${await failureDetail(res)}`);

    const payload = (await res.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    };
    const text = payload.choices?.[0]?.message?.content;
    if (typeof text !== "string" || text.trim() === "") {
      throw new Error("OpenAI retornou uma resposta sem conteudo.");
    }
    return text;
  },
};

const googleProvider: Provider = {
  id: "google",
  displayName: "Google Gemini",
  keyEnvVar: "GOOGLE_API_KEY",
  modelEnvVar: "SINAPSE_GOOGLE_MODEL",
  baseUrlEnvVar: "GOOGLE_BASE_URL",
  defaultModel: "gemini-2.5-pro",
  defaultBaseUrl: "https://generativelanguage.googleapis.com",

  async call({ apiKey, model, baseUrl, prompt, timeoutMs }): Promise<string> {
    // The key goes in a header, not the query string: a URL with the key in it
    // ends up in proxy and server logs.
    const res = await postJson(
      `${baseUrl}/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      { "x-goog-api-key": apiKey },
      {
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: "application/json" },
      },
      timeoutMs,
    );
    if (!res.ok) throw new Error(`Google respondeu ${res.status}: ${await failureDetail(res)}`);

    const payload = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: unknown }> } }>;
    };
    const text = (payload.candidates?.[0]?.content?.parts ?? [])
      .map((p) => p.text)
      .filter((t): t is string => typeof t === "string")
      .join("");
    if (text.trim() === "") throw new Error("Google retornou uma resposta sem conteudo.");
    return text;
  },
};

/** Priority order when several keys are present and none was chosen explicitly. */
const PROVIDERS: Provider[] = [anthropicProvider, openaiProvider, googleProvider];

export function availableProviders(env: NodeJS.ProcessEnv = process.env): Provider[] {
  return PROVIDERS.filter((p) => !!env[p.keyEnvVar]?.trim());
}

/**
 * Which provider to use. SINAPSE_API_PROVIDER wins; otherwise the first
 * available in priority order — plan.md wants the user asked when several keys
 * exist, and that variable is how the answer is recorded without Sinapse ever
 * writing a key or a provider choice to disk.
 */
export function selectProvider(env: NodeJS.ProcessEnv = process.env): Provider {
  const available = availableProviders(env);
  if (available.length === 0) {
    throw new Error(
      `Nenhuma API key encontrada. Defina uma de: ${PROVIDERS.map((p) => p.keyEnvVar).join(", ")}.`,
    );
  }

  const requested = env.SINAPSE_API_PROVIDER?.trim().toLowerCase();
  if (!requested) return available[0];

  const chosen = available.find((p) => p.id === requested);
  if (!chosen) {
    throw new Error(
      `SINAPSE_API_PROVIDER='${requested}' nao corresponde a nenhum provedor com key definida (${available
        .map((p) => p.id)
        .join(", ")}).`,
    );
  }
  return chosen;
}

export const directApiKeyAdapter: AiEngineAdapter = {
  id: "direct-api-key",
  displayName: "API key direta (fallback)",

  async detect(): Promise<AdapterDetection> {
    const available = availableProviders();
    if (available.length === 0) {
      return {
        installed: false,
        confidence: "high",
        canIncurCost: true,
        notes: `Nenhuma env var de API key encontrada (${PROVIDERS.map((p) => p.keyEnvVar).join(" / ")}).`,
      };
    }

    let selected: Provider | null = null;
    let selectionError: string | null = null;
    try {
      selected = selectProvider();
    } catch (err) {
      selectionError = err instanceof Error ? err.message : String(err);
    }

    const ambiguity =
      available.length > 1 && !process.env.SINAPSE_API_PROVIDER
        ? ` Varias keys presentes (${available.map((p) => p.id).join(", ")}) — defina SINAPSE_API_PROVIDER para escolher.`
        : "";

    return {
      installed: true,
      authStatus: "authenticated",
      // The key exists; whether it is valid, funded, or entitled to the model is
      // only knowable by spending a call, which detect() must not do.
      confidence: "medium",
      canIncurCost: true,
      notes: selectionError
        ? selectionError
        : `Usara ${selected!.displayName} com o modelo '${modelFor(selected!)}' (ajuste com ${selected!.modelEnvVar}).` +
          " A key e lida da env var no momento da chamada e nunca gravada em disco." +
          ambiguity,
    };
  },

  async invoke(promptSpec: string, context: InvokeContext): Promise<AnalysisResult> {
    const provider = selectProvider();
    const apiKey = process.env[provider.keyEnvVar]!.trim();
    const baseUrl = (process.env[provider.baseUrlEnvVar]?.trim() || provider.defaultBaseUrl).replace(
      /\/+$/,
      "",
    );

    const text = await provider.call({
      apiKey,
      model: modelFor(provider),
      baseUrl,
      prompt: buildPrompt(promptSpec, context),
      timeoutMs: context.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    });

    return parseAnalysisOutput(text);
  },
};

function modelFor(provider: Provider, env: NodeJS.ProcessEnv = process.env): string {
  return env[provider.modelEnvVar]?.trim() || provider.defaultModel;
}
