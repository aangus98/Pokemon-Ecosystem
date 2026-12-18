import { createHash } from "node:crypto";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { HistoryKind, HistoryRef, TimelineRef } from "./contracts.js";
import { validateTimelineRef } from "./identity.js";

export interface HistoryCursor extends TimelineRef {
  readonly queryKey: string;
  readonly throughRevision: number;
  readonly depth: number;
  readonly revision: number;
  readonly ordinal: number;
}
export interface HistoryQuery extends TimelineRef {
  readonly entityId?: string;
  readonly eventId?: string;
  readonly topic?: string;
  readonly kind?: HistoryKind;
  /** Inclusive in-world ISO timestamp/date, not real time. */
  readonly fromDate?: string;
  readonly throughDate?: string;
  readonly fromTime?: number;
  readonly throughTime?: number;
  readonly limit?: number;
  readonly after?: HistoryCursor;
  /** Include ancestor history only through each fork's source revision (default true). */
  readonly includeAncestors?: boolean;
}
export interface RetrievedHistory extends HistoryRef {
  readonly kind: HistoryKind;
  readonly simulationTime: number;
  readonly inWorldDate: string;
  readonly actorId: string | null;
  readonly entityIds: readonly string[];
  readonly eventId: string | null;
  readonly topic: string | null;
  readonly correlationId: string | null;
  readonly payloadJson: string;
  readonly source: {sourceId:string; locator:string; contentDigest:string|null; sourceJson:string|null} | null;
  readonly correctionOf: HistoryRef | null;
}
export interface HistoryPage {
  readonly records: readonly RetrievedHistory[];
  readonly next: HistoryCursor | null;
}

function nonnegative(value: unknown, label:string): number {
  if (typeof value!=="number" || !Number.isSafeInteger(value) || value<0) throw new Error(`Invalid ${label}.`);
  return value;
}
function stringValue(value: unknown, label:string): string {
  if (typeof value!=="string" || !value.trim()) throw new Error(`Invalid ${label}.`);
  return value;
}
function nullable(value: unknown): string | null {
  if (value===null) return null;
  if (typeof value!=="string") throw new Error("Invalid stored text.");
  return value;
}
const kinds = new Set(["command","outcome","action","event","roll","dialogue","state_change","knowledge","transaction","correction"]);

/**
 * Trusted GM-facing retrieval. It does not authorize character/player visibility.
 * Each row keeps the original timeline reference and source. Ancestor records are
 * bounded by immutable fork revisions, never by the ancestor's current head.
 */
export class CampaignHistoryReader {
  constructor(private readonly db: DatabaseSync) {}
  private head(ref:TimelineRef): number | null {
    const row = this.db.prepare(`SELECT MAX(c.revision) AS head FROM checkpoints c WHERE c.campaign_id=? AND c.timeline_id=?
      AND (c.revision=0 OR EXISTS(SELECT 1 FROM commands d WHERE d.campaign_id=c.campaign_id
       AND d.timeline_id=c.timeline_id AND d.committed_revision=c.revision))`).get(ref.campaignId,ref.timelineId);
    return row?.head===null || row?.head===undefined ? null : nonnegative(row.head,"head revision");
  }

  query(query:HistoryQuery): HistoryPage {
    validateTimelineRef(query);
    const limit = query.limit ?? 50;
    if (!Number.isSafeInteger(limit)||limit<1||limit>100) throw new Error("Invalid history page size.");
    for (const [label,value] of [["entity ID",query.entityId],["event ID",query.eventId],["topic",query.topic]] as const) {
      if (value!==undefined) stringValue(value,label);
    }
    if (query.kind!==undefined && !kinds.has(query.kind)) throw new Error("Invalid history kind.");
    const key = createHash("sha256").update(JSON.stringify([query.campaignId,query.timelineId,query.entityId??null,query.eventId??null,query.topic??null,query.kind??null,
      query.fromDate??null,query.throughDate??null,query.fromTime??null,query.throughTime??null,query.includeAncestors!==false])).digest("hex");
    const cursor = query.after;
    if (cursor && (cursor.campaignId!==query.campaignId||cursor.timelineId!==query.timelineId||cursor.queryKey!==key)) throw new Error("History cursor does not match query.");
    if (cursor) {
      nonnegative(cursor.depth,"cursor depth"); nonnegative(cursor.revision,"cursor revision"); nonnegative(cursor.ordinal,"cursor ordinal");
    }
    const head = this.head(query);
    if (head===null) return {records:[],next:null};
    const throughRevision = cursor ? nonnegative(cursor.throughRevision,"cursor head") : head;
    if (throughRevision>head) throw new Error("History cursor exceeds published head.");
    const root = this.db.prepare("SELECT snapshot_json FROM checkpoints WHERE campaign_id=? AND timeline_id=? AND revision=0").get(query.campaignId,query.timelineId);
    const start = Date.parse(JSON.parse(stringValue(root?.snapshot_json,"root checkpoint")).clock.startDate);
    if (!Number.isFinite(start)) throw new Error("Invalid campaign calendar.");
    let from = query.fromTime===undefined ? 0 : nonnegative(query.fromTime,"start time");
    let through = query.throughTime===undefined ? Number.MAX_SAFE_INTEGER : nonnegative(query.throughTime,"end time");
    if (query.fromDate!==undefined) {
      const date = Date.parse(query.fromDate);
      if (!Number.isFinite(date)) throw new Error("Invalid start date.");
      from = Math.max(from,Math.ceil((date-start)/1000));
    }
    if (query.throughDate!==undefined) {
      const date = Date.parse(query.throughDate);
      if (!Number.isFinite(date)) throw new Error("Invalid end date.");
      through = Math.min(through,Math.floor((date-start)/1000));
    }
    if (from>through) return {records:[],next:null};

    // Build explicit, bounded lineage rather than traverse untrusted/cyclic SQL lineage.
    const chain:{timelineId:string;through:number;depth:number}[]=[];
    const visited=new Set<string>();
    let timelineId=query.timelineId, max=throughRevision;
    while (true) {
      if (visited.has(timelineId)||chain.length>=1000) throw new Error("Invalid or excessive timeline lineage.");
      visited.add(timelineId);
      chain.push({timelineId,through:max,depth:chain.length});
      const parent=this.db.prepare("SELECT parent_timeline_id,fork_revision FROM timelines WHERE campaign_id=? AND timeline_id=?")
        .get(query.campaignId,timelineId);
      if (!parent) throw new Error("Missing timeline lineage.");
      if (query.includeAncestors===false||parent.parent_timeline_id===null) break;
      timelineId=stringValue(parent.parent_timeline_id,"parent timeline");
      max=nonnegative(parent.fork_revision,"fork revision");
      const parentHead=this.head({campaignId:query.campaignId,timelineId});
      if (parentHead===null||max>parentHead) throw new Error("Unpublished fork checkpoint.");
    }
    if (cursor && (!chain[cursor.depth]||cursor.revision>chain[cursor.depth]!.through)) throw new Error("Cursor outside lineage.");
    const args:SQLInputValue[]=chain.flatMap(x=>[x.timelineId,x.through,x.depth]);
    const filters=["h.campaign_id=?","h.simulation_time>=?","h.simulation_time<=?",
      "(h.revision=0 OR EXISTS(SELECT 1 FROM commands d WHERE d.campaign_id=h.campaign_id AND d.timeline_id=h.timeline_id AND d.committed_revision=h.revision))"];
    args.push(query.campaignId,from,through);
    if (query.entityId!==undefined) {
      filters.push("(h.actor_id=? OR EXISTS(SELECT 1 FROM history_entities e WHERE e.campaign_id=h.campaign_id AND e.timeline_id=h.timeline_id AND e.revision=h.revision AND e.ordinal=h.ordinal AND e.entity_id=?))");
      args.push(query.entityId,query.entityId);
    }
    const event = "COALESCE(h.event_id, CASE WHEN h.kind='event' THEN json_extract(h.payload_json,'$.event.id') END)";
    const topic = "COALESCE(h.topic,json_extract(h.payload_json,'$.topic'),json_extract(h.payload_json,'$.event.payload.topic'))";
    if (query.eventId!==undefined) {filters.push(event+"=?");args.push(query.eventId);}
    if (query.topic!==undefined) {filters.push(topic+"=?");args.push(query.topic);}
    if (query.kind!==undefined) {filters.push("h.kind=?");args.push(query.kind);}
    if (cursor) {
      filters.push("(l.depth<? OR (l.depth=? AND (h.revision>? OR (h.revision=? AND h.ordinal>?))))");
      args.push(cursor.depth,cursor.depth,cursor.revision,cursor.revision,cursor.ordinal);
    }
    args.push(limit+1);
    const rows=this.db.prepare(`WITH lineage(timeline_id,max_revision,depth) AS (VALUES ${chain.map(()=>"(?,?,?)").join(",")})
      SELECT h.*,l.depth,${event} AS resolved_event,${topic} AS resolved_topic,s.locator,s.content_digest,s.source_json,
      (SELECT json_group_array(entity_id) FROM history_entities e WHERE e.campaign_id=h.campaign_id AND e.timeline_id=h.timeline_id AND e.revision=h.revision AND e.ordinal=h.ordinal) AS subjects
      FROM lineage l JOIN history h ON h.timeline_id=l.timeline_id AND h.revision<=l.max_revision
      LEFT JOIN sources s ON s.campaign_id=h.campaign_id AND s.source_id=h.source_id
      WHERE ${filters.join(" AND ")} ORDER BY l.depth DESC,h.revision,h.ordinal LIMIT ?`).all(...args);
    const records=rows.slice(0,limit).map((r):RetrievedHistory=>{
      const ref={campaignId:query.campaignId,timelineId:stringValue(r.timeline_id,"timeline"),revision:nonnegative(r.revision,"revision"),ordinal:nonnegative(r.ordinal,"ordinal")};
      const time=nonnegative(r.simulation_time,"simulation time");
      // Unknown older payload metadata is returned as null, not guessed.
      const inferredEvent=typeof r.resolved_event==="string" ? r.resolved_event : null;
      const inferredTopic=typeof r.resolved_topic==="string" ? r.resolved_topic : null;
      return {...ref,kind:stringValue(r.kind,"kind") as HistoryKind,simulationTime:time,inWorldDate:new Date(start+time*1000).toISOString(),
        actorId:nullable(r.actor_id),entityIds:JSON.parse(stringValue(r.subjects,"subjects")),eventId:inferredEvent,topic:inferredTopic,
        correlationId:nullable(r.correlation_id),payloadJson:typeof r.payload_json==="string"?r.payload_json:stringValue(r.payload_json,"payload"),
        source:r.source_id===null?null:{sourceId:stringValue(r.source_id,"source"),locator:stringValue(r.locator,"locator"),contentDigest:nullable(r.content_digest),sourceJson:nullable(r.source_json)},
        correctionOf:r.correction_revision===null?null:{campaignId:ref.campaignId,timelineId:ref.timelineId,revision:nonnegative(r.correction_revision,"correction revision"),ordinal:nonnegative(r.correction_ordinal,"correction ordinal")}};
    });
    const last=rows[limit-1];
    return {records,next:rows.length>limit&&last?{campaignId:query.campaignId,timelineId:query.timelineId,queryKey:key,throughRevision,
      depth:nonnegative(last.depth,"depth"),revision:nonnegative(last.revision,"revision"),ordinal:nonnegative(last.ordinal,"ordinal")}:null};
  }
}
