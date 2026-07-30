export type RelationKind = "package-dependency" | "shared-identifier" | "manual";
export type RelationStatus = "proposed" | "confirmed" | "rejected";

export interface RelationEvidence {
  projectId: string;
  /** Relative to the project root; absent for manual evidence (free text). */
  file?: string;
  line?: number;
  excerpt: string;
  /** Only meaningful for "shared-identifier": which side of the occurrence this is. */
  role?: "write" | "read";
}

export interface ProjectRelation {
  /** relationId(kind, fromProjectId, toProjectId, identifier) — stable across rescans. */
  id: string;
  kind: RelationKind;
  status: RelationStatus;
  /** The project that depends on the other (consumer). */
  fromProjectId: string;
  /** The project being depended on (provider). */
  toProjectId: string;
  /** Package name, shared table/resource name, or a free-form manual label. */
  identifier: string;
  evidence: RelationEvidence[];
  firstDetectedAt: string;
  updatedAt: string;
  source: "heuristic" | "manual";
  /** Required when status === "rejected". */
  rejectionReason?: string;
  /** Set when this relation was born from a rejection's correction — audit only. */
  correctedFromId?: string;
}

export type RelationCandidateInput = Pick<
  ProjectRelation,
  "kind" | "fromProjectId" | "toProjectId" | "identifier" | "evidence"
>;
