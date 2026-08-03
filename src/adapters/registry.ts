import { chainedAdapter } from "./chain.js";
import { claudeCodeAdapter } from "./claudeCode.js";
import { codexAdapter, geminiCliAdapter, githubCopilotCliAdapter } from "./cliEngine.js";
import { directApiKeyAdapter } from "./directApiKey.js";
import { ollamaAdapter } from "./ollama.js";
import type { AdapterDetection, AiEngineAdapter } from "./types.js";

/**
 * Ordered by how well each engine's non-interactive invocation is validated.
 * Claude Code and Ollama are exercised end to end; the CLI adapters below them
 * drive flags that could not be checked on a machine without those tools
 * installed (see research.md), which is why detect() never rates them "high".
 */
export const ADAPTER_REGISTRY: AiEngineAdapter[] = [
  claudeCodeAdapter,
  ollamaAdapter,
  directApiKeyAdapter,
  geminiCliAdapter,
  codexAdapter,
  githubCopilotCliAdapter,
];

export function getAdapter(id: string): AiEngineAdapter | undefined {
  return ADAPTER_REGISTRY.find((a) => a.id === id);
}

/**
 * Builds the engine an actual scan runs against: the configured adapter, plus
 * any fallbacks, as a single AiEngineAdapter. Callers never need to know
 * whether they got one engine or a chain.
 */
export function resolveEngineAdapter(aiEngine: {
  adapterId: string;
  fallbackIds?: string[];
}): AiEngineAdapter | undefined {
  const primary = getAdapter(aiEngine.adapterId);
  if (!primary) return undefined;

  const fallbacks = (aiEngine.fallbackIds ?? [])
    .filter((id) => id !== aiEngine.adapterId)
    .map(getAdapter)
    .filter((a): a is AiEngineAdapter => a !== undefined);

  return fallbacks.length === 0 ? primary : chainedAdapter([primary, ...fallbacks]);
}

export interface DetectedAdapter {
  adapter: AiEngineAdapter;
  detection: AdapterDetection;
}

export async function detectAllAdapters(): Promise<DetectedAdapter[]> {
  const results = await Promise.all(
    ADAPTER_REGISTRY.map(async (adapter) => ({ adapter, detection: await adapter.detect() })),
  );
  // Installed engines first, higher confidence first, stable otherwise.
  const confidenceRank = { high: 0, medium: 1, low: 2 } as const;
  return results.sort((a, b) => {
    if (a.detection.installed !== b.detection.installed) return a.detection.installed ? -1 : 1;
    return confidenceRank[a.detection.confidence] - confidenceRank[b.detection.confidence];
  });
}
