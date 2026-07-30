import { readPackageJsonSafe } from "../scanner.js";

export interface PackageInfo {
  name: string | null;
  /** dependencies + devDependencies merged; devDependencies wins on collision. */
  deps: Record<string, string>;
}

function isRecordOfStrings(value: unknown): value is Record<string, string> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function readPackageInfo(projectPath: string): Promise<PackageInfo> {
  const json = await readPackageJsonSafe(projectPath);
  if (!json) return { name: null, deps: {} };

  const name = typeof json.name === "string" ? json.name : null;
  const deps: Record<string, string> = {
    ...(isRecordOfStrings(json.dependencies) ? json.dependencies : {}),
    ...(isRecordOfStrings(json.devDependencies) ? json.devDependencies : {}),
  };
  return { name, deps };
}
