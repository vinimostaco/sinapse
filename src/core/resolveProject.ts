import { expandUserPath } from "./paths.js";
import type { ProjectRecord } from "./types.js";

/**
 * Resolves a project the way every command accepts one: by name or by path,
 * with `~` expanded.
 *
 * Lives here because the same two lines had been copied into five call sites
 * (`projects remove/consent/revoke/rules`, `export`), and each copy is a place
 * where the accepted spelling can quietly drift apart from the others.
 */
export function findProject(projects: ProjectRecord[], nameOrPath: string): ProjectRecord | null {
  const target = expandUserPath(nameOrPath);
  return projects.find((p) => p.name === nameOrPath || p.path === target) ?? null;
}

/**
 * The projects a command should act on: the one named, or all of them when no
 * name is given. Commands that treat "no argument" as "everything" (consent,
 * export --all) share this so the empty case means the same thing everywhere.
 */
export function selectProjects(
  projects: ProjectRecord[],
  nameOrPath: string | undefined,
): ProjectRecord[] {
  if (nameOrPath === undefined) return projects;
  const found = findProject(projects, nameOrPath);
  return found ? [found] : [];
}
