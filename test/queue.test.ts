import { beforeAll, describe, expect, test } from "bun:test";
import { isolateHome } from "./helpers.js";

// The queue persists to ~/.sinapse, and paths.ts resolves that at module load —
// so HOME must be redirected before the module graph is imported.
await isolateHome();
const { ScanQueue } = await import("../src/daemon/queue.js");
const { RateLimiter } = await import("../src/daemon/rateLimiter.js");

let clock = 1_000_000;
const now = () => clock;

beforeAll(() => {
  clock = 1_000_000;
});

function makeQueue(opts: Partial<{ debounceMs: number; concurrency: number; max: number }> = {}) {
  const processed: string[][] = [];
  const events: Array<Record<string, unknown>> = [];
  const queue = new ScanQueue({
    concurrency: opts.concurrency ?? 1,
    debounceMs: opts.debounceMs ?? 3000,
    rateLimiter: new RateLimiter(opts.max ?? 100, now),
    now,
    onEvent: (e) => events.push(e as unknown as Record<string, unknown>),
    process: async (item) => {
      processed.push([item.projectId, ...item.changedPaths]);
      return "ok";
    },
  });
  return { queue, processed, events };
}

describe("ScanQueue", () => {
  test("uma rajada de edicoes vira UMA analise", async () => {
    const { queue, processed } = makeQueue();
    queue.enqueue("proj", "watch", "src/a.ts");
    clock += 1000;
    queue.enqueue("proj", "watch", "src/b.ts");
    clock += 1000;
    queue.enqueue("proj", "watch", "src/c.ts");

    await queue.tick();
    expect(processed).toHaveLength(0);

    clock += 3001;
    await queue.tick();

    expect(processed).toEqual([["proj", "src/a.ts", "src/b.ts", "src/c.ts"]]);
  });

  test("pedido manual ignora o debounce", async () => {
    const { queue, processed } = makeQueue();
    queue.enqueue("proj", "watch", "src/a.ts");
    queue.enqueue("proj", "manual");

    await queue.tick();
    expect(processed).toHaveLength(1);
  });

  test("limite de chamadas represa o trabalho sem descartar", async () => {
    const { queue, processed, events } = makeQueue({ debounceMs: 0, max: 1 });

    queue.enqueue("p1", "watch");
    await queue.tick();
    expect(processed).toHaveLength(1);

    queue.enqueue("p2", "watch");
    await queue.tick();
    expect(processed).toHaveLength(1);
    expect(events.some((e) => e.type === "throttled")).toBe(true);
    expect(queue.snapshot().pending).toHaveLength(1);

    clock += 3_600_001;
    await queue.tick();
    expect(processed).toHaveLength(2);
  });

  test("falha tenta de novo com backoff e desiste apos 3 tentativas", async () => {
    let calls = 0;
    const events: Array<Record<string, unknown>> = [];
    const queue = new ScanQueue({
      concurrency: 1,
      debounceMs: 0,
      rateLimiter: new RateLimiter(100, now),
      now,
      onEvent: (e) => events.push(e as unknown as Record<string, unknown>),
      process: async () => {
        calls++;
        throw new Error("motor de IA fora do ar");
      },
    });

    queue.enqueue("p1", "watch");
    await queue.tick();
    expect(calls).toBe(1);
    expect(queue.snapshot().pending).toHaveLength(1);

    clock += 11_000;
    await queue.tick();
    expect(calls).toBe(2);

    clock += 61_000;
    await queue.tick();
    expect(calls).toBe(3);
    expect(queue.snapshot().pending).toHaveLength(0);
    expect(events.some((e) => e.type === "failed" && e.willRetry === false)).toBe(true);
  });

  test("pause segura o processamento e resume libera", async () => {
    const { queue, processed } = makeQueue({ debounceMs: 0 });
    queue.pause();
    queue.enqueue("p1", "watch");

    await queue.tick();
    expect(processed).toHaveLength(0);

    queue.resume();
    await queue.tick();
    expect(processed).toHaveLength(1);
  });
});
