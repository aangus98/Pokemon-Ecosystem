import { EntityType } from "./types.js";
import type { BaseEntity } from "./types.js";

/** Canon is established identity provenance, not a second mutable world state.
 * Actual evolving state and consequential actions remain in the existing ledger. */
export type CanonOrigin={kind:"checkpoint"}|{kind:"foundation";sourceId:string}|{kind:"engine";commandId?:string};
export interface CanonIdentity {
  entityId:string;
  layer:"foundational"|"campaign";
  establishedName:string;
  establishedLocationId:string|null;
  establishedAt:number;
  origin:CanonOrigin;
}
export interface CanonHistory {
  layer:"evolving_history";
  kind:"identity_established";
  entityId:string;
  at:number;
  commandId?:string;
}
/** Administrative correction annotation. Original identity and prior values remain
 * immutable; the current geographic name is the last authorized replacement. */
export interface CanonCorrection {
  campaignId:string;
  timelineId:string;
  commandId:string;
  proposalId:string;
  expectedRevision:number;
  entityId:string;
  playerId:string;
  principalId:string;
  before:string;
  after:string;
  reason:string;
  at:number;
  approvalDigest:string;
  /** Present for an administrator's correction (II.11.3); a player's has none. */
  role?:"admin";
}
export interface CanonSnapshot {
  version:1;
  identities:CanonIdentity[];
  history:CanonHistory[];
  corrections?:CanonCorrection[];
}
type EntityIdentity=Pick<BaseEntity,"id"|"type"|"name"|"locationId"|"createdAt">;
const isPlace=(e:EntityIdentity)=>e.type===EntityType.LOCATION||e.type===EntityType.HABITAT;
export const canonNameKey=(name:string)=>name.normalize("NFKC").trim().replace(/\s+/g," ").toLowerCase();
const record=(v:unknown):v is Record<string,unknown>=>typeof v==="object"&&v!==null&&!Array.isArray(v);
const id=(v:unknown):v is string=>typeof v==="string"&&!!v.trim()&&!v.includes("\0");
const time=(v:unknown,max:number):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0&&v<=max;
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const keys=(v:Record<string,unknown>,allowed:string[])=>Object.keys(v).every(k=>allowed.includes(k));

/** Locations and habitats share the same namespace within their parent. Display
 * names of people, creatures and items are not globally unique identifiers.
 * Same-name places under different parents are permitted. */
export function validateGeography(entities:readonly EntityIdentity[]):void{
  const byId=new Map(entities.map(e=>[e.id,e]));
  const names=new Set<string>();
  for(const entity of entities){
    if(entity.locationId!==null){
      const parent=byId.get(entity.locationId);
      if(!parent||!isPlace(parent))throw new Error("Invalid geographic reference.");
    }
    if(!isPlace(entity))continue;
    const key=JSON.stringify([entity.locationId,canonNameKey(entity.name)]);
    if(names.has(key))throw new Error("Conflicting location identity in the same parent.");
    names.add(key);
    const visited=new Set([entity.id]);let parent=entity.locationId;
    while(parent!==null){
      if(visited.has(parent))throw new Error("Geographic containment cycle.");
      visited.add(parent);
      const next=byId.get(parent);
      if(!next||!isPlace(next))throw new Error("Invalid geographic reference.");
      parent=next.locationId;
    }
  }
}
function identity(entity:EntityIdentity,at:number,origin:CanonOrigin):CanonIdentity{
  return {entityId:entity.id,layer:origin.kind==="foundation"?"foundational":"campaign",establishedName:entity.name,
    establishedLocationId:entity.locationId,establishedAt:at,origin};
}

/** Explicit trusted seed adoption only. Existing records without provenance
 * are campaign records; no official source or past event is invented. */
export function canonBaseline(entities:readonly EntityIdentity[],at:number,foundations:ReadonlyMap<string,string>=new Map()):CanonSnapshot{
  for(const [entityId,sourceId] of foundations){
    if(!entities.some(e=>e.id===entityId)||!id(sourceId))throw new Error("Invalid foundational source reference.");
  }
  const result:CanonSnapshot={version:1,identities:entities.map(e=>identity(e,at,foundations.has(e.id)?
    {kind:"foundation",sourceId:foundations.get(e.id)!}:{kind:"checkpoint"})),history:[]};
  validateCanon(result,entities,at);return result;
}

/** No implicit promotion, retroactive source or deletion. Existing records
 * stay byte-for-byte structurally intact; new identities append in engine order. */
export function extendCanon(previous:CanonSnapshot,entities:readonly EntityIdentity[],at:number,commandId?:string):CanonSnapshot{
  const result=structuredClone(previous),known=new Set(result.identities.map(e=>e.entityId));
  for(const e of entities){
    if(known.has(e.id))continue;
    const origin:CanonOrigin={kind:"engine",...(commandId!==undefined&&{commandId})};
    result.identities.push(identity(e,at,origin));
    result.history.push({layer:"evolving_history",kind:"identity_established",entityId:e.id,at,...(commandId!==undefined&&{commandId})});
  }
  validateCanon(result,entities,at);return result;
}
export function validateCanon(input:unknown,entities:readonly EntityIdentity[],at:number):asserts input is CanonSnapshot{
  validateGeography(entities);
  if(!record(input)||!keys(input,["version","identities","history","corrections"])||input.version!==1||!Array.isArray(input.identities)||!Array.isArray(input.history))
    throw new Error("Invalid canon registry.");
  const byId=new Map(entities.map(e=>[e.id,e])),seen=new Map<string,CanonIdentity>();
  for(const r of input.identities){
    if(!record(r)||!keys(r,["entityId","layer","establishedName","establishedLocationId","establishedAt","origin"])||!id(r.entityId)||seen.has(r.entityId)||
       !id(r.establishedName)||!time(r.establishedAt,at)||!record(r.origin))throw new Error("Invalid canon identity.");
    const e=byId.get(r.entityId);
    if(!e||r.establishedAt<e.createdAt)throw new Error("Invalid canon entity reference or time.");
    if(r.establishedLocationId!==null){
      const parent=typeof r.establishedLocationId==="string"?byId.get(r.establishedLocationId):undefined;
      if(!parent||!isPlace(parent)||parent.id===e.id||parent.createdAt>r.establishedAt)throw new Error("Invalid canon location reference.");
    }
    if(isPlace(e)&&r.establishedLocationId!==e.locationId)throw new Error("Established geography cannot be silently revised.");
    const o=r.origin;
    if(o.kind==="foundation"){
      if(r.layer!=="foundational"||!keys(o,["kind","sourceId"])||!id(o.sourceId))throw new Error("Invalid foundational provenance.");
    }else if(o.kind==="checkpoint"){
      if(r.layer!=="campaign"||!keys(o,["kind"]))throw new Error("Invalid checkpoint provenance.");
    }else if(o.kind==="engine"){
      if(r.layer!=="campaign"||!keys(o,["kind","commandId"])||(o.commandId!==undefined&&!id(o.commandId)))throw new Error("Invalid engine provenance.");
    }else throw new Error("Unknown canon provenance.");
    seen.set(r.entityId,r as unknown as CanonIdentity);
  }
  if(seen.size!==byId.size||byId.size!==entities.length)throw new Error("Canon identity coverage is incomplete.");
  const effective=new Map([...seen.values()].map(r=>[r.entityId,r.establishedName]));
  const corrections=input.corrections===undefined?[]:input.corrections;
  if(!Array.isArray(corrections))throw new Error("Invalid canon corrections.");
  let lastCorrection=-1;
  const commands=new Set<string>();
  for(const c of corrections){
    if(!record(c)||!keys(c,["campaignId","timelineId","commandId","proposalId","expectedRevision","entityId","playerId","principalId","before","after","reason","at","approvalDigest","role"])||
       (c.role!==undefined&&c.role!=="admin")||
       !["campaignId","timelineId","commandId","proposalId","entityId","playerId","principalId","before","after","reason"].every(k=>id(c[k]))||
       typeof c.approvalDigest!=="string"||!/^[0-9a-f]{64}$/.test(c.approvalDigest)||
       !time(c.expectedRevision,Number.MAX_SAFE_INTEGER)||!time(c.at,at)||c.at<lastCorrection||c.before===c.after)
      throw new Error("Invalid canon correction.");
    const e=byId.get(c.entityId as string),entry=seen.get(c.entityId as string);
    const command=JSON.stringify([c.campaignId,c.timelineId,c.commandId]);
    if(!e||!isPlace(e)||!entry||entry.establishedAt>c.at||byId.get(c.playerId as string)?.type!==EntityType.HUMAN||
       effective.get(e.id)!==c.before||commands.has(command))throw new Error("Invalid canon correction chain.");
    effective.set(e.id,c.after as string);commands.add(command);lastCorrection=c.at;
  }
  for(const e of entities)if(isPlace(e)&&effective.get(e.id)!==e.name)throw new Error("Established geography cannot be silently revised.");
  const events=new Set<string>();let last=-1;
  for(const h of input.history){
    if(!record(h)||!keys(h,["layer","kind","entityId","at","commandId"])||h.layer!=="evolving_history"||h.kind!=="identity_established"||
       !id(h.entityId)||events.has(h.entityId)||!time(h.at,at)||h.at<last)throw new Error("Invalid evolving canon history.");
    const entry=seen.get(h.entityId);
    if(!entry||entry.origin.kind!=="engine"||entry.establishedAt!==h.at||entry.origin.commandId!==h.commandId)throw new Error("Canon history does not match established identity.");
    events.add(h.entityId);last=h.at;
  }
  if([...seen.values()].some(r=>r.origin.kind==="engine"&&!events.has(r.entityId)))throw new Error("Missing evolving canon history.");
}

/** Checkpoint persistence guard: old saves can remain unmaterialized or be
 * adopted exactly as observed; ordinary commits may never revise canon. */
export function assertCanonContinuity(before:CanonSnapshot|undefined,after:CanonSnapshot|undefined,
  oldEntities:readonly EntityIdentity[],newEntities:readonly EntityIdentity[],oldTime:number,newTime:number,commandId?:string):void{
  // Protect even legacy geographical identities before a registry is materialized.
  const current=new Map(newEntities.map(e=>[e.id,e]));
  for(const e of oldEntities){
    if(!isPlace(e))continue;
    const next=current.get(e.id);
    if(!next||next.name!==e.name||next.locationId!==e.locationId)throw new Error("Established geography cannot be silently revised.");
  }
  if(!after){if(before)throw new Error("Canon registry cannot be removed.");return;}
  const prior=before??canonBaseline(oldEntities,oldTime);
  validateCanon(after,newEntities,newTime);
  if(!same(prior.corrections??[],after.corrections??[]))throw new Error("Canon corrections require separate player authorization.");
  if(!same(prior.identities,after.identities.slice(0,prior.identities.length))||
     !same(prior.history,after.history.slice(0,prior.history.length)))throw new Error("Canon history or provenance cannot be rewritten.");
  for(const entry of after.identities.slice(prior.identities.length)){
    if(entry.origin.kind!=="engine"||entry.establishedAt<oldTime||
       (entry.origin.commandId!==undefined&&entry.origin.commandId!==commandId))throw new Error("Invalid new canon provenance.");
    const e=current.get(entry.entityId)!;
    if(e.name!==entry.establishedName||e.locationId!==entry.establishedLocationId)throw new Error("New canon identity does not match current entity.");
  }
}
