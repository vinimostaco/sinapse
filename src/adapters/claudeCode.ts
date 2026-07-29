import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { binaryOnPath, execFileAsync, pathExists } from "./cliProbe.js";
import type { AdapterDetection, AiEngineAdapter, AnalysisResult, InvokeContext } from "./types.js";

/** An unattended daemon must never wait forever on a wedged CLI. */
const DEFAULT_TIMEOUT_MS = 5 * 60_000;
const MAX_STDOUT_BYTES = 32 * 1024 * 1024;

export const claudeCodeAdapter: AiEngineAdapter = {
  id: "claude-code",
  displayName: "Claude Code",

  async detect(): Promise<AdapterDetection> {
    const claudeDir = path.join(os.homedir(), ".claude");
    const [hasConfigDir, binPath] = await Promise.all([pathExists(claudeDir), binaryOnPath("claude")]);

    if (!binPath) {
      return {
        installed: false,
        confidence: "high",
        canIncurCost: false,
        notes: hasConfigDir
          ? "Diretorio ~/.claude encontrado, mas o binario 'claude' nao esta no PATH."
          : "Binario 'claude' nao encontrado no PATH.",
      };
    }

    let version: string | undefined;
    try {
      const { stdout } = await execFileAsync(binPath, ["--version"]);
      version = stdout.trim();
    } catch {
      // Binary resolved but --version failed — still report installed, lower confidence.
    }

    return {
      installed: true,
      version,
      authStatus: hasConfigDir ? "authenticated" : "unknown",
      confidence: hasConfigDir ? "high" : "medium",
      canIncurCost: true,
      notes: "Usa a autenticacao/assinatura ja configurada do Claude Code — o Sinapse nao guarda nenhuma key propria.",
    };
  },

  async invoke(promptSpec: string, context: InvokeContext): Promise<AnalysisResult> {
    const binPath = (await binaryOnPath("claude")) ?? "claude";
    const prompt = buildPrompt(promptSpec, context);

    // The prompt goes over stdin, never argv: a project's inlined files blow
    // past MAX_ARG_STRLEN (~128KB) and fail with an opaque spawn E2BIG, and
    // anything on argv is world-readable via /proc/<pid>/cmdline while it runs.
    // --tools "" removes every built-in tool. Sinapse decides what the model
    // may see and inlines it in the prompt; left enabled, the agentic CLI runs
    // inside the project and can read .env or anything .gitignore excluded, then
    // paraphrase it into a note. Verified: with this flag it cannot read files.
    const stdout = await runCli(binPath, ["-p", "--output-format", "json", "--tools", ""], prompt, {
      cwd: context.projectPath,
      timeoutMs: context.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    });

    return parseAnalysisOutput(stdout);
  },
};

function runCli(
  bin: string,
  args: string[],
  input: string,
  opts: { cwd: string; timeoutMs: number },
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd: opts.cwd, stdio: ["pipe", "pipe", "pipe"] });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };

    const timer = setTimeout(() => {
      finish(() => {
        child.kill("SIGKILL");
        reject(new Error(`motor de IA nao respondeu em ${Math.round(opts.timeoutMs / 1000)}s`));
      });
    }, opts.timeoutMs);

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (stdout.length > MAX_STDOUT_BYTES) return;
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      if (stderr.length > 8192) return;
      stderr += chunk;
    });

    child.on("error", (err) => finish(() => reject(err)));
    child.on("close", (code) =>
      finish(() => {
        if (code === 0) resolve(stdout);
        else reject(new Error(`motor de IA saiu com codigo ${code}: ${stderr.trim().slice(0, 300)}`));
      }),
    );

    // The child may exit before reading everything; EPIPE here is not our problem.
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

function buildPrompt(promptSpec: string, context: InvokeContext): string {
  const fileList = context.files.map((f) => `--- ${f.path} ---\n${f.content}`).join("\n\n");
  return [
    promptSpec,
    `Projeto: ${context.projectName}`,
    // Without this the model tries to explore the project anyway and emits
    // tool-invocation markup as plain text instead of an answer — the tools are
    // disabled, so the call is simply wasted.
    "Voce NAO tem ferramentas disponiveis: nao tente ler arquivos, listar diretorios nem executar comandos." +
      " Baseie-se exclusivamente no conteudo fornecido abaixo. Se algo nao estiver aqui, diga que nao foi possivel determinar.",
    'Responda SOMENTE com um JSON no formato {"summary": string, "sections": [{"heading": string, "body": string}], "links": string[]}, sem texto fora do JSON e sem cercas de codigo.',
    "Arquivos:",
    fileList,
  ].join("\n\n");
}

/**
 * Models wrap "JSON only" answers in prose or a ```json fence despite being
 * told not to. Falling back to the outermost braces salvages a response that
 * was already paid for instead of throwing away the call.
 */
function parseLoosely(text: string): unknown {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    // fall through
  }

  const fenced = trimmed.match(/```(?:json)?\s*\r?\n([\s\S]*?)\r?\n?```/i);
  if (fenced) {
    try {
      return JSON.parse(fenced[1]);
    } catch {
      // fall through
    }
  }

  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start !== -1 && end > start) {
    try {
      return JSON.parse(trimmed.slice(start, end + 1));
    } catch {
      // fall through
    }
  }
  return null;
}

function extractJsonPayload(raw: unknown): unknown {
  if (raw && typeof raw === "object" && "result" in (raw as Record<string, unknown>)) {
    const result = (raw as Record<string, unknown>).result;
    return typeof result === "string" ? parseLoosely(result) : result;
  }
  return raw;
}

/** Exported for tests: this is where malformed engine output must be caught. */
export function parseAnalysisOutput(stdout: string): AnalysisResult {
  const raw = parseLoosely(stdout);
  if (raw === null) {
    throw new Error("Nao foi possivel interpretar a saida do motor de IA como JSON.");
  }

  const candidate = extractJsonPayload(raw);
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    throw new Error("Saida do motor de IA nao contem um payload de analise valido.");
  }

  const obj = candidate as Record<string, unknown>;
  const summary = typeof obj.summary === "string" ? obj.summary.trim() : "";
  const sections = Array.isArray(obj.sections)
    ? obj.sections
        .filter((s): s is Record<string, unknown> => !!s && typeof s === "object")
        .map((s) => ({
          heading: typeof s.heading === "string" ? s.heading : "Notas",
          body: typeof s.body === "string" ? s.body : "",
        }))
        .filter((s) => s.body.trim() !== "")
    : [];
  const links = Array.isArray(obj.links)
    ? obj.links.filter((l): l is string => typeof l === "string")
    : [];

  // Refuse an empty analysis rather than letting it through: downstream this
  // would render an empty generated region, overwrite a perfectly good note,
  // and then be cached as up-to-date so it never self-corrects.
  if (summary === "" && sections.length === 0) {
    throw new Error("Motor de IA retornou uma analise vazia — nota preservada.");
  }

  return { summary, sections, links };
}
