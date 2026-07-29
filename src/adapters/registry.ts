import { claudeCodeAdapter } from "./claudeCode.js";
import {
  codexAdapter,
  directApiKeyAdapter,
  geminiCliAdapter,
  githubCopilotCliAdapter,
  ollamaAdapter,
} from "./stubAdapters.js";
import type { AdapterDetection, AiEngineAdapter } from "./types.js";

/**
 * Ordered by how ready each adapter is for real use — ClaudeCodeAdapter is
 * the only one with invoke() implemented in Phase 1 (see plan.md).
 */
export const ADAPTER_REGISTRY: AiEngineAdapter[] = [
  claudeCodeAdapter,
  geminiCliAdapter,
  codexAdapter,
  ollamaAdapter,
  githubCopilotCliAdapter,
  directApiKeyAdapter,
];

export function getAdapter(id: string): AiEngineAdapter | undefined {
  return ADAPTER_REGISTRY.find((a) => a.id === id);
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
