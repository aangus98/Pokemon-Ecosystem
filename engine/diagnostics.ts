import { createHash } from "node:crypto";
import type { CampaignRepository, Checkpoint, TimelineRef } from "../saves/persistence/contracts.js";
import { inspectSnapshot } from "../saves/persistence/contracts.js";
import type { WorldSnapshot } from "../saves/worldstate.js";
import { SimulationCoordinator } from "./simulation.js";
import { resolveModules } from "./modules.js";

export type DiagnosticSeverity = "blocker" | "warning";
export interface DiagnosticFinding {
  readonly code: string;
  readonly severity: DiagnosticSeverity;
  readonly revision: number;
  readonly location: string;
  readonly detail: string;
}
export interface DiagnosticReport {
  readonly campaignId: string;
  readonly timelineId: string;
  readonly checkedRevisions: number;
  readonly headRevision: number | null;
  readonly ready: boolean;
  readonly findings: readonly DiagnosticFinding[];
  /** Private-host report: never publish raw snapshots, RNG or NPC plans to player clients. */
  readonly fingerprint: string | null;
}
const hash=(value:string)=>createHash("sha256").update(value).digest("hex");
const issue=(code:string,revision:number,location:string,detail:string,severity:DiagnosticSeverity="blocker"):DiagnosticFinding=>
  ({code,severity,revision,location,detail});
const safeTime=(value:number)=>Number.isSafeInteger(value)&&value>=0;

export function diagnoseCheckpoint(checkpoint:Checkpoint):DiagnosticFinding[]{
  const out:DiagnosticFinding[]=[];
  const add=(code:string,where:string,detail:string,severity:DiagnosticSeverity="blocker")=>
    out.push(issue(code,checkpoint.revision,where,detail,severity));
  let raw:WorldSnapshot;
  try{
    const envelope=inspectSnapshot(checkpoint.snapshot.json);
    if(envelope.worldId!==checkpoint.snapshot.worldId||envelope.simulationTime!==checkpoint.snapshot.simulationTime||
       envelope.snapshotSchemaVersion!==checkpoint.snapshot.snapshotSchemaVersion)
      add("ENVELOPE_MISMATCH","snapshot","The stored envelope differs from the checkpoint.");
    raw=JSON.parse(checkpoint.snapshot.json) as WorldSnapshot;
  }catch{
    add("INVALID_SNAPSHOT","snapshot","The checkpoint JSON or envelope is invalid.");
    return out;
  }
  try{resolveModules(raw.configuration?.modules);}catch{
    add("INVALID_MODULES","configuration.modules","Module dependencies or pins are invalid.");
  }
  try{SimulationCoordinator.fromSnapshot(raw);}catch{
    add("RESTORE_FAILED","snapshot","The engine cannot reconstruct this checkpoint.");
  }
  const now=raw.clock?.currentTime;
  if(!safeTime(now))return [...out,issue("INVALID_TIME",checkpoint.revision,"clock.currentTime","Simulation time is invalid.")];
  const ids=new Set<string>();
  for(const [i,e] of (raw.entities??[]).entries()){
    if(ids.has(e.id))add("DUPLICATE_ID",`entities[${i}]`,"Entity identity is duplicated.");
    ids.add(e.id);
    if(!safeTime(e.createdAt)||!safeTime(e.updatedAt)||e.createdAt>e.updatedAt||e.updatedAt>now)
      add("ENTITY_TIME",`entities[${i}]`,"Entity timestamps conflict with world time.");
  }
  if(raw.playerId!==null&&!ids.has(raw.playerId))add("MISSING_PLAYER","playerId","Player entity is missing.");
  const events=raw.events;
  for(const [i,r] of (events?.history??[]).entries()){
    // A cancellation is recorded when it happens, which may be before the event was due.
    if(!safeTime(r.processedAt)||r.processedAt>now||(r.outcome!=="cancelled"&&r.event.dueAt>r.processedAt))
      add("EVENT_CHRONOLOGY",`events.history[${i}]`,"An event occurred before its due time or after the checkpoint.");
  }
  for(const [i,e] of (events?.pending??[]).entries()){
    if(e.dueAt<now&&!e.requiresPlayer)
      add("OVERDUE_EVENT",`events.pending[${i}]`,"A non-player event is overdue and may be stuck.","warning");
  }
  for(const [i,r] of (raw.actions?.history??[]).entries()){
    if(r.action.startedAt>r.endedAt||r.endedAt>now||r.elapsedSeconds<0||
      r.elapsedSeconds>r.endedAt-r.action.startedAt)
      add("ACTION_CHRONOLOGY",`actions.history[${i}]`,"Action time or elapsed duration is inconsistent.");
  }
  const pending=raw.actions?.pending;
  if(pending&&(pending.startedAt>now||pending.dueAt<pending.startedAt))
    add("PENDING_ACTION_TIME","actions.pending","Pending action has an invalid time interval.");
  return out;
}

/** Verify committed history without advancing simulation or rewriting a save.
 * A release gate is conservative: missing/incomplete pages and broken snapshots
 * fail closed. The report is private to the trusted operator. */
export async function diagnoseTimeline(
  repository:Pick<CampaignRepository,"load"|"replay">,scope:TimelineRef,
  maxRevisions=10000
):Promise<DiagnosticReport>{
  if(!Number.isSafeInteger(maxRevisions)||maxRevisions<1||maxRevisions>100000)
    throw new Error("Invalid diagnostic revision limit.");
  const findings:DiagnosticFinding[]=[];
  const add=(code:string,revision:number,location:string,detail:string,severity:DiagnosticSeverity="blocker")=>
    findings.push(issue(code,revision,location,detail,severity));
  let head:Checkpoint|null=null;
  try{head=await repository.load(scope);}catch{add("STORAGE_FAILURE",-1,"repository.load","Could not load head checkpoint.");}
  if(!head){
    add("NO_HEAD",-1,"repository","No readable campaign head.");
    return { ...scope,headRevision:null,checkedRevisions:0,ready:false,findings,fingerprint:null };
  }
  let after=-1,count=0,previousTime=-1,worldId:string|null=null,complete=false;
  const fingerprint=createHash("sha256");
  try{
    while(count<maxRevisions){
      const page=await repository.replay(scope,after,Math.min(100,maxRevisions-count));
      if(page.checkpoints.length===0){add("MISSING_REPLAY",after,"repository.replay","An expected replay page is empty.");break;}
      for(const checkpoint of page.checkpoints){
        const expected=after+1;
        if(checkpoint.revision!==expected)
          add("REVISION_GAP",checkpoint.revision,"revision","A committed revision is missing or out of order.");
        if(checkpoint.campaignId!==scope.campaignId||checkpoint.timelineId!==scope.timelineId)
          add("SCOPE_LEAK",checkpoint.revision,"timeline","Replay returned a checkpoint from another timeline.");
        const time=checkpoint.snapshot.simulationTime;
        if(time<previousTime)add("TIME_REVERSED",checkpoint.revision,"clock","Simulation time moved backwards.");
        if(worldId!==null&&checkpoint.snapshot.worldId!==worldId)
          add("WORLD_CHANGED",checkpoint.revision,"metadata.worldId","World identity changed within this timeline.");
        worldId??=checkpoint.snapshot.worldId;
        previousTime=time;
        findings.push(...diagnoseCheckpoint(checkpoint));
        const fetched=await repository.load(scope,checkpoint.revision);
        if(!fetched||fetched.snapshot.json!==checkpoint.snapshot.json)
          add("REPLAY_DRIFT",checkpoint.revision,"checkpoint","Historical checkpoint bytes differ on direct load.");
        fingerprint.update(JSON.stringify([checkpoint.revision,hash(checkpoint.snapshot.json)]));
        after=checkpoint.revision;
        count++;
      }
      if(page.nextAfterRevision===null){complete=true;break;}
      if(page.nextAfterRevision!==after){add("INVALID_CURSOR",after,"repository.replay","Replay cursor does not match the page.");break;}
    }
  }catch{add("REPLAY_FAILURE",after,"repository.replay","Replay or historical checkpoint verification failed.");}
  if(!complete)add("INCOMPLETE_AUDIT",after,"repository.replay","Not all revisions were audited.");
  if(after!==head.revision)add("HEAD_MISMATCH",after,"head","Replay did not reach the committed head.");
  return {...scope,headRevision:head.revision,checkedRevisions:count,
    ready:!findings.some(f=>f.severity==="blocker"),findings,
    fingerprint:count>0?fingerprint.digest("hex"):null};
}
