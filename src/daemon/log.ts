import fs from "node:fs";
import path from "node:path";
import { LOGS_DIR } from "../core/paths.js";

const LOG_PATH = path.join(LOGS_DIR, "daemon.log");

export type LogLevel = "info" | "warn" | "error";

export function log(level: LogLevel, message: string): void {
  const line = `${new Date().toISOString()} [${level}] ${message}\n`;
  try {
    fs.mkdirSync(LOGS_DIR, { recursive: true });
    fs.appendFileSync(LOG_PATH, line);
  } catch {
    // A daemon that can't write its log should still keep working.
  }
  if (level === "error") process.stderr.write(line);
}

export function readLog(lines: number): string {
  try {
    const content = fs.readFileSync(LOG_PATH, "utf8").trimEnd().split("\n");
    return content.slice(-lines).join("\n");
  } catch {
    return "(sem logs ainda)";
  }
}

export { LOG_PATH };
