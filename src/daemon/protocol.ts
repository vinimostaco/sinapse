import type { QueueEvent, QueueItem } from "./queue.js";

export interface DaemonStatus {
  pid: number;
  startedAt: string;
  paused: boolean;
  vaultPath: string;
  aiEngineId: string;
  projects: Array<{
    id: string;
    name: string;
    path: string;
    polling: boolean;
    lastResult: string | null;
    lastError: string | null;
  }>;
  queue: { pending: QueueItem[]; running: string[] };
  rateLimit: { used: number; max: number };
  conflicts: number;
}

export type DaemonRequest =
  | { id: number; method: "status" }
  | { id: number; method: "ping" }
  | { id: number; method: "pause" }
  | { id: number; method: "resume" }
  | { id: number; method: "scan"; params?: { projectId?: string } }
  | { id: number; method: "shutdown" }
  | { id: number; method: "subscribe" };

export type DaemonResponse =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: string }
  /** Pushed to subscribers only; carries no request id. */
  | { event: DaemonEvent };

export type DaemonEvent =
  | ({ kind: "queue" } & QueueEvent)
  | { kind: "watch"; projectId: string; changedPath: string }
  | { kind: "log"; level: "info" | "warn" | "error"; message: string };

export const SOCKET_ENCODING = "utf8" as const;

/** Frames are newline-delimited JSON, so a reader just splits on "\n". */
export function encodeMessage(msg: unknown): string {
  return `${JSON.stringify(msg)}\n`;
}

export function createLineReader(onLine: (line: string) => void): (chunk: string) => void {
  let buffer = "";
  return (chunk: string) => {
    buffer += chunk;
    let idx: number;
    while ((idx = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (line) onLine(line);
    }
  };
}
