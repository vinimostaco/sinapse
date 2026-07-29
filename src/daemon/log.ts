import fs from "node:fs";
import path from "node:path";
import { LOGS_DIR } from "../core/paths.js";

const LOG_PATH = path.join(LOGS_DIR, "daemon.log");
/** A daemon runs for weeks; without rotation the log grows without bound. */
const MAX_LOG_BYTES = 2 * 1024 * 1024;

export type LogLevel = "info" | "warn" | "error";

function rotateIfNeeded(): void {
  try {
    if (fs.statSync(LOG_PATH).size < MAX_LOG_BYTES) return;
    // One generation is enough for debugging and keeps disk use predictable.
    fs.renameSync(LOG_PATH, `${LOG_PATH}.1`);
  } catch {
    // Missing file, or rotation raced another writer — nothing to do.
  }
}

export function log(level: LogLevel, message: string): void {
  const line = `${new Date().toISOString()} [${level}] ${message}\n`;
  try {
    fs.mkdirSync(LOGS_DIR, { recursive: true });
    rotateIfNeeded();
    fs.appendFileSync(LOG_PATH, line);
  } catch {
    // A daemon that can't write its log should still keep working.
  }
  if (level === "error") process.stderr.write(line);
}

export function readLog(lines: number): string {
  // Guard the count: `daemon logs -5` used to reach slice(5) and dump almost the
  // entire file instead of the last few lines.
  const wanted = Number.isFinite(lines) && lines > 0 ? Math.floor(lines) : 50;
  try {
    // Read only the tail rather than the whole accumulated log.
    const { size } = fs.statSync(LOG_PATH);
    const readBytes = Math.min(size, 256 * 1024);
    const fd = fs.openSync(LOG_PATH, "r");
    try {
      const buf = Buffer.alloc(readBytes);
      fs.readSync(fd, buf, 0, readBytes, size - readBytes);
      const all = buf.toString("utf8").trimEnd().split("\n");
      // The first line may be cut mid-way by the byte window.
      const safe = size > readBytes ? all.slice(1) : all;
      return safe.slice(-wanted).join("\n") || "(sem logs ainda)";
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return "(sem logs ainda)";
  }
}

export { LOG_PATH };
