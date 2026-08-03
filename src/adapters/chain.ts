import { DEFAULT_TIMEOUT_MS } from "./runCli.js";
import type { AdapterDetection, AiEngineAdapter, AnalysisResult, InvokeContext } from "./types.js";

/**
 * Tries each engine in order until one produces a valid analysis.
 *
 * Every failure mode worth chaining over looks the same from here — the CLI is
 * missing, the API key is rejected, the server is down, the reply was empty or
 * malformed, the model refused. All of them mean "this engine did not produce a
 * usable note", and the next engine deserves a try.
 *
 * The deadline is shared across the whole chain rather than restarting per
 * engine: with three engines at five minutes each, a project whose engines are
 * all wedged would hold a queue slot for fifteen minutes. "No AI call without a
 * deadline" (research.md, Fase 2) has to hold for the chain, not just for each
 * link in it.
 */
export function chainedAdapter(adapters: AiEngineAdapter[]): AiEngineAdapter {
  if (adapters.length === 0) {
    throw new Error("Cadeia de motores de IA vazia.");
  }
  if (adapters.length === 1) return adapters[0];

  return {
    id: adapters.map((a) => a.id).join("+"),
    displayName: `${adapters[0].displayName} (com fallback: ${adapters
      .slice(1)
      .map((a) => a.displayName)
      .join(", ")})`,

    async detect(): Promise<AdapterDetection> {
      const detections = await Promise.all(adapters.map((a) => a.detect()));
      const usable = detections.filter((d) => d.installed);

      if (usable.length === 0) {
        return {
          installed: false,
          confidence: "high",
          // Nothing can run, so nothing can be billed.
          canIncurCost: false,
          notes: "Nenhum motor da cadeia esta disponivel.",
        };
      }

      const rank = { high: 0, medium: 1, low: 2 } as const;
      const best = usable.reduce((a, b) => (rank[a.confidence] <= rank[b.confidence] ? a : b));

      return {
        installed: true,
        authStatus: best.authStatus,
        confidence: best.confidence,
        // If any reachable link can bill, the chain can bill — the dashboard
        // warning has to reflect the worst case, not the first one.
        canIncurCost: usable.some((d) => d.canIncurCost),
        notes: `${usable.length} de ${adapters.length} motor(es) da cadeia disponivel(is): ${adapters
          .filter((_, i) => detections[i].installed)
          .map((a) => a.displayName)
          .join(", ")}.`,
      };
    },

    async invoke(promptSpec: string, context: InvokeContext): Promise<AnalysisResult> {
      const totalTimeoutMs = context.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      const deadline = Date.now() + totalTimeoutMs;
      const failures: string[] = [];

      for (const adapter of adapters) {
        const remainingMs = deadline - Date.now();
        if (remainingMs <= 0) {
          failures.push(`${adapter.displayName}: nao tentado (prazo da cadeia esgotado)`);
          continue;
        }

        try {
          return await adapter.invoke(promptSpec, { ...context, timeoutMs: remainingMs });
        } catch (err) {
          failures.push(`${adapter.displayName}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      // Every engine failed. Surface all of them: with a chain, one message is
      // never enough to tell whether the problem is a wrong key, a stopped
      // server, or a project that no engine can analyze.
      throw new Error(`Todos os motores da cadeia falharam.\n  - ${failures.join("\n  - ")}`);
    },
  };
}
