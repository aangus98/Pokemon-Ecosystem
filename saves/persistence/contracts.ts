/**
 * Storage-facing contract. The simulation does not depend on a database driver.
 * Revisions are storage versions, independent of the simulation turn counter.
 */
export const PERSISTENCE_SCHEMA_VERSION = 5;
export const WORLD_SNAPSHOT_SCHEMA_VERSION = 3;

export interface TimelineRef {
  readonly campaignId: string;
  readonly timelineId: string;
}

export interface SnapshotEnvelope {
  readonly worldId: string;
  readonly snapshotSchemaVersion: number;
  readonly simulationTime: number;
  /** Complete JSON checkpoint, including scenario-specific and unknown fields. */
  readonly json: string;
}

export interface Checkpoint extends TimelineRef {
  readonly revision: number;
  readonly snapshot: SnapshotEnvelope;
}

export type HistoryKind =
  | "command" | "outcome" | "action" | "event" | "roll" | "dialogue" | "state_change"
  | "knowledge" | "transaction" | "correction";

export interface HistoryRef extends TimelineRef {
  readonly revision: number;
  readonly ordinal: number;
}

export interface HistoryDraft {
  readonly kind: HistoryKind;
  readonly simulationTime: number;
  readonly actorId?: string;
  readonly payloadJson: string;
  readonly sourceId: string;
  readonly correlationId: string;
  readonly correctionOf?: HistoryRef;
  readonly entityIds?: readonly string[];
  readonly eventId?: string;
  readonly topic?: string;
}

export interface InitializeCampaign extends TimelineRef {
  readonly name: string;
  readonly snapshot: SnapshotEnvelope;
}

/** Source IDs are scoped to the campaign of the commit. */
export interface SourceDraft {
  readonly sourceId: string;
  readonly locator: string;
  readonly contentDigest?: string;
  readonly sourceJson?: string;
}

export interface CommitCheckpoint extends TimelineRef {
  readonly expectedRevision: number;
  readonly commandId: string;
  readonly snapshot: SnapshotEnvelope;
  readonly history: readonly HistoryDraft[];
  readonly sources?: readonly SourceDraft[];
}

export type CommitResult =
  | { readonly status: "committed" | "already_committed"; readonly checkpoint: Checkpoint }
  | { readonly status: "revision_conflict"; readonly currentRevision: number }
  | { readonly status: "command_conflict" | "not_found" };

export interface ForkTimeline extends TimelineRef {
  readonly parentTimelineId: string;
  readonly forkRevision: number;
}

export interface LegacyImport extends TimelineRef {
  readonly name: string;
  readonly json: string;
  readonly locator: string;
}

export interface ReplayPage {
  readonly checkpoints: readonly Checkpoint[];
  readonly nextAfterRevision: number | null;
}

/** Trusted receipt lookup; never expose raw ledger payloads directly to the player. */
export interface CommandReceipt {
  readonly checkpoint:Checkpoint;
  readonly records:readonly {readonly kind:HistoryKind;readonly actorId:string|null;readonly payloadJson:string;readonly correlationId:string|null}[];
}

export interface CampaignRepository {
  /** Create revision zero; fail if the campaign or root timeline already exists. */
  initialize(request: InitializeCampaign): Promise<Checkpoint>;
  /** No revision means the latest committed checkpoint. Never cross timelines. */
  load(ref: TimelineRef, revision?: number): Promise<Checkpoint | null>;
  /**
   * Commit the entire checkpoint and its history at expectedRevision + 1.
   * Adapters must atomically reject stale revisions or conflicting command IDs;
   * repeating the identical command returns its original committed checkpoint.
   * A failed commit must publish neither state nor history.
   */
  commit(request: CommitCheckpoint): Promise<CommitResult>;
  loadCommand(ref:TimelineRef,commandId:string):Promise<CommandReceipt|null>;
  fork(request: ForkTimeline): Promise<Checkpoint>;
  importLegacy(request: LegacyImport): Promise<Checkpoint>;
  replay(ref: TimelineRef, afterRevision?: number, limit?: number): Promise<ReplayPage>;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validate the storage envelope without reconstructing or rewriting the world.
 * This is not gameplay validation; the engine still validates domain state.
 * Retain the exact input JSON (including unrecognized scenario fields).
 */
export function inspectSnapshot(json: string): SnapshotEnvelope {
  const value: unknown = JSON.parse(json);
  if (!record(value) || !record(value.metadata) || !record(value.clock)) {
    throw new Error("Invalid checkpoint envelope.");
  }
  const { worldId, schemaVersion } = value.metadata;
  const { currentTime } = value.clock;
  if (
    typeof worldId !== "string" || worldId.trim().length === 0 ||
    schemaVersion !== WORLD_SNAPSHOT_SCHEMA_VERSION ||
    typeof currentTime !== "number" || !Number.isSafeInteger(currentTime) || currentTime < 0
  ) throw new Error("Invalid or unsupported checkpoint metadata.");
  return { worldId, snapshotSchemaVersion: schemaVersion, simulationTime: currentTime, json };
}
