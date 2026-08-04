export type ScanMode = "global" | "selected";
export type ReconcileStrategy = "propose" | "auto";

export interface SinapseConfig {
  schemaVersion: 1;
  scanMode: ScanMode;
  scanRoots: string[];
  vault: {
    /** Filesystem path — used by the Obsidian backend only. */
    path: string;
    created: boolean;
    /**
     * Optional so configs written before Notion existed keep loading as
     * Obsidian. One backend per install: two backends would mean two owners for
     * the same note, and coordinating concurrent writers is an explicit
     * non-objective (spec.md).
     */
    backend?: "obsidian" | "notion";
    notion?: {
      /** Page the Sinapse database lives under; must be shared with the integration. */
      parentPageId: string;
      /** Cached pointer — rediscovered by search when missing or stale. */
      databaseId?: string;
    };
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
  /**
   * Records the one explicit yes that lets the MCP server expose anything at
   * all. Absent means no project is served, whatever the per-project flags say
   * — the same fail-closed default `consented` uses.
   */
  mcp?: { consentedAt: string };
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
  /**
   * Short, user-authored architecture/convention principles for this project —
   * the per-project equivalent of specs/constitution.md. Optional so state
   * files written before this field existed keep loading with no rules.
   */
  rules?: string[];
  /**
   * Directory `sinapse export` writes the agent context files into. Absent until
   * the first export, which defaults it to the project root — the export never
   * decides this silently on the user's behalf a second time.
   */
  exportPath?: string;
  /**
   * sha256 of the region content last exported, per absolute file path.
   *
   * Exists so an edit made inside the Sinapse region of a CLAUDE.md is caught
   * instead of overwritten: outside the vault there is no `sinapse review` to
   * fall back on, so the export refuses and says so. Its presence also marks
   * that Sinapse wrote to that file before, which is what distinguishes "the
   * user deleted our markers" (refuse) from "this file was never ours" (append).
   */
  exportedHashes?: Record<string, string>;
  /**
   * Whether this project may be served over MCP. A separate axis from
   * `consented`, which is about sending code *to* an AI engine: serving a note
   * already generated exposes the project's name, absolute path and
   * architecture to whatever client is connected, which is a different act.
   *
   * Opt-out (`!== false` counts as allowed) because the global consent in
   * `SinapseConfig.mcp` already covered the set; this field only records a
   * project the user pulled back out. Nothing is exposed without that global
   * consent, so the pair still fails closed.
   */
  mcpShared?: boolean;
}

export interface DiscoveredProject {
  path: string;
  name: string;
  markers: string[];
  isWorkspaceMember: boolean;
  /** "origin" remote URL read from .git/config, or null when there's no .git or no remote configured. */
  remoteUrl: string | null;
}
