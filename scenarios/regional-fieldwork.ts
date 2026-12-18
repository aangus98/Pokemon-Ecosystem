import {readFileSync} from "node:fs";
import {WorldState} from "../saves/worldstate.js";
import {EntityType} from "../engine/types.js";
import {atlasEntityId,seedAtlas} from "../engine/geography.js";
import type {AtlasDefinition} from "../engine/geography.js";
import {addTransportConnection} from "../engine/transport.js";
import {createReviewedCharacter} from "../engine/character-validation.js";
import type {CharacterDraft} from "../engine/character-creation.js";
import {SimulationCoordinator} from "../engine/simulation.js";

export const FIELDWORK_WORLD_NAME="Sinnoh Regional Fieldwork";
export const FIELDWORK_PLACES={
  sandgem:atlasEntityId("settlement:sinnoh:sandgem-town"),
  jubilife:atlasEntityId("settlement:sinnoh:jubilife-city"),
  oreburgh:atlasEntityId("settlement:sinnoh:oreburgh-city")
} as const;

/** Representative, deliberately LOCAL nine-region smoke scenario.
 * Two invented test links are not official map distances or established lore.
 * No auto-starter Pokémon, employment, or coerced NPC relationship. */
export function createRegionalFieldworkScenario(options?:{
  readonly seed?:string;
  readonly name?:string;
  readonly startDate?:string;
  readonly occupation?:string;
}){
  const world=new WorldState({
    name:FIELDWORK_WORLD_NAME,startDate:"2030-04-01T08:00:00Z",
    seed:options?.seed??"sinnoh-fieldwork-v1"
  });
  const atlas=JSON.parse(readFileSync(new URL("../data/region-atlas.json",import.meta.url),"utf8")) as AtlasDefinition;
  const ids=seedAtlas(world,atlas);
  const station=world.entities.create({name:"Fieldwork Station",type:EntityType.INSTITUTION,
    locationId:FIELDWORK_PLACES.sandgem,currentTime:world.getTime()});
  const supervisor=world.entities.create({name:"Local Field Supervisor",type:EntityType.HUMAN,
    locationId:FIELDWORK_PLACES.sandgem,currentTime:world.getTime()});
  const notebook=world.entities.create({name:"Field Notebook",type:EntityType.ITEM,currentTime:world.getTime()});
  // Deliberately authored demonstration links. No implicit route between other cities.
  addTransportConnection(world,{originId:FIELDWORK_PLACES.sandgem,destinationId:FIELDWORK_PLACES.jubilife,
    distanceKm:2,terrain:"road",mode:"walk",fareCoins:0,bidirectional:true,signposted:true});
  addTransportConnection(world,{originId:FIELDWORK_PLACES.jubilife,destinationId:FIELDWORK_PLACES.oreburgh,
    distanceKm:10,terrain:"road",mode:"rail",fareCoins:25,bidirectional:true,signposted:true});
  const character:CharacterDraft={
    name:"Alex Rowan",startingLocationId:FIELDWORK_PLACES.sandgem,
    hometownId:atlasEntityId("settlement:johto:new-bark-town"),
    preferredName:"Alex",ageYears:23,
    upbringing:"Grew up documenting changes in farmland and forest edges.",
    background:"Arrived in Sinnoh to begin independent field research.",
    occupation:options?.occupation??"Independent ecological researcher",
    ambitions:["Document local habitats","Learn from regional field researchers"],
    relationships:["Claims to have received a recommendation from a former teacher"]
  };
  const {profile,review}=createReviewedCharacter(world,character,{
    version:1,coins:70,items:[{itemId:notebook.id,quantity:1}],
    positionClaims:[{institutionId:station.id,title:"Prospective research assistant"}],
    relationshipClaims:[{otherId:supervisor.id,description:"I hope the supervisor can mentor me"}]
  },{
    version:1,coinBudget:70,maxItemTypes:1,maxItemQuantity:1,allowedItemIds:[notebook.id]
  });
  return {simulation:new SimulationCoordinator(world),profile,review,ids,
    landmarks:FIELDWORK_PLACES,stationId:station.id,supervisorId:supervisor.id,notebookId:notebook.id};
}
