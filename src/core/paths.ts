import os from "node:os";
import path from "node:path";

/**
 * State directory, overridable via SINAPSE_HOME.
 *
 * The override exists so the test suite (and anyone wanting a second profile)
 * can point somewhere else: these are module-level constants resolved at import
 * time, so redirecting HOME from inside a test file is already too late and the
 * suite would write into the real ~/.sinapse — which a running daemon then
 * picked up as genuine queued work.
 */
export const SINAPSE_HOME = process.env.SINAPSE_HOME ?? path.join(os.homedir(), ".sinapse");
export const CONFIG_PATH = path.join(SINAPSE_HOME, "config.json");
export const STATE_DIR = path.join(SINAPSE_HOME, "state");
export const PROJECTS_STATE_PATH = path.join(STATE_DIR, "projects.json");
export const RELATIONS_STATE_PATH = path.join(STATE_DIR, "relations.json");
export const RELATIONS_STOPLIST_PATH = path.join(STATE_DIR, "relations-stoplist.json");
export const QUEUE_STATE_PATH = path.join(STATE_DIR, "queue.json");
export const LOGS_DIR = path.join(SINAPSE_HOME, "logs");
export const ADAPTERS_DIR = path.join(SINAPSE_HOME, "adapters");
export const DETECTION_CACHE_PATH = path.join(ADAPTERS_DIR, "detection-cache.json");
export const DAEMON_SOCKET_PATH = path.join(SINAPSE_HOME, "daemon.sock");
export const DAEMON_PID_PATH = path.join(SINAPSE_HOME, "daemon.pid");

export const DEFAULT_VAULT_PATH = path.join(os.homedir(), "SinapseVault");

export function projectStateDir(projectId: string): string {
  return path.join(STATE_DIR, projectId);
}

export function projectIndexPath(projectId: string): string {
  return path.join(projectStateDir(projectId), "index.json");
}

/**
 * Expands a leading "~" and resolves to an absolute path. The onboarding text
 * input is a plain field, so a user typing "~/projects" would otherwise reach
 * path.resolve() literally and become "$CWD/~/projects" — a directory that does
 * not exist, silently yielding zero projects.
 */
export function expandUserPath(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return "";
  const expanded =
    trimmed === "~" || trimmed.startsWith("~/")
      ? path.join(os.homedir(), trimmed.slice(1))
      : trimmed;
  return path.resolve(expanded);
}
