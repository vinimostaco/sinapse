import { createHash } from "node:crypto";
import path from "node:path";

/**
 * Stable id derived from the absolute path so re-scanning never mints a new
 * id for the same project (used as the vault subpath and state-dir name).
 */
export function projectIdFor(projectPath: string): string {
  const abs = path.resolve(projectPath);
  const slug = path
    .basename(abs)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  const shortHash = createHash("sha256").update(abs).digest("hex").slice(0, 8);
  return `${slug || "project"}-${shortHash}`;
}
