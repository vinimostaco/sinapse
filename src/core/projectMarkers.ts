export interface ProjectMarker {
  id: string;
  /** Exact file/dir name, or a "*.ext" glob (only suffix globs are supported). */
  pattern: string;
  language: string;
}

/**
 * Marker registry used to recognize a directory as a project root. Deliberately
 * conservative — presence of any one marker is enough to stop descending further
 * (see scanner.ts), so false positives here would hide nested real projects.
 */
export const PROJECT_MARKERS: ProjectMarker[] = [
  { id: "git", pattern: ".git", language: "vcs" },
  { id: "node", pattern: "package.json", language: "node" },
  { id: "python-pyproject", pattern: "pyproject.toml", language: "python" },
  { id: "python-setup", pattern: "setup.py", language: "python" },
  { id: "go", pattern: "go.mod", language: "go" },
  { id: "rust", pattern: "Cargo.toml", language: "rust" },
  { id: "maven", pattern: "pom.xml", language: "java" },
  { id: "dotnet-csproj", pattern: "*.csproj", language: "dotnet" },
  { id: "dotnet-sln", pattern: "*.sln", language: "dotnet" },
  { id: "ruby", pattern: "Gemfile", language: "ruby" },
  { id: "php", pattern: "composer.json", language: "php" },
];

/** Presence of any of these means "keep descending" even though this dir is a project root. */
export const WORKSPACE_MARKER_FILES = ["pnpm-workspace.yaml", "lerna.json"];

export const DEFAULT_IGNORE_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "out",
  "__pycache__",
  "target",
  "coverage",
  "vendor",
]);

export function matchesPattern(names: Set<string>, pattern: string): boolean {
  if (pattern.startsWith("*")) {
    const suffix = pattern.slice(1);
    for (const name of names) {
      if (name.endsWith(suffix)) return true;
    }
    return false;
  }
  return names.has(pattern);
}
