import fs from "node:fs/promises";
import net from "node:net";
import { DAEMON_SOCKET_PATH } from "../core/paths.js";

/**
 * Probes the socket rather than trusting the pid file: a crashed daemon leaves
 * both behind, and a stale socket file would otherwise block every restart.
 */
export function isDaemonRunning(socketPath = DAEMON_SOCKET_PATH): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = net.connect(socketPath);
    const done = (running: boolean) => {
      sock.destroy();
      resolve(running);
    };
    sock.once("connect", () => done(true));
    sock.once("error", () => done(false));
  });
}

/** Removes a socket file left behind by a daemon that is no longer listening. */
export async function clearStaleSocket(socketPath = DAEMON_SOCKET_PATH): Promise<void> {
  if (await isDaemonRunning(socketPath)) return;
  await fs.unlink(socketPath).catch(() => {});
}
