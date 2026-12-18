import type {WorldState} from "../saves/worldstate.js";
import type {CharacterDraft,CharacterProfile} from "./character-creation.js";
import {parseCharacterDraft,createPlayerCharacter} from "./character-creation.js";
import {EntityStatus,EntityType} from "./types.js";

export interface StartingRequest {
  readonly version:1;
  /** Material assets requested, never derived from occupation prose. */
  readonly coins:number;
  readonly items:readonly {readonly itemId:string;readonly quantity:number}[];
  /** Aspirations and self-reported ties are not proof of consent or appointment. */
  readonly positionClaims?:readonly {readonly institutionId:string;readonly title:string}[];
  readonly relationshipClaims?:readonly {readonly otherId:string;readonly description:string}[];
}
export interface StartingPolicy{
  readonly version:1;
  /** An explicit campaign budget, selected by trusted campaign configuration. */
  readonly coinBudget:number;
  readonly maxItemTypes:number;
  readonly maxItemQuantity:number;
  /** Allocations must match one of the approved, currently registered item IDs. */
  readonly allowedItemIds:readonly string[];
}
export interface StartingReview{
  readonly version:1;
  readonly playerId:string;
  readonly reviewedAt:number;
  readonly approvedCoins:number;
  readonly approvedItems:readonly {readonly itemId:string;readonly quantity:number}[];
  readonly unresolvedClaims:readonly {readonly type:"position"|"relationship";readonly subjectId:string;readonly description:string}[];
  readonly policy:StartingPolicy;
}
const obj=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==="object"&&!Array.isArray(v);
const exact=(v:Record<string,unknown>,required:string[],optional:string[]=[])=>{
  if(required.some(k=>!Object.hasOwn(v,k))||Object.keys(v).some(k=>![...required,...optional].includes(k)))
    throw new Error("Unexpected starting circumstance field.");
};
const int=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;
const str=(v:unknown,max=300):v is string=>typeof v==="string"&&v.trim()===v&&v.length>0&&v.length<=max&&!/[\x00-\x1f\x7f]/.test(v);
export function parseStartingPolicy(input:unknown):StartingPolicy{
  if(!obj(input))throw new Error("Invalid starting policy.");
  exact(input,["version","coinBudget","maxItemTypes","maxItemQuantity","allowedItemIds"]);
  if(input.version!==1||!int(input.coinBudget)||!int(input.maxItemTypes)||!int(input.maxItemQuantity)||
    !Array.isArray(input.allowedItemIds)||input.allowedItemIds.length>128||
    input.allowedItemIds.some(id=>!str(id,256))||new Set(input.allowedItemIds).size!==input.allowedItemIds.length)
    throw new Error("Invalid starting policy.");
  return structuredClone(input as unknown as StartingPolicy);
}
export function parseStartingRequest(input:unknown):StartingRequest{
  if(!obj(input))throw new Error("Invalid starting request.");
  exact(input,["version","coins","items"],["positionClaims","relationshipClaims"]);
  if(input.version!==1||!int(input.coins)||!Array.isArray(input.items)||input.items.length>128)
    throw new Error("Invalid starting request.");
  const itemIds=new Set<string>();
  const items=input.items.map(raw=>{
    if(!obj(raw))throw new Error("Invalid starting item.");
    exact(raw,["itemId","quantity"]);
    if(!str(raw.itemId,256)||!int(raw.quantity)||raw.quantity===0||itemIds.has(raw.itemId))
      throw new Error("Invalid or duplicate starting item.");
    itemIds.add(raw.itemId);
    return {itemId:raw.itemId,quantity:raw.quantity};
  });
  const parseClaims=(value:unknown,type:"position"|"relationship")=>{
    if(value===undefined)return undefined;
    if(!Array.isArray(value)||value.length>32)throw new Error("Invalid starting claims.");
    const names=new Set<string>();
    return value.map(raw=>{
      if(!obj(raw))throw new Error("Invalid starting claim.");
      const key=type==="position"?"institutionId":"otherId",label=type==="position"?"title":"description";
      exact(raw,[key,label]);
      if(!str(raw[key],256)||!str(raw[label],800)||names.has(raw[key]))
        throw new Error("Invalid or duplicated starting claim.");
      names.add(raw[key]);
      return {[key]:raw[key],[label]:raw[label]} as {[key:string]:string};
    });
  };
  const positions=parseClaims(input.positionClaims,"position");
  const relationships=parseClaims(input.relationshipClaims,"relationship");
  return {version:1,coins:input.coins,items,...(positions&&{positionClaims:positions.map(p=>({institutionId:p.institutionId!,title:p.title!}))}),
    ...(relationships&&{relationshipClaims:relationships.map(p=>({otherId:p.otherId!,description:p.description!}))})};
}
/** Pure validation; rejects unauthorized material claims, but never censors a
 * person's identity, occupation, ambitions or subjective upbringing. */
export function reviewStartingCircumstances(world:WorldState,draftInput:unknown,requestInput:unknown,policyInput:unknown){
  const draft=parseCharacterDraft(draftInput),request=parseStartingRequest(requestInput),policy=parseStartingPolicy(policyInput);
  if(world.getPlayerId()!==null)throw new Error("Starting review requires a new character.");
  if((request.coins>0||request.items.length>0)&&!world.isModuleEnabled("economy"))
    throw new Error("Material assets require the economy module.");
  if(request.coins>policy.coinBudget||request.items.length>policy.maxItemTypes||
    request.items.some(item=>item.quantity>policy.maxItemQuantity||!policy.allowedItemIds.includes(item.itemId)))
    throw new Error("Requested assets exceed the approved starting policy.");
  for(const item of request.items){
    const entity=world.entities.get(item.itemId);
    if(!entity||entity.type!==EntityType.ITEM||entity.status!==EntityStatus.ACTIVE)
      throw new Error("Starting items must be existing, available inventory items.");
  }
  for(const itemId of policy.allowedItemIds)
    if(world.entities.get(itemId)?.type!==EntityType.ITEM)
      throw new Error("Starting policy references an unknown item.");
  const unresolved:StartingReview["unresolvedClaims"][number][]=[];
  for(const p of request.positionClaims??[]){
    if(world.entities.get(p.institutionId)?.type!==EntityType.INSTITUTION)
      throw new Error("Position claim references an unknown institution.");
    unresolved.push({type:"position",subjectId:p.institutionId,description:p.title});
  }
  for(const r of request.relationshipClaims??[]){
    const other=world.entities.get(r.otherId);
    if(!other||other.type!==EntityType.HUMAN)throw new Error("Relationship claim references an unknown person.");
    unresolved.push({type:"relationship",subjectId:r.otherId,description:r.description});
  }
  return {draft,request,policy,unresolvedClaims:unresolved};
}
/** Trusted world initializer only; nothing is issued before every requested
 * benefit is validated. Relationship/office requests remain unverified
 * biography annotations, never NPC state mutations or institutional rights. */
export function createReviewedCharacter(world:WorldState,draftInput:unknown,requestInput:unknown,policyInput:unknown):
  {profile:CharacterProfile;review:StartingReview}{
  const planned=reviewStartingCircumstances(world,draftInput,requestInput,policyInput);
  const profile=createPlayerCharacter(world,planned.draft,{
    coins:planned.request.coins,items:planned.request.items
  });
  const review:StartingReview={version:1,playerId:profile.entityId,reviewedAt:world.getTime(),
    approvedCoins:planned.request.coins,approvedItems:structuredClone(planned.request.items),
    unresolvedClaims:structuredClone(planned.unresolvedClaims),policy:planned.policy};
  world.setStartingReview(review);
  return {profile,review:structuredClone(review)};
}
export function validateStartingReview(input:unknown,world:WorldState):StartingReview{
  if(!obj(input))throw new Error("Invalid saved starting review.");
  exact(input,["version","playerId","reviewedAt","approvedCoins","approvedItems","unresolvedClaims","policy"]);
  if(input.version!==1||!str(input.playerId,256)||input.playerId!==world.getPlayerId()||
    !int(input.reviewedAt)||Number(input.reviewedAt)>world.getTime())
    throw new Error("Invalid starting review owner or time.");
  const policy=parseStartingPolicy(input.policy);
  const requested=parseStartingRequest({version:1,coins:input.approvedCoins,items:input.approvedItems});
  if(requested.coins>policy.coinBudget||requested.items.length>policy.maxItemTypes||
    requested.items.some(i=>i.quantity>policy.maxItemQuantity||!policy.allowedItemIds.includes(i.itemId)))
    throw new Error("Starting review exceeds its stated policy.");
  if(!Array.isArray(input.unresolvedClaims)||input.unresolvedClaims.length>64)
    throw new Error("Invalid starting claims.");
  const unresolved=input.unresolvedClaims.map(raw=>{
    if(!obj(raw))throw new Error("Invalid saved claim.");
    exact(raw,["type","subjectId","description"]);
    if((raw.type!=="position"&&raw.type!=="relationship")||!str(raw.subjectId,256)||!str(raw.description,800))
      throw new Error("Invalid saved claim.");
    const e=world.entities.get(raw.subjectId);
    if(!e||e.type!==(raw.type==="position"?EntityType.INSTITUTION:EntityType.HUMAN))
      throw new Error("Starting review references an invalid entity.");
    return {type:raw.type,subjectId:raw.subjectId,description:raw.description} as StartingReview["unresolvedClaims"][number];
  });
  return {version:1,playerId:input.playerId as string,reviewedAt:input.reviewedAt as number,
    approvedCoins:requested.coins,approvedItems:requested.items,unresolvedClaims:unresolved,policy};
}
