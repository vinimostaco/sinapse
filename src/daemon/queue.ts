import fs from "node:fs/promises";
import { QUEUE_STATE_PATH } from "../core/paths.js";
import { writeJsonAtomic } from "../core/atomicWrite.js";
import type { RateLimiter } from "./rateLimiter.js";

export type QueueReason = "watch" | "manual" | "startup";

export interface QueueItem {
  projectId: string;
  reason: QueueReason;
  enqueuedAt: number;
  /** Epoch ms before which this item must not run (debounce/backoff). */
  readyAt: number;
  attempts: number;
  changedPaths: string[];
}

export type QueueEvent =
  | { type: "enqueued"; projectId: string; reason: QueueReason }
  | { type: "started"; projectId: string }
  | { type: "finished"; projectId: string; detail: string }
  | { type: "failed"; projectId: string; error: string; willRetry: boolean }
  | { type: "throttled"; projectId: string; msUntilNextSlot: number };

const MAX_ATTEMPTS = 3;
const BACKOFF_MS = [10_000, 60_000];
const MAX_CHANGED_PATHS = 50;

export interface ScanQueueOptions {
  concurrency: number;
  debounceMs: number;
  rateLimiter: RateLimiter;
  process: (item: QueueItem) => Promise<string>;
  onEvent?: (event: QueueEvent) => void;
  now?: () => number;
}

/**
 * Per-project aggregating queue: rapid edits collapse into one AI invocation
 * instead of one per file. Ticking is explicit so the daemon can drive it on an
 * interval while tests drive it deterministically.
 */
export class ScanQueue {
  private items: QueueItem[] = [];
  private readonly running = new Set<string>();
  private paused = false;
  private readonly now: () => number;

  constructor(private readonly opts: ScanQueueOptions) {
    this.now = opts.now ?? (() => Date.now());
  }

  enqueue(projectId: string, reason: QueueReason, changedPath?: string): void {
    const now = this.now();
    // Manual requests jump the debounce — the user is waiting on them.
    const readyAt = reason === "manual" ? now : now + this.opts.debounceMs;
    const existing = this.items.find((i) => i.projectId === projectId);

    if (existing) {
      // Coalesce: one pending entry per project. A watch event pushes the
      // debounce window out so a burst of saves yields a single analysis; a
      // manual request promotes the item and drops the wait entirely.
      if (reason === "manual") {
        existing.reason = "manual";
        existing.readyAt = now;
      } else {
        // Math.max, not assignment: a watch event must extend the debounce
        // window but must never cancel a failure backoff or a rate-limit
        // push-out, or a user who keeps typing burns all retries in seconds.
        existing.readyAt = Math.max(existing.readyAt, readyAt);
      }
      // New work resets the retry budget: failures earned by an older,
      // unrelated change must not consume this change's attempts.
      existing.attempts = 0;
      if (changedPath && existing.changedPaths.length < MAX_CHANGED_PATHS) {
        if (!existing.changedPaths.includes(changedPath)) existing.changedPaths.push(changedPath);
      }
      return;
    }

    this.items.push({
      projectId,
      reason,
      enqueuedAt: now,
      readyAt,
      attempts: 0,
      changedPaths: changedPath ? [changedPath] : [],
    });
    this.opts.onEvent?.({ type: "enqueued", projectId, reason });
  }

  pause(): void {
    this.paused = true;
  }

  resume(): void {
    this.paused = false;
  }

  isPaused(): boolean {
    return this.paused;
  }

  snapshot(): { pending: QueueItem[]; running: string[]; paused: boolean } {
    return {
      pending: this.items.map((i) => ({ ...i })),
      running: [...this.running],
      paused: this.paused,
    };
  }

  /** Runs whatever is eligible right now. Returns when newly started work settles. */
  async tick(): Promise<void> {
    if (this.paused) return;

    const started: Array<Promise<void>> = [];
    while (this.running.size < this.opts.concurrency) {
      const now = this.now();
      const idx = this.items.findIndex(
        (i) => i.readyAt <= now && !this.running.has(i.projectId),
      );
      if (idx === -1) break;

      const item = this.items[idx];

      if (!this.opts.rateLimiter.canInvoke()) {
        const wait = this.opts.rateLimiter.msUntilNextSlot();
        // Push the whole item out rather than dropping it: the work still
        // needs doing, just not on someone else's budget-minute.
        item.readyAt = now + Math.max(wait, 1000);
        this.opts.onEvent?.({ type: "throttled", projectId: item.projectId, msUntilNextSlot: wait });
        break;
      }

      this.items.splice(idx, 1);
      started.push(this.run(item));
    }

    if (started.length > 0) {
      await this.persist();
      await Promise.all(started);
    }
  }

  private async run(item: QueueItem): Promise<void> {
    this.running.add(item.projectId);
    this.opts.onEvent?.({ type: "started", projectId: item.projectId });
    this.opts.rateLimiter.record();

    try {
      const detail = await this.opts.process(item);
      this.opts.onEvent?.({ type: "finished", projectId: item.projectId, detail });
    } catch (err) {
      const attempts = item.attempts + 1;
      const willRetry = attempts < MAX_ATTEMPTS;
      this.opts.onEvent?.({
        type: "failed",
        projectId: item.projectId,
        error: (err as Error).message,
        willRetry,
      });
      if (willRetry) {
        const backoff = BACKOFF_MS[Math.min(attempts - 1, BACKOFF_MS.length - 1)];
        const readyAt = this.now() + backoff;
        // A change may have been enqueued while this ran; merging into it keeps
        // the one-entry-per-project invariant. Two entries would mean two paid
        // analyses of the same project, one of them forced.
        const pending = this.items.find((i) => i.projectId === item.projectId);
        if (pending) {
          pending.attempts = attempts;
          pending.readyAt = Math.max(pending.readyAt, readyAt);
          for (const p of item.changedPaths) {
            if (!pending.changedPaths.includes(p)) pending.changedPaths.push(p);
          }
        } else {
          this.items.push({ ...item, attempts, readyAt });
        }
      }
    } finally {
      this.running.delete(item.projectId);
      await this.persist();
    }
  }

  private async persist(): Promise<void> {
    await writeJsonAtomic(QUEUE_STATE_PATH, { schemaVersion: 1, items: this.items }).catch(() => {
      // Losing the queue file costs a re-scan, never data — don't take the
      // daemon down over it.
    });
  }

  /** Restores pending work so a daemon restart doesn't silently drop it. */
  async restore(): Promise<number> {
    try {
      const raw = await fs.readFile(QUEUE_STATE_PATH, "utf8");
      const parsed = JSON.parse(raw) as { items?: QueueItem[] };
      const items = Array.isArray(parsed.items) ? parsed.items : [];
      const seen = new Set<string>();
      this.items = [];
      for (const item of items) {
        if (!item || typeof item.projectId !== "string") continue;
        if (seen.has(item.projectId)) continue;
        seen.add(item.projectId);
        // Normalize every field: a hand-edited or truncated queue file must not
        // be able to crash the daemon (missing changedPaths) or silently drop
        // work (NaN attempts never satisfies attempts < MAX_ATTEMPTS).
        this.items.push({
          projectId: item.projectId,
          reason: item.reason === "manual" || item.reason === "startup" ? item.reason : "watch",
          enqueuedAt: Number.isFinite(item.enqueuedAt) ? item.enqueuedAt : this.now(),
          readyAt: Number.isFinite(item.readyAt) ? item.readyAt : this.now(),
          attempts: Number.isFinite(item.attempts) ? item.attempts : 0,
          changedPaths: Array.isArray(item.changedPaths)
            ? item.changedPaths.filter((p): p is string => typeof p === "string")
            : [],
        });
      }
      return this.items.length;
    } catch {
      return 0;
    }
  }
}
