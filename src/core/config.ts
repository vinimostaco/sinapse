import fs from "node:fs/promises";
import {
  ADAPTERS_DIR,
  CONFIG_PATH,
  LOGS_DIR,
  PROJECTS_STATE_PATH,
  SINAPSE_HOME,
  STATE_DIR,
} from "./paths.js";
import { writeJsonAtomic } from "./atomicWrite.js";
import type { ProjectRecord, SinapseConfig } from "./types.js";

export async function ensureSinapseHome(): Promise<void> {
  await fs.mkdir(SINAPSE_HOME, { recursive: true });
  await fs.mkdir(STATE_DIR, { recursive: true });
  await fs.mkdir(LOGS_DIR, { recursive: true });
  await fs.mkdir(ADAPTERS_DIR, { recursive: true });
}

async function readJson<T>(filePath: string, fallback: T): Promise<T> {
  let raw: string;
  try {
    raw = await fs.readFile(filePath, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw err;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    // A truncated file otherwise surfaced as a bare SyntaxError with no hint of
    // which file was broken or how to recover.
    throw new Error(
      `Arquivo de estado corrompido: ${filePath}. Apague-o e rode \`sinapse\` novamente para reconfigurar.`,
    );
  }
}

export async function loadConfig(): Promise<SinapseConfig | null> {
  return readJson<SinapseConfig | null>(CONFIG_PATH, null);
}

export async function saveConfig(config: SinapseConfig): Promise<void> {
  await ensureSinapseHome();
  await writeJsonAtomic(CONFIG_PATH, config);
}

export async function loadProjects(): Promise<ProjectRecord[]> {
  return readJson<ProjectRecord[]>(PROJECTS_STATE_PATH, []);
}

export async function saveProjects(projects: ProjectRecord[]): Promise<void> {
  await ensureSinapseHome();
  await writeJsonAtomic(PROJECTS_STATE_PATH, projects);
}
