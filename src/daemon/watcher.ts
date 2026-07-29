import path from "node:path";
import chokidar, { type FSWatcher } from "chokidar";
import { createIgnoreMatcher, type IgnoreMatcher } from "../core/ignore.js";
import type { ProjectRecord } from "../core/types.js";

export interface WatcherOptions {
  projects: ProjectRecord[];
  /** Never watch the vault itself — writing notes would retrigger scans forever. */
  vaultPath: string;
  onChange: (projectId: string, changedPath: string) => void;
  onError?: (err: Error) => void;
}

/**
 * WSL exposes Windows drives over 9p/DrvFs, where inotify events do not
 * propagate — watching those paths silently never fires. Polling is markedly
 * more expensive, so it is enabled only for the paths that actually need it.
 */
export function needsPolling(projectPath: string): boolean {
  return path.resolve(projectPath).startsWith("/mnt/");
}

export class ProjectWatcher {
  private readonly watchers: FSWatcher[] = [];

  constructor(private readonly opts: WatcherOptions) {}

  async start(): Promise<{ watched: number; polling: string[] }> {
    const vaultResolved = path.resolve(this.opts.vaultPath);
    const polling: string[] = [];

    for (const project of this.opts.projects) {
      const projectPath = path.resolve(project.path);
      const matcher: IgnoreMatcher = await createIgnoreMatcher(projectPath);
      const usePolling = needsPolling(projectPath);
      if (usePolling) polling.push(project.name);

      const watcher = chokidar.watch(projectPath, {
        ignoreInitial: true,
        persistent: true,
        usePolling,
        interval: usePolling ? 2000 : undefined,
        // Editors write in several syscalls; wait for the file to settle so we
        // hash a complete file instead of a half-written one.
        awaitWriteFinish: { stabilityThreshold: 500, pollInterval: 100 },
        ignored: (target: string, stats?: { isDirectory(): boolean }) => {
          const resolved = path.resolve(target);
          if (resolved === vaultResolved || resolved.startsWith(`${vaultResolved}${path.sep}`)) {
            return true;
          }
          return matcher(resolved, stats?.isDirectory() ?? false);
        },
      });

      watcher.on("all", (_event, changedPath) => {
        this.opts.onChange(project.id, path.relative(projectPath, changedPath));
      });
      watcher.on("error", (err) => this.opts.onError?.(err as Error));

      this.watchers.push(watcher);
    }

    return { watched: this.watchers.length, polling };
  }

  async stop(): Promise<void> {
    await Promise.all(this.watchers.map((w) => w.close()));
    this.watchers.length = 0;
  }
}
