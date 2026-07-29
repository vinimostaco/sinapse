import os from "node:os";
import path from "node:path";
import { binaryOnPath, execFileAsync, pathExists } from "./cliProbe.js";
import type { AdapterDetection, AiEngineAdapter, AnalysisResult, InvokeContext } from "./types.js";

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

    const { stdout } = await execFileAsync(binPath, ["-p", prompt, "--output-format", "json"], {
      cwd: context.projectPath,
      maxBuffer: 1024 * 1024 * 32,
    });

    return parseAnalysisOutput(stdout);
  },
};

function buildPrompt(promptSpec: string, context: InvokeContext): string {
  const fileList = context.files.map((f) => `--- ${f.path} ---\n${f.content}`).join("\n\n");
  return [
    promptSpec,
    `Projeto: ${context.projectName}`,
    'Responda SOMENTE com um JSON no formato {"summary": string, "sections": [{"heading": string, "body": string}], "links": string[]}, sem texto fora do JSON.',
    "Arquivos:",
    fileList,
  ].join("\n\n");
}

/**
 * `claude -p --output-format json` wraps the model's final answer in an
 * envelope ({type, result, ...}) whose exact shape we don't control — unwrap
 * defensively rather than assuming a fixed structure.
 */
/**
 * Models routinely wrap "JSON only" answers in a ```json fence despite being
 * told not to — strip it before parsing rather than relying on prompting alone.
 */
function stripCodeFence(text: string): string {
  const fenced = text.trim().match(/^```(?:json)?\r?\n([\s\S]*?)\r?\n```$/);
  return fenced ? fenced[1] : text;
}

function extractJsonPayload(raw: unknown): unknown {
  if (raw && typeof raw === "object" && "result" in (raw as Record<string, unknown>)) {
    const result = (raw as Record<string, unknown>).result;
    if (typeof result === "string") {
      try {
        return JSON.parse(stripCodeFence(result));
      } catch {
        return null;
      }
    }
    return result;
  }
  return raw;
}

function parseAnalysisOutput(stdout: string): AnalysisResult {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout);
  } catch {
    throw new Error("Nao foi possivel interpretar a saida do motor de IA como JSON.");
  }

  const candidate = extractJsonPayload(raw);
  if (!candidate || typeof candidate !== "object") {
    throw new Error("Saida do motor de IA nao contem um payload de analise valido.");
  }

  const obj = candidate as Record<string, unknown>;
  const summary = typeof obj.summary === "string" ? obj.summary : "";
  const sections = Array.isArray(obj.sections)
    ? obj.sections
        .filter((s): s is Record<string, unknown> => !!s && typeof s === "object")
        .map((s) => ({
          heading: typeof s.heading === "string" ? s.heading : "Notas",
          body: typeof s.body === "string" ? s.body : "",
        }))
    : [];
  const links = Array.isArray(obj.links)
    ? obj.links.filter((l): l is string => typeof l === "string")
    : [];

  return { summary, sections, links };
}
