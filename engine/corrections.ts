import { createHash } from "node:crypto";
import { canonBaseline,validateCanon,canonNameKey } from "./canon.js";
import type { CanonCorrection } from "./canon.js";
import { EntityType,EntityStatus } from "./types.js";
import type { Checkpoint,TimelineRef,CommitCheckpoint } from "../saves/persistence/contracts.js";
import { inspectSnapshot } from "../saves/persistence/contracts.js";
import type { WorldSnapshot } from "../saves/worldstate.js";
import { EXPEDITION_STOPS } from "../scenarios/expedition.js";

export interface CorrectionProposal extends TimelineRef {
  proposalId:string;
  expectedRevision:number;
  entityId:string;
  newName:string;
  reason:string;
}
export interface CorrectionApproval extends CorrectionProposal { approvalDigest:string; }
/** A player may correct a place they can see; an administrator (II.11.3), any place. */
export type CorrectionAuthority=TimelineRef&({role:"player";playerId:string;principalId:string}|{role:"admin";principalId:string});
export interface CorrectionPreview {
  status:"available";
  proposal:CorrectionProposal;
  before:string;
  after:string;
  impact:readonly string[];
  approvalDigest:string;
}
export type CorrectionResult={status:"committed"|"already_committed";revision:number;proposalId:string;commandId:string;before:string;after:string};
const object=(v:unknown):v is Record<string,unknown>=>typeof v==="object"&&v!==null&&!Array.isArray(v);
const bounded=(v:unknown,n:number):v is string=>typeof v==="string"&&v.length>0&&v.length<=n&&v.trim()===v&&!/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(v);
const hash=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
export class CorrectionError extends Error{
  constructor(readonly code:"malformed"|"infeasible"|"approval_mismatch"|"scope_mismatch"|"revision_conflict",message:string){super(message);}
}
const denied=()=>new CorrectionError("infeasible","The proposed correction is unavailable or conflicts with established canon.");
function validProposal(p:CorrectionProposal):boolean{
  return bounded(p.campaignId,256)&&bounded(p.timelineId,256)&&bounded(p.proposalId,256)&&
    Number.isSafeInteger(p.expectedRevision)&&p.expectedRevision>=0&&bounded(p.entityId,256)&&bounded(p.newName,120)&&bounded(p.reason,1000);
}
export function parseCorrectionProposal(v:unknown):CorrectionProposal|undefined{
  if(!object(v)||Object.keys(v).length!==7)return undefined;
  const p={campaignId:v.campaignId,timelineId:v.timelineId,proposalId:v.proposalId,expectedRevision:v.expectedRevision,entityId:v.entityId,newName:v.newName,reason:v.reason} as CorrectionProposal;
  return validProposal(p)?p:undefined;
}
const scope=(a:TimelineRef,b:TimelineRef)=>a.campaignId===b.campaignId&&a.timelineId===b.timelineId;
export function correctionCommandId(p:CorrectionProposal):string{
  return "correction-"+hash([p.campaignId,p.timelineId,p.proposalId]);
}
const generalImpact=[
  "Only the selected location's display name changes. Its stable ID, parent, routes and other structured references remain intact.",
  "Earlier checkpoints, dialogue, observations and event text retain their original wording; no historical records are rewritten.",
  "No in-game time, dice, player commitments, assets or knowledge records change. The administrative audit is restricted to authorized inspection."
] as const;

/** An exact-string reference inventory is an administrative diagnostic, not an
 * exhaustive semantic dependency analysis. No private counts reach the player. */
function inventory(raw:WorldSnapshot,entityId:string,before:string){
  function count(v:unknown):{idMatches:number;nameMatches:number}{
    let idMatches=0,nameMatches=0;
    const stack=[v];
    while(stack.length){
      const x=stack.pop();
      if(typeof x==="string"){if(x===entityId)idMatches++;if(x===before)nameMatches++;}
      else if(Array.isArray(x))for(const item of x)stack.push(item);
      else if(object(x))for(const item of Object.values(x))stack.push(item);
    }
    return {idMatches,nameMatches};
  }
  return Object.entries(raw).filter(([key])=>key!=="canonRegistry").map(([section,value])=>({section,...count(value)}))
    .filter(r=>r.idMatches||r.nameMatches);
}

/** Deterministic, revision-bound preview and detached transformation. Only
 * a visible current place or visible local child may be corrected. No
 * arbitrary JSON edits, source edits, secret-name probes or scenario rewrites. */
export function prepareCorrection(checkpoint:Checkpoint,proposal:CorrectionProposal,authority:CorrectionAuthority):{preview:CorrectionPreview;commit:CommitCheckpoint}{
  const p=parseCorrectionProposal(proposal);
  if(!p)throw new CorrectionError("malformed","Invalid correction proposal.");
  const admin=authority.role==="admin";
  if((authority.role!=="player"&&!admin)||!scope(p,authority)||!scope(p,checkpoint)||(!admin&&!bounded(authority.playerId,256))||!bounded(authority.principalId,256))
    throw new CorrectionError("scope_mismatch","Correction authority is outside this timeline.");
  if(checkpoint.revision!==p.expectedRevision)throw new CorrectionError("revision_conflict","Campaign state has changed; request a fresh correction preview.");
  const raw=JSON.parse(checkpoint.snapshot.json) as WorldSnapshot;
  // An administrator's correction is recorded against the campaign's character, whose timeline it changes.
  const playerId=admin?raw.playerId:authority.playerId;
  const player=raw.entities.find(e=>e.id===playerId);
  const target=raw.entities.find(e=>e.id===p.entityId);
  if(!playerId||raw.playerId!==playerId||!player||player.type!==EntityType.HUMAN||player.status!==EntityStatus.ACTIVE||(!admin&&player.locationId===null)||
     !target||target.status!==EntityStatus.ACTIVE||(target.type!==EntityType.LOCATION&&target.type!==EntityType.HABITAT)||
     (!admin&&target.id!==player.locationId&&!(target.type===EntityType.LOCATION&&target.locationId===player.locationId))||
     raw.actions?.pending||target.name===p.newName)throw denied();
  // The demo resolves its authored stops by name. Do not break that contract.
  if(raw.metadata.name==="Saltmarsh Expedition"&&(Object.values(EXPEDITION_STOPS).some(n=>canonNameKey(n)===canonNameKey(target.name)||canonNameKey(n)===canonNameKey(p.newName))))throw denied();
  const before=target.name,after=p.newName;
  const impact=[admin
    ?`Administrator correction of a place anywhere in the world${target.id===player.locationId?" (the character is there now)":""}. The player sees only the new name, not this audit or its reason.`
    :target.id===player.locationId
    ?"You are currently at the affected location; your character will remain at the same stable location ID."
    :"This is a visible local place within your current location; their parent-child connection remains intact.",
    ...generalImpact];
  const commandId=correctionCommandId(p);
  const digest=hash(admin?[p,"admin",playerId,authority.principalId,before,after,impact]:[p,playerId,authority.principalId,before,after,impact]);
  const preview:CorrectionPreview={status:"available",proposal:p,before,after,impact,approvalDigest:digest};
  const snapshot=structuredClone(raw);
  const baseline=raw.canonRegistry??canonBaseline(raw.entities,raw.clock.currentTime);
  const audit:CanonCorrection={campaignId:p.campaignId,timelineId:p.timelineId,commandId,proposalId:p.proposalId,expectedRevision:p.expectedRevision,
    entityId:p.entityId,playerId,principalId:authority.principalId,before,after,reason:p.reason,at:raw.clock.currentTime,approvalDigest:digest,...(admin&&{role:"admin" as const})};
  snapshot.canonRegistry=structuredClone(baseline);
  snapshot.canonRegistry.corrections=[...baseline.corrections??[],audit];
  snapshot.entities.find(e=>e.id===target.id)!.name=after;
  try{validateCanon(snapshot.canonRegistry,snapshot.entities,snapshot.clock.currentTime);}
  catch{throw denied();}
  const source={sourceId:"canon-correction-v1",locator:"engine:canon-correction-v1"};
  // Historical corrections to earlier *ledger rows* continue to use correctionOf.
  // A geographic fact may originate in revision zero with no ledger row, so
  // reference the exact prior checkpoint revision in a typed state-change audit.
  return {preview,commit:{campaignId:p.campaignId,timelineId:p.timelineId,expectedRevision:p.expectedRevision,commandId,
    snapshot:inspectSnapshot(JSON.stringify(snapshot)),sources:[source],
    history:[{kind:"state_change",simulationTime:raw.clock.currentTime,...(!admin&&{actorId:playerId}),sourceId:source.sourceId,correlationId:commandId,entityIds:[target.id],topic:"canon-correction",
      payloadJson:JSON.stringify({type:"canon-location-correction-v1",audit,impact:[...impact],referenceInventory:inventory(raw,target.id,before)})}]}};
}
