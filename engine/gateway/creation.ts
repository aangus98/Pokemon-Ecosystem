import { createHash } from "node:crypto";
import { EntityStatus,EntityType,SimulationTier } from "../types.js";
import type { BaseEntity } from "../types.js";
import type { WorldState } from "../../saves/worldstate.js";
import type { AuthorizedIntent,PlayerIntent } from "./contracts.js";
type Creation=Extract<PlayerIntent,{kind:"create_entity"}>;
const types={human:EntityType.HUMAN,location:EntityType.LOCATION,business:EntityType.BUSINESS};
import { canonNameKey as key } from "../canon.js";
/** Prototype local additions only. No raw IDs, attributes, resources, routes,
 * ownership or modification of an existing entity. Local same-type collision checks plus fixed scenario-reserved IDs protect
 * existing identities without probing the names of remote inhabitants. */
export function draftCreation(intent:Creation,auth:AuthorizedIntent,world:WorldState,reservedIds:readonly string[]=[]):BaseEntity|undefined {
  const player=world.getPlayer(),place=world.entities.get(intent.locationId);
  const type=types[intent.entityType], name=intent.name.trim();
  if(!player||player.id!==auth.playerId||player.locationId!==intent.locationId||
     !place||place.status!==EntityStatus.ACTIVE||
     (place.type!==EntityType.LOCATION&&place.type!==EntityType.HABITAT)||
     !type||!name||name.length>120||/[\x00-\x1f\x7f]/.test(name)||
     world.entities.getAll().some(e=>(e.type===type||(type===EntityType.LOCATION&&e.type===EntityType.HABITAT))&&(e.locationId===place.id||reservedIds.includes(e.id))&&key(e.name)===key(name)))return undefined;
  const id=type+"-"+createHash("sha256").update(JSON.stringify([auth.campaignId,auth.timelineId,auth.commandId])).digest("hex");
  if(world.entities.has(id))return undefined;
  // Inside a property, building or site a new place can only be a site (II.4 closure).
  const placeKind=type===EntityType.LOCATION&&place.placeKind&&place.placeKind!=="district"?"site" as const:undefined;
  return {id,name,type,status:EntityStatus.ACTIVE,locationId:place.id,
    createdAt:world.getTime(),updatedAt:world.getTime(),simulationTier:SimulationTier.LOCAL,...(placeKind&&{placeKind})};
}
