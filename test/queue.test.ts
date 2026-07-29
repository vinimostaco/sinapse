import { beforeAll, describe, expect, test } from "bun:test";
import { ScanQueue } from "../src/daemon/queue.js";
import { RateLimiter } from "../src/daemon/rateLimiter.js";

// HOME is redirected to a temp dir by test/preload.ts (see bunfig.toml) before
// any module resolves ~/.sinapse, so the queue never touches real user state.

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

describe("ScanQueue — invariantes de custo", () => {
  test("retry nao cria item duplicado para o mesmo projeto", async () => {
    // Regression: a retry pushed a second entry while a watch event had already
    // created one, so the project got analyzed twice — once forced, bypassing
    // the unchanged-hash skip. Two paid calls for one change.
    let calls = 0;
    const queue = new ScanQueue({
      concurrency: 1,
      debounceMs: 0,
      rateLimiter: new RateLimiter(100, now),
      now,
      process: async () => {
        calls++;
        throw new Error("falhou");
      },
    });

    queue.enqueue("p1", "manual");
    const running = queue.tick();
    queue.enqueue("p1", "watch", "src/a.ts");
    await running;

    expect(queue.snapshot().pending).toHaveLength(1);
    void calls;
  });

  test("evento de watch nao anula o backoff de uma falha", async () => {
    // Regression: coalescing assigned readyAt unconditionally, so a user who
    // kept typing collapsed a 60s backoff to the debounce window and burned
    // every retry in seconds.
    let calls = 0;
    const queue = new ScanQueue({
      concurrency: 1,
      debounceMs: 1000,
      rateLimiter: new RateLimiter(100, now),
      now,
      process: async () => {
        calls++;
        throw new Error("falhou");
      },
    });

    queue.enqueue("p1", "watch");
    clock += 1001;
    await queue.tick();
    expect(calls).toBe(1);

    // usuario salva de novo 2s depois, dentro do backoff de 10s
    clock += 2000;
    queue.enqueue("p1", "watch", "src/a.ts");
    clock += 1001;
    await queue.tick();

    expect(calls).toBe(1);
  });

  test("restore descarta duplicatas e normaliza campos ausentes", async () => {
    const queue = makeQueue().queue;
    const { QUEUE_STATE_PATH } = await import("../src/core/paths.js");
    const fs = await import("node:fs/promises");
    const path = await import("node:path");

    await fs.mkdir(path.dirname(QUEUE_STATE_PATH), { recursive: true });
    await fs.writeFile(
      QUEUE_STATE_PATH,
      JSON.stringify({
        items: [
          { projectId: "p1" },
          { projectId: "p1", attempts: 2 },
          { projectId: "p2", attempts: "nao-numero", changedPaths: null },
          { naoTemId: true },
        ],
      }),
    );

    expect(await queue.restore()).toBe(2);
    const pending = queue.snapshot().pending;
    expect(pending.every((i) => Array.isArray(i.changedPaths))).toBe(true);
    expect(pending.every((i) => Number.isFinite(i.attempts))).toBe(true);
  });
});

describe("RateLimiter", () => {
  test("limite invalido nao trava a fila com NaN", async () => {
    // Regression: maxPerHour = 0 made msUntilNextSlot() return NaN, poisoning
    // readyAt so the item could never become eligible again.
    const limiter = new RateLimiter(0, now);
    expect(Number.isFinite(limiter.msUntilNextSlot())).toBe(true);
    expect(limiter.canInvoke()).toBe(true);
  });
});
