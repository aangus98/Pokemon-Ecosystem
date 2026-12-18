import type { WorldState } from "../saves/worldstate.js";
import type { WorldEvent } from "./events.js";
import { EntityStatus, EntityType } from "./types.js";
import { canReachTime } from "./validation.js";
import { currentRouteChange } from "./interruption-policy.js";
import type { RouteChange } from "./interruption-policy.js";

export const CAUSAL_ROUTE_CHECK="causal.route-check";
const WINDOW=86400, CHECK_SECONDS=60, MAX_REACTIONS=8;
export interface CausalProposal {
  kind:"route_check";
  causeEventId:string;
  originId:string;
  witnessId:string;
  recipientId?:string;
}
const text=(v:unknown):v is string=>typeof v==="string"&&v.length>0&&v.length<=256&&v.trim()===v&&!v.includes("\0");
export function parseCausalProposal(input:unknown):CausalProposal|undefined{
  if(!input||typeof input!=="object"||Array.isArray(input))return undefined;
  const v=input as Record<string,unknown>,required=["kind","causeEventId","originId","witnessId"];
  if(!required.every(k=>Object.hasOwn(v,k))||Object.keys(v).some(k=>![...required,"recipientId"].includes(k))||
     v.kind!=="route_check"||!text(v.causeEventId)||!text(v.originId)||!text(v.witnessId)||
     (Object.hasOwn(v,"recipientId")&&!text(v.recipientId)))return undefined;
  return {kind:"route_check",causeEventId:v.causeEventId,originId:v.originId,witnessId:v.witnessId,...(text(v.recipientId)&&{recipientId:v.recipientId})};
}
function activeHuman(w:WorldState,id:string){
  const e=w.entities.get(id);
  return e&&e.type===EntityType.HUMAN&&e.status===EntityStatus.ACTIVE&&e.updatedAt<=w.getTime()?e:undefined;
}
function evidence(w:WorldState,p:CausalProposal):RouteChange|undefined{
  const source=w.events.getHistory().find(r=>r.event.id===p.causeEventId);
  if(!source||source.outcome!=="completed"||source.event.type!=="routes.access-change"||source.processedAt>w.getTime()||w.getTime()-source.processedAt>WINDOW)return undefined;
  const r=source.result;
  if(!r||typeof r!=="object"||Array.isArray(r)||!Array.isArray(r.changes))return undefined;
  const change=r.changes.find(x=>x&&typeof x==="object"&&!Array.isArray(x)&&x.originId===p.originId);
  if(!change||typeof change!=="object"||Array.isArray(change)||typeof change.destinationId!=="string")return undefined;
  return currentRouteChange(w,{causeEventId:p.causeEventId,originId:p.originId,destinationId:change.destinationId});
}
function eligible(w:WorldState,p:CausalProposal):RouteChange|undefined{
  const change=evidence(w,p),npc=activeHuman(w,p.witnessId),place=w.entities.get(p.originId);
  if(!change||!npc||npc.id===w.getPlayerId()||npc.locationId!==p.originId||place?.status!==EntityStatus.ACTIVE)return undefined;
  if(p.recipientId&&(p.recipientId===npc.id||!activeHuman(w,p.recipientId)))return undefined;
  return change;
}

/** Host-side candidate validation; no time, random draws, or player action.
 * The only accepted template asks a present NPC to check a real route transition. */
export class CausalEventSystem {
  constructor(private readonly world:WorldState){
    world.events.registerHandler(CAUSAL_ROUTE_CHECK,{
      condition:event=>{
        const p=parseCausalProposal(event.payload);
        return p&&eligible(world,p)?true:"Causal evidence or witness is no longer available.";
      },
      execute:(event,reportResult)=>{
        const p=parseCausalProposal(event.payload)!;
        const change=eligible(world,p)!;
        const destination=world.entities.get(change.destinationId);
        if(!destination)throw new Error("Route destination unavailable.");
        const origin=world.entities.get(change.originId)!;
        const recipient=p.recipientId?activeHuman(world,p.recipientId):undefined;
        const delay=recipient?.locationId===origin.id?60:recipient?.locationId?world.routes.getDuration(origin.id,recipient.locationId):undefined;
        const canForward=recipient&&delay!==undefined&&canReachTime(world,world.getTime()+delay);
        const observationId=world.knowledge.scheduleObservation(p.witnessId,origin.id,world.getTime(),{
          topic:"route-access",text:`The route from ${origin.name} to ${destination.name} is ${change.open?"open":"closed"}.`
        },canForward?{recipientId:recipient.id,travelSeconds:delay!,routeCause:{causeEventId:change.causeEventId,originId:change.originId,destinationId:change.destinationId}}:undefined);
        reportResult({observationId,forwardingPlanned:!!canForward});
      }
    });
  }
  /** Returns undefined without modifying the world for unsupported or stale proposals. */
  validate(input:unknown):CausalProposal|undefined{
    const p=parseCausalProposal(input),w=this.world;
    if(!p||!eligible(w,p)||!canReachTime(w,w.getTime()+CHECK_SECONDS))return undefined;
    const source=w.events.getHistory().find(r=>r.event.id===p.causeEventId)!;
    if(w.getTime()+CHECK_SECONDS-source.processedAt>WINDOW)return undefined;
    const previous=[...w.events.getPending(),...w.events.getHistory().map(r=>r.event)].filter(e=>e.type===CAUSAL_ROUTE_CHECK).map(e=>parseCausalProposal(e.payload)).filter(e=>e?.causeEventId===p.causeEventId);
    if(previous.length>=MAX_REACTIONS||previous.some(x=>x?.witnessId===p.witnessId))return undefined;
    return p;
  }
  schedule(input:unknown):WorldEvent{
    const p=this.validate(input);
    if(!p)throw new Error("Causal proposal unavailable.");
    return this.world.events.schedule({type:CAUSAL_ROUTE_CHECK,kind:"conditional",dueAt:this.world.getTime()+CHECK_SECONDS,priority:0,
      entityIds:[p.witnessId,p.originId,...(p.recipientId?[p.recipientId]:[])],payload:{...p}});
  }
}
