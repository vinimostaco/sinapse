import net from "node:net";
import { DAEMON_SOCKET_PATH } from "../core/paths.js";
import { createLineReader, encodeMessage, type DaemonEvent, type DaemonStatus } from "./protocol.js";

export class DaemonClient {
  private socket: net.Socket | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private onEvent: ((event: DaemonEvent) => void) | null = null;

  connect(socketPath = DAEMON_SOCKET_PATH): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = net.connect(socketPath);
      socket.setEncoding("utf8");

      const feed = createLineReader((line) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(line) as Record<string, unknown>;
        } catch {
          return;
        }

        if (msg.event) {
          this.onEvent?.(msg.event as DaemonEvent);
          return;
        }

        const entry = this.pending.get(msg.id as number);
        if (!entry) return;
        this.pending.delete(msg.id as number);
        if (msg.ok) entry.resolve(msg.result);
        else entry.reject(new Error(String(msg.error)));
      });

      socket.on("data", feed);
      socket.once("connect", () => {
        this.socket = socket;
        resolve();
      });
      socket.once("error", (err) => {
        // Fail every in-flight request rather than leaving callers hanging.
        for (const [, entry] of this.pending) entry.reject(err);
        this.pending.clear();
        reject(err);
      });
      socket.on("close", () => {
        for (const [, entry] of this.pending) entry.reject(new Error("conexao com o daemon encerrada"));
        this.pending.clear();
      });
    });
  }

  private request(method: string, params?: unknown): Promise<unknown> {
    const socket = this.socket;
    if (!socket) return Promise.reject(new Error("nao conectado ao daemon"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      socket.write(encodeMessage({ id, method, params }));
    });
  }

  status(): Promise<DaemonStatus> {
    return this.request("status") as Promise<DaemonStatus>;
  }

  scan(projectId?: string): Promise<string> {
    return this.request("scan", projectId ? { projectId } : undefined) as Promise<string>;
  }

  pause(): Promise<string> {
    return this.request("pause") as Promise<string>;
  }

  resume(): Promise<string> {
    return this.request("resume") as Promise<string>;
  }

  shutdown(): Promise<string> {
    return this.request("shutdown") as Promise<string>;
  }

  async subscribe(onEvent: (event: DaemonEvent) => void): Promise<void> {
    this.onEvent = onEvent;
    await this.request("subscribe");
  }

  close(): void {
    this.socket?.end();
    this.socket = null;
  }
}
