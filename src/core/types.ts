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
  };
  reconcileStrategy: ReconcileStrategy;
  concurrency: number;
}

export interface ProjectRecord {
  id: string;
  path: string;
  name: string;
  enabledAt: string;
  vaultSubpath: string;
  lastFullScan: string | null;
}

export interface DiscoveredProject {
  path: string;
  name: string;
  markers: string[];
  isWorkspaceMember: boolean;
}
