import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { HistoryDraft, HistoryKind, HistoryRef, SourceDraft, TimelineRef } from "./contracts.js";
import { validateTimelineRef } from "./identity.js";

export interface LedgerSource extends SourceDraft {
  readonly campaignId: string;
}

export interface LedgerRecord extends HistoryRef, HistoryDraft {}

const kinds = new Set<HistoryKind>(["command", "outcome", "action", "event", "roll", "dialogue", "state_change", "knowledge", "transaction", "correction"]);

function text(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) throw new Error(`Invalid ${label}.`);
}

function integer(value: unknown, label: string): asserts value is number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new Error(`Invalid ${label}.`);
}

function checkJson(value: unknown): asserts value is string {
  if (typeof value !== "string") throw new Error("Ledger payload must be JSON text.");
  JSON.parse(value);
}

/** A source is an immutable campaign-scoped provenance record. */
export function insertLedgerSource(db: DatabaseSync, source: LedgerSource): void {
  if (db.prepare("PRAGMA foreign_keys").get()?.foreign_keys !== 1) throw new Error("Ledger requires foreign key enforcement.");
  text(source.campaignId, "campaign ID");
  text(source.sourceId, "source ID");
  text(source.locator, "source locator");
  if (source.contentDigest !== undefined) text(source.contentDigest, "content digest");
  if (source.sourceJson !== undefined) checkJson(source.sourceJson);
  db.prepare("INSERT INTO sources (campaign_id, source_id, locator, content_digest, source_json) VALUES (?, ?, ?, ?, ?)")
    .run(source.campaignId, source.sourceId, source.locator, source.contentDigest ?? null, source.sourceJson ?? null);
}

/**
 * Append a chronological batch to an existing checkpoint, without changing game state.
 * An inner savepoint makes the batch all-or-nothing and permits a caller-owned
 * transaction in II.1.5. This does not commit a simulation command or seal a revision.
 */
export function appendLedger(
  db: DatabaseSync, scope: TimelineRef, revision: number, drafts: readonly HistoryDraft[]
): readonly LedgerRecord[] {
  validateTimelineRef(scope);
  integer(revision, "ledger revision");
  if (db.prepare("PRAGMA foreign_keys").get()?.foreign_keys !== 1) throw new Error("Ledger requires foreign key enforcement.");
  if (!Array.isArray(drafts) || drafts.length === 0) throw new Error("Ledger batch cannot be empty.");
  for (const draft of drafts) {
    if (!draft || !kinds.has(draft.kind)) throw new Error("Invalid ledger kind.");
    integer(draft.simulationTime, "ledger time");
    text(draft.sourceId, "source ID");
    text(draft.correlationId, "correlation ID");
    if (draft.actorId !== undefined) text(draft.actorId, "actor ID");
    checkJson(draft.payloadJson);
    if (draft.eventId !== undefined) text(draft.eventId, "event ID");
    if (draft.topic !== undefined) text(draft.topic, "topic");
    if (draft.entityIds !== undefined) {
      if (!Array.isArray(draft.entityIds) || new Set(draft.entityIds).size !== draft.entityIds.length) throw new Error("Invalid history subjects.");
      for (const entityId of draft.entityIds) text(entityId, "subject ID");
    }
    if ((draft.kind === "correction") !== (draft.correctionOf !== undefined)) throw new Error("Only a correction may reference an earlier ledger record.");
    if (draft.correctionOf) {
      const target = draft.correctionOf;
      if (target.campaignId !== scope.campaignId || target.timelineId !== scope.timelineId) throw new Error("Correction crosses timeline scope.");
      integer(target.revision, "correction revision");
      integer(target.ordinal, "correction ordinal");
    }
  }

  // Unique savepoint name allows callers to own another savepoint/transaction.
  const savepoint = "ledger_" + randomUUID().replaceAll("-", "");
  db.exec(`SAVEPOINT ${savepoint}`);
  try {
    const next = db.prepare("SELECT COALESCE(MAX(ordinal) + 1, 0) AS next FROM history WHERE campaign_id=? AND timeline_id=? AND revision=?")
      .get(scope.campaignId, scope.timelineId, revision)?.next;
    integer(next, "next ledger ordinal");
    const insert = db.prepare(`INSERT INTO history (
      campaign_id, timeline_id, revision, ordinal, kind, simulation_time, actor_id,
      source_id, payload_json, correlation_id, correction_revision, correction_ordinal, event_id, topic
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const subject = db.prepare("INSERT INTO history_entities VALUES (?, ?, ?, ?, ?)");
    const records: LedgerRecord[] = [];
    for (const [offset, draft] of drafts.entries()) {
      const ordinal = next + offset;
      integer(ordinal, "ledger ordinal");
      insert.run(scope.campaignId, scope.timelineId, revision, ordinal, draft.kind,
        draft.simulationTime, draft.actorId ?? null, draft.sourceId, draft.payloadJson,
        draft.correlationId, draft.correctionOf?.revision ?? null, draft.correctionOf?.ordinal ?? null, draft.eventId ?? null, draft.topic ?? null);
      for (const id of draft.entityIds ?? []) subject.run(scope.campaignId, scope.timelineId, revision, ordinal, id);
      const target = draft.correctionOf;
      records.push({
        campaignId: scope.campaignId, timelineId: scope.timelineId, revision, ordinal,
        kind: draft.kind, simulationTime: draft.simulationTime, sourceId: draft.sourceId,
        correlationId: draft.correlationId, payloadJson: draft.payloadJson,
        ...(draft.actorId !== undefined && { actorId: draft.actorId }),
        ...(draft.eventId !== undefined && { eventId: draft.eventId }),
        ...(draft.topic !== undefined && { topic: draft.topic }),
        ...(draft.entityIds !== undefined && { entityIds: [...draft.entityIds] }),
        ...(target && { correctionOf: {
          campaignId: target.campaignId, timelineId: target.timelineId,
          revision: target.revision, ordinal: target.ordinal
        } })
      });
    }
    db.exec(`RELEASE SAVEPOINT ${savepoint}`);
    return records;
  } catch (error) {
    db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
    db.exec(`RELEASE SAVEPOINT ${savepoint}`);
    throw error;
  }
}
