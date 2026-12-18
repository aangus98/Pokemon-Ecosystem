import { dialogueTranscript } from "../../systems/dialogue.js";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { CampaignRepository, Checkpoint, HistoryDraft, LegacyImport } from "./contracts.js";
import type { WorldSnapshot } from "../worldstate.js";
import type { PendingAction } from "../../engine/actions.js";

/** Read-only import: reject lossy UTF-8 and leave the original file untouched. */
export async function importLegacyFile(repository: CampaignRepository, request: Omit<LegacyImport,"json"|"locator"> & { readonly path: string }): Promise<Checkpoint> {
  const bytes = readFileSync(request.path);
  const json = bytes.toString("utf8");
  if (!Buffer.from(json,"utf8").equals(bytes)) throw new Error("Legacy save is not valid UTF-8.");
  return repository.importLegacy({campaignId:request.campaignId,timelineId:request.timelineId,name:request.name,json,locator:request.path});
}

/** Verify known references beyond the core engine's existing restore validators. */
export function auditLegacyReferences(raw: WorldSnapshot): void {
  const ids = new Set(raw.entities.map(e=>e.id));
  const events = [...raw.events.pending,...raw.events.history.map(r=>r.event)];
  const eventIds = new Set(events.map(e=>e.id));
  const requireId = (id: unknown, label:string) => {
    if (typeof id !== "string" || !ids.has(id)) throw new Error(`Invalid legacy ${label} entity reference: ${String(id)}`);
  };
  for (const e of events) for (const id of e.entityIds) requireId(id,"event");
  function action(a: PendingAction): void {
    requireId(a.request.actorId,"action actor");
    if (a.originId !== null) requireId(a.originId,"action origin");
    if (a.request.kind==="dialogue") requireId(a.request.npcId,"dialogue participant");
    if (a.request.kind==="move") requireId(a.request.destinationId,"action destination");
    if (a.request.kind==="care") requireId(a.request.companionId,"action companion");
    if (a.request.kind==="survey") {
      if (a.request.trackerId !== undefined) requireId(a.request.trackerId,"survey tracker");
      if (a.request.supervisorId !== undefined) requireId(a.request.supervisorId,"survey supervisor");
    }
    for (const interval of a.surveyIntervals ?? []) if (interval.status==="interrupted" && interval.eventId && !eventIds.has(interval.eventId)) throw new Error("Invalid legacy survey event reference.");
  }
  for (const record of raw.actions?.history ?? []) action(record.action);
  if (raw.actions?.pending) action(raw.actions.pending);
  for (const p of raw.relationships?.promises ?? []) {
    requireId(p.makerId,"promise maker"); requireId(p.recipientId,"promise recipient"); requireId(p.locationId,"promise place");
    if (!eventIds.has(p.expiryEventId ?? p.id)) throw new Error("Invalid legacy promise event reference.");
  }
  for (const f of raw.relationships?.favors ?? []) {
    requireId(f.witnessId,"favor witness"); requireId(f.benefactorId,"favor benefactor");
  }
}

/** Only documented engine records are projected; unknown state stays in the exact checkpoint. */
export function legacyHistory(raw: WorldSnapshot, sourceId: string): HistoryDraft[] {
  const rows: HistoryDraft[] = [];
  for (const r of raw.events.history) {
    const payload = r.event.payload;
    const topic = payload && typeof payload==="object" && !Array.isArray(payload) && typeof payload.topic==="string" && payload.topic.trim() ? payload.topic : undefined;
    rows.push({kind:"event",simulationTime:r.processedAt,sourceId,correlationId:r.event.id,eventId:r.event.id,
      entityIds:[...new Set(r.event.entityIds)],payloadJson:JSON.stringify(r),...(topic && {topic})});
  }
  for (const r of raw.actions?.history ?? []) {
    const common = {simulationTime:r.endedAt,actorId:r.action.request.actorId,sourceId,correlationId:r.action.id};
    rows.push({...common,kind:"action",payloadJson:JSON.stringify(r)});
    const transcript=dialogueTranscript(r);
    if(transcript)rows.push({...common,kind:"dialogue",topic:"dialogue",entityIds:[transcript.playerId,transcript.npcId],payloadJson:JSON.stringify(transcript)});
    if (r.roll) rows.push({...common,kind:"roll",payloadJson:JSON.stringify(r.roll)});
  }
  rows.push({kind:"state_change",simulationTime:raw.clock.currentTime,sourceId,correlationId:"legacy-import",payloadJson:JSON.stringify({type:"legacy-import",worldId:raw.metadata.worldId})});
  return rows.sort((a,b)=>a.simulationTime-b.simulationTime);
}

export function legacyDigest(json: string): string {
  return createHash("sha256").update(json,"utf8").digest("hex");
}
