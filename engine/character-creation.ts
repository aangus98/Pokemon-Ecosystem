import type { WorldState } from "../saves/worldstate.js";
import { EntityStatus,EntityType } from "./types.js";

/** Player-authored personal history. Fictional claims do not grant inventory,
 * money, institutional office, NPC consent, ability scores or verified canon. */
export interface CharacterDraft {
  readonly name:string;
  readonly startingLocationId:string;
  readonly hometownId?:string;
  readonly preferredName?:string;
  readonly pronouns?:string;
  readonly ageYears?:number;
  readonly upbringing:string;
  readonly background:string;
  readonly occupation:string;
  readonly ambitions:readonly string[];
  readonly relationships?:readonly string[];
}
export interface CharacterProfile extends CharacterDraft {
  readonly version:1;
  readonly entityId:string;
  readonly createdAt:number;
}
const isRecord=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==="object"&&!Array.isArray(v);
const exact=(v:Record<string,unknown>,required:readonly string[],optional:readonly string[]=[])=>{
  if(required.some(k=>!Object.hasOwn(v,k))||Object.keys(v).some(k=>![...required,...optional].includes(k)))
    throw new Error("Invalid character profile fields.");
};
const phrase=(v:unknown,max=4000):v is string=>typeof v==="string"&&v.trim()===v&&v.length>0&&v.length<=max&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(v);
const list=(v:unknown,max=32):v is string[]=>Array.isArray(v)&&v.length<=max&&v.every(x=>phrase(x,1000))&&new Set(v).size===v.length;
export function parseCharacterDraft(input:unknown):CharacterDraft{
  if(!isRecord(input))throw new Error("Invalid character draft.");
  const required=["name","startingLocationId","upbringing","background","occupation","ambitions"];
  const optional=["hometownId","preferredName","pronouns","ageYears","relationships"];
  exact(input,required,optional);
  if(!phrase(input.name,120)||!phrase(input.startingLocationId,256)||
    !phrase(input.upbringing)||!phrase(input.background)||!phrase(input.occupation,240)||
    !list(input.ambitions)||input.ambitions.length===0||
    (input.hometownId!==undefined&&!phrase(input.hometownId,256))||
    (input.preferredName!==undefined&&!phrase(input.preferredName,120))||
    (input.pronouns!==undefined&&!phrase(input.pronouns,120))||
    (input.ageYears!==undefined&&(!Number.isSafeInteger(input.ageYears)||Number(input.ageYears)<0))||
    (input.relationships!==undefined&&!list(input.relationships)))
    throw new Error("Invalid character details.");
  return structuredClone(input as unknown as CharacterDraft);
}
export function validateCharacterProfile(input:unknown,world:WorldState):CharacterProfile{
  if(!isRecord(input))throw new Error("Invalid saved character profile.");
  exact(input,["version","entityId","createdAt","name","startingLocationId","upbringing","background","occupation","ambitions"],
    ["hometownId","preferredName","pronouns","ageYears","relationships"]);
  if(input.version!==1||!phrase(input.entityId,256)||!Number.isSafeInteger(input.createdAt)||
    (input.createdAt as number)<0||(input.createdAt as number)>world.getTime())
    throw new Error("Invalid character profile version or time.");
  const {version,entityId,createdAt,...draft}=input;
  const parsed=parseCharacterDraft(draft);
  const player=world.getPlayer();
  if(!player||player.id!==entityId||
    player.type!==EntityType.HUMAN||player.createdAt!==createdAt||
    !world.entities.has(parsed.startingLocationId))
    throw new Error("Character profile does not match the player identity.");
  validatePlace(world,parsed.startingLocationId,false);
  if(parsed.hometownId!==undefined)validatePlace(world,parsed.hometownId,false);
  return {version:1,entityId:entityId as string,createdAt:createdAt as number,...parsed};
}
function validatePlace(world:WorldState,id:string,active=true):void{
  const place=world.entities.get(id);
  if(!place||(active&&place.status!==EntityStatus.ACTIVE)||
    (place.type!==EntityType.LOCATION&&place.type!==EntityType.HABITAT)||
    place.updatedAt>world.getTime())throw new Error("Character references an unavailable place.");
}
/** New-campaign only. No classes, Trainer prerequisite, compulsory starter,
 * random mechanics, or authoritative NPC relationship creation. */
export function createPlayerCharacter(world:WorldState,input:unknown,
  starting?:{readonly coins:number;readonly items:readonly {readonly itemId:string;readonly quantity:number}[]}):CharacterProfile{
  const draft=parseCharacterDraft(input);
  if(world.getPlayerId()!==null||world.getCharacterProfile()!==undefined)
    throw new Error("This campaign already has a player character.");
  validatePlace(world,draft.startingLocationId);
  if(draft.hometownId!==undefined)validatePlace(world,draft.hometownId);
  const player=world.entities.create({name:draft.name,type:EntityType.HUMAN,
    currentTime:world.getTime(),locationId:draft.startingLocationId});
  world.setPlayer(player.id);
  const profile:CharacterProfile={version:1,entityId:player.id,createdAt:world.getTime(),...draft};
  world.setCharacterProfile(profile);
  if(world.isModuleEnabled("economy"))world.economy.openWallet(player.id,starting?.coins??0,starting?.items??[]);
  return structuredClone(profile);
}
