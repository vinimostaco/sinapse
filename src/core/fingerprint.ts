import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { createIgnoreMatcher } from "./ignore.js";

const MAX_FILES = 5000;
const MAX_DEPTH = 12;
/** Above this, hash metadata instead of contents — reading it would dominate the scan. */
const LARGE_FILE_BYTES = 2_000_000;

/**
 * Fingerprints what the project actually contains, so editing the body of a
 * source file counts as a change.
 *
 * This is deliberately NOT the same thing as the AI context (gatherContext),
 * which only inlines a handful of root files to stay inside a token budget.
 * Deriving the change signal from that context meant a user could rewrite every
 * function in src/ and the daemon would see an identical hash and skip the
 * analysis entirely — the whole point of watching the project.
 */
export async function computeSourceFingerprint(projectPath: string): Promise<string> {
  const isIgnored = await createIgnoreMatcher(projectPath);
  const entries: string[] = [];
  let budget = MAX_FILES;

  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > MAX_DEPTH || budget <= 0) return;

    let dirents;
    try {
      dirents = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    dirents.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of dirents) {
      if (budget <= 0) return;
      const full = path.join(dir, entry.name);
      // Symlinks are skipped: following them risks cycles and pulls in trees
      // that are not really part of this project.
      if (entry.isSymbolicLink()) continue;
      if (isIgnored(full, entry.isDirectory())) continue;

      if (entry.isDirectory()) {
        await walk(full, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;

      const rel = path.relative(projectPath, full).split(path.sep).join("/");
      try {
        const stat = await fs.stat(full);
        if (stat.size > LARGE_FILE_BYTES) {
          entries.push(`${rel}:size=${stat.size}:mtime=${stat.mtimeMs}`);
        } else {
          const content = await fs.readFile(full);
          entries.push(`${rel}:${createHash("sha256").update(content).digest("hex")}`);
        }
        budget--;
      } catch {
        // Unreadable or vanished mid-walk — skip rather than fail the scan.
      }
    }
  }

  await walk(projectPath, 0);
  return `sha256:${createHash("sha256").update(entries.join("\n")).digest("hex")}`;
}
