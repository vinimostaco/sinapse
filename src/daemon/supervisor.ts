import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileAsync, binaryOnPath } from "../adapters/cliProbe.js";
import { LOGS_DIR } from "../core/paths.js";

const UNIT_DIR = path.join(os.homedir(), ".config", "systemd", "user");
const UNIT_NAME = "sinapse.service";

/**
 * Rebuilds the command needed to re-invoke this CLI. A dev run needs the
 * interpreter plus the entry script; a Bun-compiled binary is self-contained
 * and must be invoked bare. Inside a compiled binary argv[1] is a path in Bun's
 * embedded filesystem ("/$bunfs/root/bin.js") which only resolves within that
 * process — existsSync() reports it as present, so the prefix is the reliable
 * signal. Passing it to a child would make the child parse it as a command.
 */
export function selfInvocation(args: string[]): { command: string; args: string[] } {
  const exec = process.execPath;
  const script = process.argv[1];
  const isRealScript =
    !!script &&
    !script.startsWith("/$bunfs/") &&
    !script.includes("/$bunfs/") &&
    path.resolve(script) !== path.resolve(exec) &&
    existsSync(script);
  return isRealScript ? { command: exec, args: [script, ...args] } : { command: exec, args };
}

/** Detached spawn — works everywhere, including systemd-less setups. */
export async function spawnDetachedDaemon(): Promise<number> {
  await fs.mkdir(LOGS_DIR, { recursive: true });
  const out = await fs.open(path.join(LOGS_DIR, "daemon.out.log"), "a");

  const { command, args } = selfInvocation(["daemon", "run"]);
  const child = spawn(command, args, {
    detached: true,
    stdio: ["ignore", out.fd, out.fd],
  });
  child.unref();
  // Closing our handle is safe: the child inherited its own descriptor.
  await out.close();
  return child.pid ?? -1;
}

export async function systemdAvailable(): Promise<boolean> {
  if (process.platform !== "linux") return false;
  if (!(await binaryOnPath("systemctl"))) return false;
  try {
    await execFileAsync("systemctl", ["--user", "is-system-running"]);
    return true;
  } catch (err) {
    // is-system-running exits non-zero for "degraded"/"starting" while the
    // user bus still works, so treat any parsed answer as available.
    const stdout = (err as { stdout?: string }).stdout ?? "";
    return /running|degraded|starting/.test(stdout);
  }
}

/** systemd splits ExecStart on whitespace unless each argument is quoted. */
function quoteForSystemd(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export function renderUnitFile(): string {
  const { command, args } = selfInvocation(["daemon", "run"]);
  const execStart = [command, ...args].map(quoteForSystemd).join(" ");
  // `systemd --user` does not read login shell rc files, so the PATH it hands
  // the daemon usually lacks wherever the AI CLI lives (~/.local/bin, volta,
  // nvm, bun). Without this the daemon starts fine and then every single
  // analysis fails with ENOENT looking for `claude`.
  // Quoted because systemd splits Environment= on whitespace and a real PATH
  // contains entries like /mnt/c/Program Files (x86)/... on WSL.
  const inheritedPath = (process.env.PATH ?? "").replace(/"/g, "");
  return `[Unit]
Description=Sinapse - cerebro persistente para IAs de codigo
After=default.target

[Service]
Type=simple
ExecStart=${execStart}
Environment="PATH=${inheritedPath}"
WorkingDirectory=${quoteForSystemd(os.homedir())}
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
`;
}

export async function installSystemdUnit(): Promise<string> {
  await fs.mkdir(UNIT_DIR, { recursive: true });
  const unitPath = path.join(UNIT_DIR, UNIT_NAME);
  await fs.writeFile(unitPath, renderUnitFile(), "utf8");
  await execFileAsync("systemctl", ["--user", "daemon-reload"]);
  await execFileAsync("systemctl", ["--user", "enable", UNIT_NAME]);
  return unitPath;
}

export { UNIT_NAME };
