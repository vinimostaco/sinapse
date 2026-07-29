import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/** Fresh throwaway directory per test, under the OS temp dir. */
export async function tmpDir(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), `sinapse-${prefix}-`));
}

/**
 * Redirects HOME before importing any module that resolves ~/.sinapse at load
 * time, so tests never read or write the real user state.
 */
export async function isolateHome(): Promise<string> {
  const home = await tmpDir("home");
  process.env.HOME = home;
  return home;
}
