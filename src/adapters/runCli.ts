import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/** An unattended daemon must never wait forever on a wedged CLI. */
export const DEFAULT_TIMEOUT_MS = 5 * 60_000;
const MAX_STDOUT_BYTES = 32 * 1024 * 1024;

export interface RunCliOptions {
  cwd: string;
  timeoutMs: number;
}

/**
 * Spawns an engine CLI with the prompt on stdin and a hard deadline.
 *
 * The prompt goes over stdin, never argv: a project's inlined files blow past
 * MAX_ARG_STRLEN (~128KB) and fail with an opaque spawn E2BIG, and anything on
 * argv is world-readable via /proc/<pid>/cmdline while it runs. Arguments are
 * always an array, never a shell string (constitution principle 5).
 */
export function runCli(
  bin: string,
  args: string[],
  input: string,
  opts: RunCliOptions,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd: opts.cwd, stdio: ["pipe", "pipe", "pipe"] });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };

    const timer = setTimeout(() => {
      finish(() => {
        child.kill("SIGKILL");
        reject(new Error(`motor de IA nao respondeu em ${Math.round(opts.timeoutMs / 1000)}s`));
      });
    }, opts.timeoutMs);

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (stdout.length > MAX_STDOUT_BYTES) return;
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      if (stderr.length > 8192) return;
      stderr += chunk;
    });

    child.on("error", (err) => finish(() => reject(err)));
    child.on("close", (code) =>
      finish(() => {
        if (code === 0) resolve(stdout);
        else reject(new Error(`motor de IA saiu com codigo ${code}: ${stderr.trim().slice(0, 300)}`));
      }),
    );

    // The child may exit before reading everything; EPIPE here is not our problem.
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

/**
 * Runs `fn` with a freshly created empty directory as working directory.
 *
 * This is the engine-agnostic half of "the engine doesn't decide what it may
 * read". Claude Code takes `--tools ""` and is verifiably unable to touch the
 * filesystem; the other agentic CLIs have no flag we have validated, so instead
 * we deny them anything worth reading — their file tools are rooted at the
 * working directory, and this one is empty. Sinapse inlines the content it
 * chose into the prompt, so no adapter ever needs the project directory itself.
 *
 * Residual risk, documented rather than hidden: a CLI that reads absolute paths
 * outside its workspace without approval is not stopped by this. Engines with
 * no tool surface at all (Ollama, the direct API adapters) have no such gap.
 */
export async function withEmptyCwd<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sinapse-engine-"));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
