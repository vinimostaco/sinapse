import os from "node:os";
import path from "node:path";
import { buildPrompt, parseAnalysisOutput } from "./analysisOutput.js";
import { binaryOnPath, execFileAsync, pathExists } from "./cliProbe.js";
import { DEFAULT_TIMEOUT_MS, runCli } from "./runCli.js";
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

    // --tools "" removes every built-in tool. Sinapse decides what the model
    // may see and inlines it in the prompt; left enabled, the agentic CLI runs
    // inside the project and can read .env or anything .gitignore excluded, then
    // paraphrase it into a note. Verified empirically: with this flag it cannot
    // read files, which is why this adapter still runs in the project directory
    // while the unvalidated CLI adapters fall back to withEmptyCwd() instead.
    const stdout = await runCli(binPath, ["-p", "--output-format", "json", "--tools", ""], prompt, {
      cwd: context.projectPath,
      timeoutMs: context.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    });

    return parseAnalysisOutput(stdout);
  },
};
