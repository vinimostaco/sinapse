import { afterEach, describe, expect, test } from "bun:test";
import { extractChatContent, ollamaAdapter, ollamaBaseUrl } from "../src/adapters/ollama.js";

const CONTEXT = { projectName: "p", projectPath: "/tmp/p", files: [], timeoutMs: 5000 };

const savedEnv = { ...process.env };
afterEach(() => {
  for (const key of ["OLLAMA_HOST", "SINAPSE_OLLAMA_MODEL"]) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

/** Stands in for a local Ollama server; records what the adapter sent it. */
function fakeOllama(handlers: {
  tags?: () => Response;
  chat?: (body: any) => Response;
  onChat?: (body: any) => void;
}) {
  return Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/api/tags") {
        return handlers.tags?.() ?? Response.json({ models: [{ name: "llama3" }] });
      }
      if (url.pathname === "/api/chat") {
        const body = await req.json();
        handlers.onChat?.(body);
        return (
          handlers.chat?.(body) ??
          Response.json({ message: { content: '{"summary":"analise local","sections":[]}' } })
        );
      }
      return new Response("not found", { status: 404 });
    },
  });
}

describe("ollamaBaseUrl", () => {
  test("usa o default quando OLLAMA_HOST nao esta definida", () => {
    expect(ollamaBaseUrl({})).toBe("http://127.0.0.1:11434");
  });

  test("aceita a forma sem esquema que o proprio ollama documenta", () => {
    // Regressao: "localhost:11434" nao e uma URL valida — tratar como tal fazia
    // toda chamada falhar em maquinas que seguiram a convencao do Ollama.
    expect(ollamaBaseUrl({ OLLAMA_HOST: "localhost:11434" })).toBe("http://localhost:11434");
  });

  test("preserva esquema explicito e corta barra final", () => {
    expect(ollamaBaseUrl({ OLLAMA_HOST: "https://gpu.local:11434/" })).toBe("https://gpu.local:11434");
  });
});

describe("extractChatContent", () => {
  test("extrai o conteudo da mensagem", () => {
    expect(extractChatContent({ message: { content: "oi" } })).toBe("oi");
  });

  test("rejeita resposta sem conteudo em vez de devolver string vazia", () => {
    expect(() => extractChatContent({ message: {} })).toThrow(/trouxe conteudo/);
    expect(() => extractChatContent({ message: { content: "   " } })).toThrow(/trouxe conteudo/);
    expect(() => extractChatContent(null)).toThrow(/objeto JSON/);
  });
});

describe("ollamaAdapter.detect", () => {
  test("reporta disponivel quando o servidor lista modelos", async () => {
    const server = fakeOllama({});
    process.env.OLLAMA_HOST = server.url.origin;
    try {
      const detection = await ollamaAdapter.detect();
      expect(detection.installed).toBe(true);
      expect(detection.confidence).toBe("high");
      // Motor local nunca pode gerar fatura — o dashboard depende disso.
      expect(detection.canIncurCost).toBe(false);
      expect(detection.notes).toContain("llama3");
    } finally {
      server.stop(true);
    }
  });

  test("servidor sem modelo baixado nao e tratado como pronto para uso", async () => {
    const server = fakeOllama({ tags: () => Response.json({ models: [] }) });
    process.env.OLLAMA_HOST = server.url.origin;
    try {
      const detection = await ollamaAdapter.detect();
      expect(detection.confidence).toBe("low");
      expect(detection.notes).toContain("ollama pull");
    } finally {
      server.stop(true);
    }
  });

  test("servidor fora do ar e indisponivel, nao um erro", async () => {
    // Porta reservada para "descarte" — nada escuta ali.
    process.env.OLLAMA_HOST = "127.0.0.1:9";
    const detection = await ollamaAdapter.detect();
    expect(detection.installed).toBe(false);
    expect(detection.canIncurCost).toBe(false);
  });
});

describe("ollamaAdapter.invoke", () => {
  test("pede JSON ao servidor e devolve a analise interpretada", async () => {
    let enviado: any = null;
    const server = fakeOllama({ onChat: (b) => (enviado = b) });
    process.env.OLLAMA_HOST = server.url.origin;
    try {
      const result = await ollamaAdapter.invoke("analise isso", CONTEXT);
      expect(result.summary).toBe("analise local");
      expect(enviado.format).toBe("json");
      expect(enviado.stream).toBe(false);
      expect(enviado.model).toBe("llama3");
    } finally {
      server.stop(true);
    }
  });

  test("SINAPSE_OLLAMA_MODEL tem prioridade sobre o primeiro da lista", async () => {
    let enviado: any = null;
    const server = fakeOllama({ onChat: (b) => (enviado = b) });
    process.env.OLLAMA_HOST = server.url.origin;
    process.env.SINAPSE_OLLAMA_MODEL = "qwen2.5-coder";
    try {
      await ollamaAdapter.invoke("analise isso", CONTEXT);
      expect(enviado.model).toBe("qwen2.5-coder");
    } finally {
      server.stop(true);
    }
  });

  test("erro do servidor identifica o modelo que falhou", async () => {
    const server = fakeOllama({
      chat: () => new Response("model not found", { status: 404 }),
    });
    process.env.OLLAMA_HOST = server.url.origin;
    try {
      await expect(ollamaAdapter.invoke("analise", CONTEXT)).rejects.toThrow(/llama3/);
    } finally {
      server.stop(true);
    }
  });

  test("resposta malformada nunca vira analise", async () => {
    const server = fakeOllama({
      chat: () => Response.json({ message: { content: "isso nao e json" } }),
    });
    process.env.OLLAMA_HOST = server.url.origin;
    try {
      await expect(ollamaAdapter.invoke("analise", CONTEXT)).rejects.toThrow(/interpretar a saida/);
    } finally {
      server.stop(true);
    }
  });
});
