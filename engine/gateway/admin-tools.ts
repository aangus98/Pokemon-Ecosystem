import type { CampaignRepository, Checkpoint, CommitResult, TimelineRef } from "../../saves/persistence/contracts.js";
import type { WorldSnapshot } from "../../saves/worldstate.js";
import { CorrectionError, prepareCorrection } from "../corrections.js";
import type { CorrectionApproval, CorrectionAuthority, CorrectionProposal } from "../corrections.js";
import { diagnoseTimeline } from "../diagnostics.js";
import type { DiagnosticReport } from "../diagnostics.js";
import { SimulationCoordinator } from "../simulation.js";
import { EntityType } from "../types.js";
import { auditWorld } from "../world-audit.js";
import type { WorldAudit } from "../world-audit.js";
import type { GatewayFailure } from "./contracts.js";

type Failure = GatewayFailure;
const fail = (code: Failure["code"], message: string): Failure => ({ status: "rejected", code, message });

export interface AdminSummary {
  readonly status: "available";
  readonly revision: number;
  readonly worldId: string;
  readonly worldName: string;
  readonly date: string;
  readonly simulationTime: number;
  readonly snapshotBytes: number;
  readonly playerId: string | null;
  readonly modules: readonly string[];
  /** Entity counts by type, then by status. */
  readonly entities: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly pendingEvents: number;
  readonly pendingByType: readonly { readonly type: string; readonly count: number }[];
  readonly nextEventAt: string | null;
  readonly pendingAction: string | null;
  readonly canonCorrections: readonly { readonly entityId: string; readonly before: string; readonly after: string; readonly by: string; readonly role: "player" | "admin"; readonly at: string }[];
}
export interface AdminPlace { readonly id: string; readonly name: string; readonly kind: string; readonly parent: string | null }
export interface AdminDiagnostics { readonly status: "available"; readonly timeline: DiagnosticReport; readonly world: WorldAudit | null; readonly ready: boolean }

/** Trusted administrator tools (II.11.3). Only the service calls these, after
 * checking an admin credential's permissions; no player or model path reaches
 * them. Results go to the administrator and never into a player projection. */
export class AdminTools {
  constructor(private readonly repository: Pick<CampaignRepository, "load" | "replay"> & {
    commitCorrection?(approval: CorrectionApproval, authority: CorrectionAuthority): Promise<CommitResult>;
  }) {}

  private async head(scope: TimelineRef): Promise<{ checkpoint: Checkpoint; raw: WorldSnapshot } | Failure> {
    try {
      const checkpoint = await this.repository.load(scope);
      if (!checkpoint) return fail("not_found", "No campaign head.");
      return { checkpoint, raw: JSON.parse(checkpoint.snapshot.json) as WorldSnapshot };
    } catch { return fail("storage_failure", "The campaign could not be read."); }
  }

  async summary(scope: TimelineRef): Promise<AdminSummary | Failure> {
    const head = await this.head(scope);
    if ("status" in head) return head;
    const { checkpoint, raw } = head;
    const dateAt = (t: number) => new Date(Date.parse(raw.clock.startDate) + t * 1000).toISOString();
    const entities: Record<string, Record<string, number>> = {};
    for (const e of raw.entities) { const byType = entities[e.type] ??= {}; byType[e.status] = (byType[e.status] ?? 0) + 1; }
    const pending = raw.events?.pending ?? [], byType = new Map<string, number>();
    for (const e of pending) byType.set(e.type, (byType.get(e.type) ?? 0) + 1);
    const next = pending.reduce<number | null>((m, e) => m === null || e.dueAt < m ? e.dueAt : m, null);
    return {
      status: "available", revision: checkpoint.revision, worldId: checkpoint.snapshot.worldId, worldName: raw.metadata.name,
      date: dateAt(raw.clock.currentTime), simulationTime: raw.clock.currentTime, snapshotBytes: Buffer.byteLength(checkpoint.snapshot.json),
      playerId: raw.playerId, modules: Object.keys(raw.configuration?.modules?.enabled ?? {}).sort(),
      entities, pendingEvents: pending.length,
      pendingByType: [...byType].map(([type, count]) => ({ type, count })).sort((a, b) => b.count - a.count || a.type.localeCompare(b.type)).slice(0, 25),
      nextEventAt: next === null ? null : dateAt(next), pendingAction: raw.actions?.pending ? raw.actions.pending.request.kind : null,
      canonCorrections: (raw.canonRegistry?.corrections ?? []).map(c => ({ entityId: c.entityId, before: c.before, after: c.after, by: c.principalId, role: c.role ?? "player", at: dateAt(c.at) }))
    };
  }

  /** Places an administrator may correct, matched by name. */
  async places(scope: TimelineRef, match?: string): Promise<{ status: "available"; revision: number; places: AdminPlace[]; more: boolean } | Failure> {
    const head = await this.head(scope);
    if ("status" in head) return head;
    const names = new Map(head.raw.entities.map(e => [e.id, e.name]));
    const needle = match?.toLowerCase();
    const all = head.raw.entities.filter(e => (e.type === EntityType.LOCATION || e.type === EntityType.HABITAT) && e.status === "active" && (!needle || e.name.toLowerCase().includes(needle)))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    return { status: "available", revision: head.checkpoint.revision, more: all.length > 200,
      places: all.slice(0, 200).map(e => ({ id: e.id, name: e.name, kind: e.type, parent: e.locationId ? names.get(e.locationId) ?? null : null })) };
  }

  /** Replays the timeline and audits the head world. Read-only. */
  async diagnostics(scope: TimelineRef, maxRevisions = 10_000): Promise<AdminDiagnostics | Failure> {
    let timeline: DiagnosticReport;
    try { timeline = await diagnoseTimeline(this.repository, scope, maxRevisions); }
    catch { return fail("malformed", "Invalid diagnostic limit."); }
    let world: WorldAudit | null = null;
    const head = await this.head(scope);
    if (!("status" in head)) { try { world = auditWorld(SimulationCoordinator.fromSnapshot(head.raw).world); } catch { world = null; } }
    return { status: "available", timeline, world, ready: timeline.ready && !!world && world.issues.length === 0 };
  }

  async previewCorrection(proposal: CorrectionProposal, authority: Extract<CorrectionAuthority, { role: "admin" }>) {
    try {
      const checkpoint = await this.repository.load(proposal, proposal.expectedRevision);
      if (!checkpoint) return fail("not_found", "Correction checkpoint is unavailable.");
      const head = await this.repository.load(proposal);
      if (head?.revision !== proposal.expectedRevision) return fail("revision_conflict", "Campaign state has changed; request a fresh correction preview.");
      return prepareCorrection(checkpoint, proposal, authority).preview;
    } catch (error) {
      if (error instanceof CorrectionError) return fail(error.code, error.message);
      return fail("storage_failure", "Correction could not be prepared.");
    }
  }

  async applyCorrection(approval: CorrectionApproval, authority: Extract<CorrectionAuthority, { role: "admin" }>) {
    if (!this.repository.commitCorrection) return fail("unsupported", "Corrections are unavailable.");
    try {
      const { approvalDigest: _, ...proposal } = approval;
      const checkpoint = await this.repository.load(approval, approval.expectedRevision);
      if (!checkpoint) return fail("not_found", "Correction checkpoint is unavailable.");
      const { preview, commit } = prepareCorrection(checkpoint, proposal, authority);
      const result = await this.repository.commitCorrection(approval, authority);
      if (result.status === "committed" || result.status === "already_committed")
        return { status: result.status, revision: result.checkpoint.revision, proposalId: proposal.proposalId, commandId: commit.commandId, before: preview.before, after: preview.after };
      return fail(result.status === "revision_conflict" ? "revision_conflict" : "storage_failure", result.status === "revision_conflict" ? "Campaign state has changed; request a fresh correction preview." : "Correction could not be committed.");
    } catch (error) {
      if (error instanceof CorrectionError) return fail(error.code, error.message);
      return fail("storage_failure", "Correction could not be committed.");
    }
  }
}
