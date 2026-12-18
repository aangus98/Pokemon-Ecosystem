import type { WorldState } from "../saves/worldstate.js";
import { EntityStatus } from "./types.js";

export interface RouteCause {causeEventId:string;originId:string;destinationId:string}
export interface RouteChange extends RouteCause {open:boolean}
export function parseRouteCause(value:unknown):RouteCause|undefined{
  if(!value||typeof value!=="object"||Array.isArray(value))return undefined;
  const v=value as Record<string,unknown>;
  if(Object.keys(v).length!==3||typeof v.causeEventId!=="string"||typeof v.originId!=="string"||typeof v.destinationId!=="string")return undefined;
  return {causeEventId:v.causeEventId,originId:v.originId,destinationId:v.destinationId};
}
/** Only a completed, actually changed directed route is evidence. A later
 * transition supersedes it even when the route eventually returns to that state. */
export function currentRouteChange(world:WorldState,cause:RouteCause):RouteChange|undefined{
  const history=world.events.getHistory();
  for(let i=history.length-1;i>=0;i--){
    const row=history[i]!;
    if(row.outcome!=="completed"||row.event.type!=="routes.access-change"||row.processedAt>world.getTime())continue;
    const r=row.result;
    if(!r||typeof r!=="object"||Array.isArray(r)||!Array.isArray(r.changes))continue;
    const change=r.changes.find(x=>x&&typeof x==="object"&&!Array.isArray(x)&&x.originId===cause.originId&&x.destinationId===cause.destinationId);
    if(!change||typeof change!=="object"||Array.isArray(change))continue;
    if(row.event.id!==cause.causeEventId||typeof change.open!=="boolean")return undefined;
    const route=world.routes.getRoutesFrom(cause.originId).find(x=>x.destinationId===cause.destinationId);
    if(!route||(!route.closed)!==change.open)return undefined;
    return {...cause,open:change.open};
  }
  return undefined;
}
export type InterruptionPolicy="background"|"informational"|"decision";
/** Scoped to a newly delivered notice, not the event's existence in the world.
 * The player retains all choice authority, and NPC recipients do not pause time. */
export function routeNoticePolicy(world:WorldState,recipientId:string,cause:RouteCause):InterruptionPolicy{
  if(recipientId!==world.getPlayerId())return "background";
  const p=world.getPlayer(),change=currentRouteChange(world,cause);
  if(!p||p.status!==EntityStatus.ACTIVE||!change||change.open)return "informational";
  const pending=world.actions.getPending();
  if(pending?.request.actorId===recipientId&&pending.request.kind==="move"&&pending.originId===cause.originId&&pending.request.destinationId===cause.destinationId)return "decision";
  if(p.locationId!==cause.originId)return "informational";
  if(world.optionalModule("jobs")?.exportSnapshot().some(j=>j.courierId===recipientId&&j.status==="accepted"&&j.destinationId===cause.destinationId))return "decision";
  if(world.optionalModule("relationships")?.exportSnapshot().promises.some(r=>r.status==="pending"&&r.makerId===recipientId&&r.locationId===cause.destinationId))return "decision";
  return "informational";
}
