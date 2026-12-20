import { isDeepStrictEqual } from "node:util";
import { assertModuleContinuity,resolveModules } from "../../engine/modules.js";
import { planModuleUpgrade } from "../../engine/module-upgrade.js";
import type { ModuleUpgradePlan,ModuleUpgradeRequest } from "../../engine/module-upgrade.js";
import { prepareCorrection,CorrectionError } from "../../engine/corrections.js";
import type { CorrectionApproval,CorrectionAuthority } from "../../engine/corrections.js";
import { assertCanonContinuity } from "../../engine/canon.js";
import { createHash } from "node:crypto";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { SimulationCoordinator } from "../../engine/simulation.js";
import type { WorldSnapshot } from "../worldstate.js";
import type {
  CampaignRepository, Checkpoint, CommitCheckpoint, CommitResult, InitializeCampaign,
  SnapshotEnvelope, SourceDraft, TimelineRef, ForkTimeline, LegacyImport, ReplayPage, CommandReceipt, HistoryKind
} from "./contracts.js";
import { inspectSnapshot } from "./contracts.js";
import { assertIdentityContinuity, CheckpointIdentityIndex, validateTimelineRef } from "./identity.js";
import { appendLedger, insertLedgerSource } from "./ledger.js";
import { auditLegacyReferences, legacyDigest, legacyHistory } from "./legacy.js";
import { provisionSqliteSchema } from "./sqlite-schema.js";

type Row = Record<string, SQLOutputValue>;

function text(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) throw new Error(`Invalid ${label}.`);
}

function revision(value: unknown): asserts value is number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new Error("Invalid storage revision.");
}

function exactEnvelope(value: SnapshotEnvelope): SnapshotEnvelope {
  const snapshot = inspectSnapshot(value.json);
  if (snapshot.worldId !== value.worldId || snapshot.snapshotSchemaVersion !== value.snapshotSchemaVersion ||
      snapshot.simulationTime !== value.simulationTime) throw new Error("Checkpoint envelope does not match its JSON.");
  return snapshot;
}

/** Fixed-order tuples avoid object-property ordering effects. JSON payload bytes remain significant. */
function digest(request: CommitCheckpoint): string {
  const { snapshot, sources = [], history } = request;
  const data = [
    request.campaignId, request.timelineId, request.commandId, request.expectedRevision,
    snapshot.worldId, snapshot.snapshotSchemaVersion, snapshot.simulationTime, snapshot.json,
    sources.map(s => [s.sourceId, s.locator, s.contentDigest ?? null, s.sourceJson ?? null]),
    history.map(h => [
      h.kind, h.simulationTime, h.actorId ?? null, h.payloadJson, h.sourceId, h.correlationId,
      h.correctionOf ? [h.correctionOf.campaignId, h.correctionOf.timelineId, h.correctionOf.revision, h.correctionOf.ordinal] : null,
      ...(h.entityIds !== undefined || h.eventId !== undefined || h.topic !== undefined ? [[h.entityIds ?? null,h.eventId ?? null,h.topic ?? null]] : [])
    ])
  ];
  return createHash("sha256").update(JSON.stringify(data)).digest("hex");
}

export interface SqliteRepositoryOptions {
  /** Optional scenario-specific validation, in addition to the core engine restore. */
  readonly validateScenario?: (snapshot: WorldSnapshot) => void;
}

/**
 * Concrete local adapter. The caller owns and closes the connection; do not use
 * it for unrelated writes while a repository operation is in progress.
 * The repository owns each top-level transaction.
 */
export class SqliteCampaignRepository implements CampaignRepository {
  constructor(private readonly db: DatabaseSync, private readonly options: SqliteRepositoryOptions = {}) {
    db.exec("PRAGMA busy_timeout = 5000");
    provisionSqliteSchema(db);
  }

  private atomic<T>(work: () => T): T {
    if (this.db.prepare("PRAGMA foreign_keys").get()?.foreign_keys !== 1) throw new Error("Repository requires foreign key enforcement.");
    // Acquire the writer lock before checking either the receipt or current revision.
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private validateCheckpoint(checkpoint: Checkpoint): CheckpointIdentityIndex {
    const index = new CheckpointIdentityIndex(checkpoint);
    const raw = JSON.parse(checkpoint.snapshot.json) as WorldSnapshot;
    SimulationCoordinator.fromSnapshot(raw);
    this.options.validateScenario?.(raw);
    return index;
  }

  private insertCheckpoint(checkpoint: Checkpoint, index: CheckpointIdentityIndex): void {
    const { campaignId, timelineId, revision, snapshot } = checkpoint;
    this.db.prepare("INSERT INTO checkpoints VALUES (?, ?, ?, ?, ?, ?)")
      .run(campaignId, timelineId, revision, snapshot.snapshotSchemaVersion, snapshot.simulationTime, snapshot.json);
    const upsert = this.db.prepare(`INSERT INTO entities (campaign_id,timeline_id,entity_id,entity_type,name,updated_revision,entity_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(campaign_id,timeline_id,entity_id) DO UPDATE SET
      name=excluded.name, updated_revision=excluded.updated_revision, entity_json=excluded.entity_json`);
    for (const row of index.rows()) upsert.run(row.campaignId, row.timelineId, row.entityId, row.entityType,
      row.name, row.updatedRevision, row.entityJson);
  }

  private read(ref: TimelineRef, requested?: number): Checkpoint | null {
    // Revision zero is the initial state; later revisions require a command receipt.
    // Ignore orphaned low-level checkpoints, never silently promote them.
    const base = `SELECT c.revision,c.snapshot_schema_version,c.simulation_time,c.snapshot_json,a.world_id
      FROM checkpoints c JOIN campaigns a ON a.campaign_id=c.campaign_id
      WHERE c.campaign_id=? AND c.timeline_id=?
      AND (c.revision=0 OR EXISTS (SELECT 1 FROM commands d WHERE d.campaign_id=c.campaign_id
        AND d.timeline_id=c.timeline_id AND d.committed_revision=c.revision))`;
    const row: Row | undefined = requested === undefined
      ? this.db.prepare(base + " ORDER BY c.revision DESC LIMIT 1").get(ref.campaignId, ref.timelineId)
      : this.db.prepare(base + " AND c.revision=?").get(ref.campaignId, ref.timelineId, requested);
    if (!row) return null;
    revision(row.revision);
    if (typeof row.snapshot_json !== "string") throw new Error("Invalid stored checkpoint.");
    const snapshot = inspectSnapshot(row.snapshot_json);
    if (snapshot.worldId !== row.world_id || snapshot.simulationTime !== row.simulation_time ||
        snapshot.snapshotSchemaVersion !== row.snapshot_schema_version) throw new Error("Stored checkpoint metadata does not match JSON.");
    return { campaignId:ref.campaignId, timelineId:ref.timelineId, revision:row.revision, snapshot };
  }

  async initialize(request: InitializeCampaign): Promise<Checkpoint> {
    validateTimelineRef(request);
    text(request.name, "campaign name");
    const checkpoint: Checkpoint = {
      campaignId:request.campaignId, timelineId:request.timelineId, revision:0, snapshot:exactEnvelope(request.snapshot)
    };
    const index = this.validateCheckpoint(checkpoint);
    return this.atomic(() => {
      this.db.prepare("INSERT INTO campaigns VALUES (?, ?, ?)").run(checkpoint.campaignId, request.name, checkpoint.snapshot.worldId);
      this.db.prepare("INSERT INTO timelines VALUES (?, ?, NULL, NULL)").run(checkpoint.campaignId, checkpoint.timelineId);
      this.insertCheckpoint(checkpoint, index);
      this.sealRoot(checkpoint);
      return checkpoint;
    });
  }

  async load(ref: TimelineRef, requested?: number): Promise<Checkpoint | null> {
    validateTimelineRef(ref);
    if (requested !== undefined) revision(requested);
    return this.read(ref, requested);
  }

  private sealRoot(ref: TimelineRef): void {
    this.db.prepare("INSERT OR IGNORE INTO sealed_roots(campaign_id,timeline_id) VALUES (?,?)").run(ref.campaignId,ref.timelineId);
  }

  async fork(request: ForkTimeline): Promise<Checkpoint> {
    validateTimelineRef(request);
    text(request.parentTimelineId, "parent timeline ID");
    revision(request.forkRevision);
    if (request.parentTimelineId === request.timelineId) throw new Error("Fork requires a new timeline.");
    return this.atomic(() => {
      const parent = this.read({campaignId:request.campaignId,timelineId:request.parentTimelineId},request.forkRevision);
      if (!parent) throw new Error("Published parent checkpoint not found.");
      const root: Checkpoint = {campaignId:request.campaignId,timelineId:request.timelineId,revision:0,snapshot:parent.snapshot};
      const index = this.validateCheckpoint(root);
      this.db.prepare("INSERT INTO timelines VALUES (?, ?, ?, ?)").run(root.campaignId,root.timelineId,request.parentTimelineId,request.forkRevision);
      this.insertCheckpoint(root,index);
      this.sealRoot(parent);
      this.sealRoot(root);
      return root;
    });
  }

  async importLegacy(request: LegacyImport): Promise<Checkpoint> {
    validateTimelineRef(request);
    text(request.name,"campaign name");
    text(request.locator,"legacy source locator");
    const root: Checkpoint = {campaignId:request.campaignId,timelineId:request.timelineId,revision:0,snapshot:inspectSnapshot(request.json)};
    const index = this.validateCheckpoint(root);
    const raw = JSON.parse(request.json) as WorldSnapshot;
    auditLegacyReferences(raw);
    const digest = legacyDigest(request.json);
    const sourceId = "legacy-sha256:" + digest;
    const history = legacyHistory(raw,sourceId);
    return this.atomic(() => {
      this.db.prepare("INSERT INTO campaigns VALUES (?, ?, ?)").run(root.campaignId,request.name,root.snapshot.worldId);
      this.db.prepare("INSERT INTO timelines VALUES (?, ?, NULL, NULL)").run(root.campaignId,root.timelineId);
      this.insertCheckpoint(root,index);
      this.addSource(root.campaignId,{sourceId,locator:request.locator,contentDigest:digest});
      appendLedger(this.db,root,0,history);
      this.sealRoot(root);
      return root;
    });
  }

  /** Replay published snapshots in order without rerunning actions or generating dice rolls. */
  async replay(ref: TimelineRef, afterRevision = -1, limit = 50): Promise<ReplayPage> {
    validateTimelineRef(ref);
    if (afterRevision !== -1) revision(afterRevision);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error("Invalid replay page size.");
    const rows = this.db.prepare(`SELECT c.revision FROM checkpoints c WHERE campaign_id=? AND timeline_id=? AND revision>?
      AND (revision=0 OR EXISTS (SELECT 1 FROM commands d WHERE d.campaign_id=c.campaign_id
      AND d.timeline_id=c.timeline_id AND d.committed_revision=c.revision)) ORDER BY revision LIMIT ?`)
      .all(ref.campaignId,ref.timelineId,afterRevision,limit+1);
    const checkpoints = rows.slice(0,limit).map(row=>{
      revision(row.revision);
      const checkpoint = this.read(ref,row.revision);
      if (!checkpoint) throw new Error("Published replay checkpoint disappeared.");
      return checkpoint;
    });
    return {checkpoints,nextAfterRevision:rows.length>limit ? checkpoints.at(-1)!.revision : null};
  }

  /** Reuse identical sources, but never overwrite a provenance record. */
  private addSource(campaignId: string, source: SourceDraft): void {
    text(source.sourceId, "source ID");
    text(source.locator, "source locator");
    if (source.contentDigest !== undefined) text(source.contentDigest, "source digest");
    if (source.sourceJson !== undefined) {
      if (typeof source.sourceJson !== "string") throw new Error("Source payload must be JSON text.");
      JSON.parse(source.sourceJson);
    }
    const prior = this.db.prepare("SELECT locator,content_digest,source_json FROM sources WHERE campaign_id=? AND source_id=?")
      .get(campaignId, source.sourceId);
    if (prior) {
      if (prior.locator !== source.locator || prior.content_digest !== (source.contentDigest ?? null) ||
          prior.source_json !== (source.sourceJson ?? null)) throw new Error("Source identity conflicts with existing provenance.");
      return;
    }
    insertLedgerSource(this.db, { ...source, campaignId });
  }

  async loadCommand(ref:TimelineRef,commandId:string):Promise<CommandReceipt|null>{
    validateTimelineRef(ref);
    text(commandId,"command ID");
    const receipt=this.db.prepare("SELECT committed_revision FROM commands WHERE campaign_id=? AND timeline_id=? AND command_id=?").get(ref.campaignId,ref.timelineId,commandId);
    if(!receipt)return null;
    revision(receipt.committed_revision);
    const checkpoint=this.read(ref,receipt.committed_revision);
    if(!checkpoint)throw new Error("Command receipt has no published checkpoint.");
    const records=this.db.prepare("SELECT kind,actor_id,payload_json,correlation_id FROM history WHERE campaign_id=? AND timeline_id=? AND revision=? ORDER BY ordinal")
      .all(ref.campaignId,ref.timelineId,checkpoint.revision).map(row=>{
        if(typeof row.kind!=="string"||typeof row.payload_json!=="string"||
          (row.actor_id!==null&&typeof row.actor_id!=="string")||(row.correlation_id!==null&&typeof row.correlation_id!=="string"))throw new Error("Invalid stored command history.");
        return {kind:row.kind as HistoryKind,actorId:row.actor_id,payloadJson:row.payload_json,correlationId:row.correlation_id};
      });
    return {checkpoint,records};
  }

  async commit(request: CommitCheckpoint): Promise<CommitResult> {
    return this.commitInternal(request);
  }

  /** Separate trusted player authorization boundary. No caller-supplied snapshot,
   * audit history or arbitrary patch is accepted here. Rebuild from the exact
   * reviewed checkpoint and verify its digest before entering the transaction. */
  async commitCorrection(approval:CorrectionApproval,authority:CorrectionAuthority):Promise<CommitResult>{
    validateTimelineRef(approval);
    revision(approval.expectedRevision);
    const {approvalDigest,...proposal}=approval;
    const base=this.read(approval,approval.expectedRevision);
    if(!base)return {status:"not_found"};
    const prepared=prepareCorrection(base,proposal,authority);
    if(prepared.preview.approvalDigest!==approvalDigest)throw new CorrectionError("approval_mismatch","Correction authorization does not match the preview.");
    return this.commitInternal(prepared.commit,true);
  }

  /** Operator-only (II.11.4): enable optional modules through a reviewed plan.
   * The only change admitted beyond an ordinary commit is the planned manifest. */
  async commitModuleUpgrade(request:ModuleUpgradeRequest):Promise<CommitResult & {plan?:ModuleUpgradePlan}>{
    validateTimelineRef(request);
    revision(request.expectedRevision);
    const base=this.read(request,request.expectedRevision);
    if(!base)return {status:"not_found"};
    const {plan,commit}=planModuleUpgrade(base,request);
    return {...this.commitInternal(commit,false,plan),plan};
  }

  private commitInternal(request: CommitCheckpoint, authorizedCorrection=false, moduleUpgrade?:ModuleUpgradePlan): CommitResult {
    validateTimelineRef(request);
    text(request.commandId, "command ID");
    revision(request.expectedRevision);
    if (!Array.isArray(request.history) || request.history.length === 0) throw new Error("Commit requires ledger history.");
    if (request.sources !== undefined && !Array.isArray(request.sources)) throw new Error("Invalid commit sources.");
    const snapshot = exactEnvelope(request.snapshot);
    const requestDigest = digest(request);
    return this.atomic(() => {
      const prior = this.db.prepare("SELECT request_digest,committed_revision FROM commands WHERE campaign_id=? AND timeline_id=? AND command_id=?")
        .get(request.campaignId, request.timelineId, request.commandId);
      // Check receipts before optimistic revision: a retry can arrive much later.
      if (prior) {
        if (prior.request_digest !== requestDigest) return { status:"command_conflict" };
        revision(prior.committed_revision);
        const checkpoint = this.read(request, prior.committed_revision);
        if (!checkpoint) throw new Error("Command receipt has no checkpoint.");
        return { status:"already_committed", checkpoint };
      }
      const latest = this.read(request);
      if (!latest) return { status:"not_found" };
      if (latest.revision !== request.expectedRevision) return { status:"revision_conflict", currentRevision:latest.revision };
      if (JSON.parse(snapshot.json).clock.startDate !== JSON.parse(latest.snapshot.json).clock.startDate) throw new Error("Campaign calendar cannot change.");
      if (snapshot.simulationTime < latest.snapshot.simulationTime) throw new Error("Checkpoint time cannot move backward.");
      const nextRevision = latest.revision + 1;
      revision(nextRevision);
      const next: Checkpoint = {
        campaignId:request.campaignId, timelineId:request.timelineId, revision:nextRevision, snapshot
      };
      const previousIndex = new CheckpointIdentityIndex(latest);
      const nextIndex = this.validateCheckpoint(next);
      assertIdentityContinuity(previousIndex, nextIndex);
      const oldWorld=JSON.parse(latest.snapshot.json) as WorldSnapshot,newWorld=JSON.parse(snapshot.json) as WorldSnapshot;
      if(moduleUpgrade){
        if(!isDeepStrictEqual(resolveModules(oldWorld.configuration?.modules).manifest(),moduleUpgrade.before)||!isDeepStrictEqual(newWorld.configuration?.modules,moduleUpgrade.after))
          throw new Error("Module upgrade does not match its plan.");
      }else assertModuleContinuity(oldWorld.configuration?.modules,newWorld.configuration?.modules);
      if(!isDeepStrictEqual(oldWorld.characterProfile,newWorld.characterProfile))
        throw new Error("Player character origin cannot change in an ordinary commit.");
      if(!isDeepStrictEqual(oldWorld.legacyChronicle,newWorld.legacyChronicle))
        throw new Error("The legacy chronicle cannot change in an ordinary commit.");
      if(!isDeepStrictEqual(oldWorld.startingReview,newWorld.startingReview))
        throw new Error("Starting allocations and review cannot change in an ordinary commit.");
      if(!authorizedCorrection)assertCanonContinuity(oldWorld.canonRegistry,newWorld.canonRegistry,oldWorld.entities,newWorld.entities,latest.snapshot.simulationTime,snapshot.simulationTime,request.commandId);
      for (const entry of request.history) {
        if (entry.simulationTime < latest.snapshot.simulationTime || entry.simulationTime > snapshot.simulationTime) {
          throw new Error("Ledger time is outside the committed simulation interval.");
        }
      }
      for (const source of request.sources ?? []) this.addSource(next.campaignId, source);
      this.insertCheckpoint(next, nextIndex);
      appendLedger(this.db, next, next.revision, request.history);
      // Receipt is written last; it seals the ledger revision.
      this.db.prepare("INSERT INTO commands VALUES (?, ?, ?, ?, ?)")
        .run(next.campaignId,next.timelineId,request.commandId,requestDigest,next.revision);
      return { status:"committed", checkpoint:next };
    });
  }
}
