import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import { promisify } from "node:util";

export const execFileAsync = promisify(execFile);

export async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

/** Locates a binary via `which`/`where` — never via a shell string, per constitution principle 5. */
export async function binaryOnPath(bin: string): Promise<string | null> {
  try {
    const finder = process.platform === "win32" ? "where" : "which";
    const { stdout } = await execFileAsync(finder, [bin]);
    const first = stdout.split(/\r?\n/)[0]?.trim();
    return first || null;
  } catch {
    return null;
  }
}
