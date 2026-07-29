import fs from "node:fs/promises";
import path from "node:path";

/**
 * Writes via a temp file + rename so a crash or a racing external writer
 * (e.g. a synced vault folder) never leaves a half-written file behind.
 */
let writeCounter = 0;

export async function writeFileAtomic(filePath: string, content: string): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  // The temp name must be unique per call, not per process: two concurrent
  // writes to the same target (two projects finishing in one tick) would
  // otherwise share a temp path, and the loser's rename fails with ENOENT
  // after the winner already moved it — or worse, interleaved writes produce
  // a truncated file.
  const unique = `${process.pid}.${Date.now().toString(36)}.${writeCounter++}`;
  const tmp = path.join(dir, `.${path.basename(filePath)}.${unique}.tmp`);
  try {
    await fs.writeFile(tmp, content, "utf8");
    await fs.rename(tmp, filePath);
  } catch (err) {
    await fs.unlink(tmp).catch(() => {});
    throw err;
  }
}

export async function writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
  await writeFileAtomic(filePath, JSON.stringify(data, null, 2) + "\n");
}
