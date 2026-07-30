export type ScanMode = "global" | "selected";
export type ReconcileStrategy = "propose" | "auto";

export interface SinapseConfig {
  schemaVersion: 1;
  scanMode: ScanMode;
  scanRoots: string[];
  vault: {
    path: string;
    created: boolean;
  };
  aiEngine: {
    adapterId: string;
    /**
     * Engines tried, in order, when the primary one fails — a missing CLI, a
     * rejected key, a stopped server, an empty or malformed reply. Optional so
     * configs written before chaining existed keep loading as a single engine.
     */
    fallbackIds?: string[];
  };
  reconcileStrategy: ReconcileStrategy;
  concurrency: number;
  /** Optional so configs written by earlier versions keep loading. */
  daemon?: {
    debounceMs?: number;
    maxInvocationsPerHour?: number;
  };
}

export const DAEMON_DEFAULTS = {
  debounceMs: 5000,
  maxInvocationsPerHour: 30,
  tickIntervalMs: 1000,
} as const;

export interface ProjectRecord {
  id: string;
  path: string;
  name: string;
  enabledAt: string;
  vaultSubpath: string;
  lastFullScan: string | null;
  /**
   * Whether the user explicitly agreed to this project's code being sent to the
   * AI engine. Optional so state files written before this field existed keep
   * loading; treated as false (not sent) until proven true — see
   * cli/commands/scan.ts and daemon/server.ts, which both refuse to analyze an
   * unconsented project rather than defaulting to "yes".
   */
  consented?: boolean;
}

export interface DiscoveredProject {
  path: string;
  name: string;
  markers: string[];
  isWorkspaceMember: boolean;
  /** "origin" remote URL read from .git/config, or null when there's no .git or no remote configured. */
  remoteUrl: string | null;
}
