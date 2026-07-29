export interface AdapterDetection {
  installed: boolean;
  version?: string;
  authStatus?: "authenticated" | "unauthenticated" | "unknown";
  /** How sure detect() is that invoke() will actually work, not just that a binary exists. */
  confidence: "high" | "medium" | "low";
  /** Whether calling this engine can incur a real bill — surfaced in onboarding/dashboard. */
  canIncurCost: boolean;
  notes?: string;
}

export interface AnalysisSection {
  heading: string;
  body: string;
}

export interface AnalysisResult {
  summary: string;
  sections: AnalysisSection[];
  /** Names of related modules/notes the engine thinks this one should link to. */
  links: string[];
}

export interface InvokeContext {
  projectName: string;
  projectPath: string;
  files: Array<{ path: string; content: string }>;
  /** Hard deadline for the call; adapters must not block a daemon forever. */
  timeoutMs?: number;
}

export interface AiEngineAdapter {
  id: string;
  displayName: string;
  /** Cheap, side-effect-free probe of whether this engine is usable right now. */
  detect(): Promise<AdapterDetection>;
  /** Drives the engine non-interactively and returns structured analysis output. */
  invoke(promptSpec: string, context: InvokeContext): Promise<AnalysisResult>;
}
