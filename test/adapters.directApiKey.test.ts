import { afterEach, describe, expect, test } from "bun:test";
import { availableProviders, directApiKeyAdapter, selectProvider } from "../src/adapters/directApiKey.js";

const CONTEXT = { projectName: "p", projectPath: "/tmp/p", files: [], timeoutMs: 5000 };

const KEYS = [
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "GOOGLE_API_KEY",
  "SINAPSE_API_PROVIDER",
  "SINAPSE_ANTHROPIC_MODEL",
  "ANTHROPIC_BASE_URL",
  "OPENAI_BASE_URL",
  "GOOGLE_BASE_URL",
];
const savedEnv = { ...process.env };
afterEach(() => {
  for (const key of KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

/** Stands in for a provider's HTTP API; records the request the adapter built. */
function fakeProvider(respond: (path: string, body: any, req: Request) => Response) {
  const seen: Array<{ path: string; body: any; headers: Headers }> = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const body = await req.json().catch(() => null);
      seen.push({ path: url.pathname, body, headers: req.headers });
      return respond(url.pathname, body, req);
    },
  });
  return { server, seen };
}

describe("selecao de provedor", () => {
  test("sem nenhuma key, o adapter se declara indisponivel", async () => {
    for (const k of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GOOGLE_API_KEY"]) delete process.env[k];
    const detection = await directApiKeyAdapter.detect();
    expect(detection.installed).toBe(false);
    expect(() => selectProvider({})).toThrow(/Nenhuma API key/);
  });

  test("com varias keys, usa a ordem de prioridade e avisa da ambiguidade", async () => {
    const env = { ANTHROPIC_API_KEY: "a", OPENAI_API_KEY: "b" };
    expect(availableProviders(env).map((p) => p.id)).toEqual(["anthropic", "openai"]);
    expect(selectProvider(env).id).toBe("anthropic");

    process.env.ANTHROPIC_API_KEY = "a";
    process.env.OPENAI_API_KEY = "b";
    delete process.env.GOOGLE_API_KEY;
    delete process.env.SINAPSE_API_PROVIDER;
    const detection = await directApiKeyAdapter.detect();
    expect(detection.notes).toContain("SINAPSE_API_PROVIDER");
  });

  test("SINAPSE_API_PROVIDER escolhe explicitamente", () => {
    expect(selectProvider({ ANTHROPIC_API_KEY: "a", OPENAI_API_KEY: "b", SINAPSE_API_PROVIDER: "openai" }).id).toBe(
      "openai",
    );
  });

  test("provedor pedido sem key correspondente e erro claro, nao um fallback silencioso", () => {
    // Cair no Anthropic quando o usuario pediu Google mandaria codigo para um
    // terceiro que ele nao escolheu — precisa falhar de forma visivel.
    expect(() => selectProvider({ ANTHROPIC_API_KEY: "a", SINAPSE_API_PROVIDER: "google" })).toThrow(
      /nao corresponde/,
    );
  });
});

describe("chamada ao Anthropic", () => {
  test("monta a requisicao e devolve a analise", async () => {
    const { server, seen } = fakeProvider(() =>
      Response.json({
        stop_reason: "end_turn",
        content: [{ type: "text", text: '{"summary":"resumo","sections":[],"links":[]}' }],
      }),
    );
    process.env.ANTHROPIC_API_KEY = "sk-teste";
    process.env.ANTHROPIC_BASE_URL = server.url.origin;
    delete process.env.OPENAI_API_KEY;
    delete process.env.GOOGLE_API_KEY;
    delete process.env.SINAPSE_API_PROVIDER;

    try {
      const result = await directApiKeyAdapter.invoke("analise", CONTEXT);
      expect(result.summary).toBe("resumo");
      expect(seen[0].path).toBe("/v1/messages");
      expect(seen[0].headers.get("x-api-key")).toBe("sk-teste");
      expect(seen[0].headers.get("anthropic-version")).toBe("2023-06-01");
      expect(seen[0].body.model).toBe("claude-opus-5");
      expect(seen[0].body.output_config.format.type).toBe("json_schema");
      // Parametros de amostragem sao rejeitados com 400 neste modelo.
      expect(seen[0].body.temperature).toBeUndefined();
      expect(seen[0].body.top_p).toBeUndefined();
    } finally {
      server.stop(true);
    }
  });

  test("recusa do classificador vira erro nomeado, nao erro de parsing", async () => {
    // Uma recusa chega como HTTP 200 com content vazio; ler content[0] as cegas
    // produziria "nao foi possivel interpretar a saida", escondendo a causa real.
    const { server } = fakeProvider(() => Response.json({ stop_reason: "refusal", content: [] }));
    process.env.ANTHROPIC_API_KEY = "sk-teste";
    process.env.ANTHROPIC_BASE_URL = server.url.origin;
    delete process.env.OPENAI_API_KEY;
    delete process.env.GOOGLE_API_KEY;

    try {
      await expect(directApiKeyAdapter.invoke("analise", CONTEXT)).rejects.toThrow(/recusou/);
    } finally {
      server.stop(true);
    }
  });

  test("conta sem o beta de fallback ainda funciona, sem o parametro", async () => {
    let tentativas = 0;
    const { server, seen } = fakeProvider(() => {
      tentativas++;
      if (tentativas === 1) {
        return new Response('{"error":{"message":"unsupported beta: server-side-fallback"}}', {
          status: 400,
        });
      }
      return Response.json({
        stop_reason: "end_turn",
        content: [{ type: "text", text: '{"summary":"segunda tentativa","sections":[]}' }],
      });
    });
    process.env.ANTHROPIC_API_KEY = "sk-teste";
    process.env.ANTHROPIC_BASE_URL = server.url.origin;
    delete process.env.OPENAI_API_KEY;
    delete process.env.GOOGLE_API_KEY;

    try {
      const result = await directApiKeyAdapter.invoke("analise", CONTEXT);
      expect(result.summary).toBe("segunda tentativa");
      expect(seen[0].body.fallbacks).toBe("default");
      expect(seen[1].body.fallbacks).toBeUndefined();
      expect(seen[1].headers.get("anthropic-beta")).toBeNull();
    } finally {
      server.stop(true);
    }
  });

  test("400 por outro motivo nao vira retry mascarado", async () => {
    const { server, seen } = fakeProvider(
      () => new Response('{"error":{"message":"model not found"}}', { status: 400 }),
    );
    process.env.ANTHROPIC_API_KEY = "sk-teste";
    process.env.ANTHROPIC_BASE_URL = server.url.origin;
    delete process.env.OPENAI_API_KEY;
    delete process.env.GOOGLE_API_KEY;

    try {
      await expect(directApiKeyAdapter.invoke("analise", CONTEXT)).rejects.toThrow(/model not found/);
      expect(seen).toHaveLength(1);
    } finally {
      server.stop(true);
    }
  });
});

describe("chamada ao OpenAI", () => {
  test("usa chat/completions em modo JSON", async () => {
    const { server, seen } = fakeProvider(() =>
      Response.json({
        choices: [{ message: { content: '{"summary":"do openai","sections":[]}' } }],
      }),
    );
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.GOOGLE_API_KEY;
    process.env.OPENAI_API_KEY = "sk-openai";
    process.env.OPENAI_BASE_URL = server.url.origin;

    try {
      const result = await directApiKeyAdapter.invoke("analise", CONTEXT);
      expect(result.summary).toBe("do openai");
      expect(seen[0].path).toBe("/v1/chat/completions");
      expect(seen[0].headers.get("authorization")).toBe("Bearer sk-openai");
      expect(seen[0].body.response_format.type).toBe("json_object");
    } finally {
      server.stop(true);
    }
  });
});

describe("chamada ao Google", () => {
  test("manda a key por header, nunca na query string", async () => {
    // Key na URL vaza em log de proxy e de servidor.
    const { server, seen } = fakeProvider(() =>
      Response.json({
        candidates: [{ content: { parts: [{ text: '{"summary":"do gemini","sections":[]}' }] } }],
      }),
    );
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.OPENAI_API_KEY;
    process.env.GOOGLE_API_KEY = "goog-key";
    process.env.GOOGLE_BASE_URL = server.url.origin;

    try {
      const result = await directApiKeyAdapter.invoke("analise", CONTEXT);
      expect(result.summary).toBe("do gemini");
      expect(seen[0].path).toContain(":generateContent");
      expect(seen[0].path).not.toContain("goog-key");
      expect(seen[0].headers.get("x-goog-api-key")).toBe("goog-key");
      expect(seen[0].body.generationConfig.responseMimeType).toBe("application/json");
    } finally {
      server.stop(true);
    }
  });
});
