import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/** Fresh throwaway directory per test, under the OS temp dir. */
export async function tmpDir(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), `sinapse-${prefix}-`));
}
