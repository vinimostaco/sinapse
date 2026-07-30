import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { createIgnoreMatcher } from "./ignore.js";

const MAX_FILES = 20_000;
const MAX_DEPTH = 12;
/** Above this, sample head+tail instead of reading the whole file. */
const LARGE_FILE_BYTES = 2_000_000;
const LARGE_FILE_SAMPLE_BYTES = 65_536;

export interface FingerprintResult {
  hash: string;
  /** True when MAX_FILES was hit — some files were never inspected. */
  truncated: boolean;
  filesTracked: number;
}

/** Hashes the start and end of a large file instead of its full content. */
async function hashLargeFile(fullPath: string, size: number): Promise<string> {
  const handle = await fs.open(fullPath, "r");
  try {
    const headSize = Math.min(LARGE_FILE_SAMPLE_BYTES, size);
    const head = Buffer.alloc(headSize);
    await handle.read(head, 0, headSize, 0);

    const hash = createHash("sha256").update(head).update(String(size));
    if (size > headSize) {
      const tailSize = Math.min(LARGE_FILE_SAMPLE_BYTES, size - headSize);
      const tail = Buffer.alloc(tailSize);
      await handle.read(tail, 0, tailSize, size - tailSize);
      hash.update(tail);
    }
    return hash.digest("hex");
  } finally {
    await handle.close();
  }
}

/**
 * Fingerprints what the project actually contains, so editing the body of a
 * source file counts as a change.
 *
 * This is deliberately NOT the same thing as the AI context (gatherContext),
 * which only inlines a handful of root files to stay inside a token budget.
 * Deriving the change signal from that context meant a user could rewrite every
 * function in src/ and the daemon would see an identical hash and skip the
 * analysis entirely — the whole point of watching the project.
 *
 * Large files are sampled (head + tail + size) rather than keyed on mtime: mtime
 * is restored by some sync tools on an unrelated content change (a miss) and
 * changes on every checkout/branch switch even when content is identical
 * (a wasted paid re-analysis) — sampling gets both directions right within a
 * bounded read.
 */
export async function computeSourceFingerprint(
  projectPath: string,
  maxFiles = MAX_FILES,
): Promise<FingerprintResult> {
  const isIgnored = await createIgnoreMatcher(projectPath);
  const entries: string[] = [];
  let budget = maxFiles;
  let truncated = false;

  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > MAX_DEPTH) return;
    if (budget <= 0) {
      truncated = true;
      return;
    }

    let dirents;
    try {
      dirents = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    dirents.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of dirents) {
      if (budget <= 0) {
        truncated = true;
        return;
      }
      const full = path.join(dir, entry.name);
      if (isIgnored(full, entry.isDirectory())) continue;

      let kind: "file" | "directory" | "other" = entry.isDirectory()
        ? "directory"
        : entry.isFile()
          ? "file"
          : "other";

      if (entry.isSymbolicLink()) {
        // Files behind a symlink are followed and hashed like any other file —
        // skipping them meant a project whose source lives behind a symlink (or
        // that merely contains one) had a near-constant fingerprint and was
        // never re-analyzed. Symlinked DIRECTORIES are still skipped: unlike
        // scanner.ts, this walk has no visited-set cycle guard.
        const target = await fs.stat(full).catch(() => null);
        kind = target ? (target.isDirectory() ? "directory" : target.isFile() ? "file" : "other") : "other";
        if (kind === "directory") continue;
      }

      if (kind === "directory") {
        await walk(full, depth + 1);
        continue;
      }
      if (kind !== "file") continue;

      const rel = path.relative(projectPath, full).split(path.sep).join("/");
      try {
        const stat = await fs.stat(full);
        const digest =
          stat.size > LARGE_FILE_BYTES
            ? await hashLargeFile(full, stat.size)
            : createHash("sha256").update(await fs.readFile(full)).digest("hex");
        entries.push(`${rel}:${digest}`);
        budget--;
      } catch {
        // Unreadable or vanished mid-walk — skip rather than fail the scan.
      }
    }
  }

  await walk(projectPath, 0);

  return {
    hash: `sha256:${createHash("sha256").update(entries.join("\n")).digest("hex")}`,
    truncated,
    filesTracked: entries.length,
  };
}
