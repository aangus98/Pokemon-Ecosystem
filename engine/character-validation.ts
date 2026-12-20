import type {WorldState} from "../saves/worldstate.js";
import type {CharacterDraft,CharacterProfile} from "./character-creation.js";
import {parseCharacterDraft,createPlayerCharacter} from "./character-creation.js";
import {EntityStatus,EntityType} from "./types.js";
import type {Personality} from "./types.js";
import speciesData from "../data/species.json" with {type:"json"};

const SPECIES=new Set((speciesData as {id:string}[]).map(s=>s.id));
const TRAITS=["openness","conscientiousness","extraversion","agreeableness","emotionalStability",
  "ambition","courage","compassion","integrity","patience"] as const;
/** Player-chosen attributes (decision 014). Each is checked against the campaign
 * policy before anything is created; none grants money, office or canon. */
export interface StartingAttributes {
  /** The player's own character traits, 0–100. The engine records them and
   * never steers the player with them. */
  readonly personality?:Readonly<Partial<Personality>>;
  /** Birth date (YYYY-MM-DD); with the families module it sets age and life stage. */
  readonly born?:string;
  /** Prior learning, in hours, from the stated background (education module). */
  readonly skills?:readonly {readonly skillId:string;readonly practiceHours:number;readonly studyHours:number}[];
  /** How the character looks, in the player's words. */
  readonly appearance?:string;
}
export interface StartingCompanion{readonly speciesId:string;readonly name:string}

export interface StartingRequest {
  readonly version:1;
  /** Material assets requested, never derived from occupation prose. */
  readonly coins:number;
  readonly items:readonly {readonly itemId:string;readonly quantity:number}[];
  /** Aspirations and self-reported ties are not proof of consent or appointment. */
  readonly positionClaims?:readonly {readonly institutionId:string;readonly title:string}[];
  readonly relationshipClaims?:readonly {readonly otherId:string;readonly description:string}[];
  readonly attributes?:StartingAttributes;
  /** A Pokémon companion at the start, if the campaign allows its species. */
  readonly companion?:StartingCompanion;
}
export interface StartingPolicy{
  readonly version:1;
  /** An explicit campaign budget, selected by trusted campaign configuration. */
  readonly coinBudget:number;
  readonly maxItemTypes:number;
  readonly maxItemQuantity:number;
  /** Allocations must match one of the approved, currently registered item IDs. */
  readonly allowedItemIds:readonly string[];
  /** Most background hours (practice plus study) per skill; absent means none. */
  readonly maxBackgroundHours?:number;
  /** Species a starting companion may be; absent means no starting companion. */
  readonly companionSpeciesIds?:readonly string[];
  /** The ration item a starting companion is cared for with. */
  readonly companionRationId?:string;
}
export interface StartingReview{
  readonly version:1;
  readonly playerId:string;
  readonly reviewedAt:number;
  readonly approvedCoins:number;
  readonly approvedItems:readonly {readonly itemId:string;readonly quantity:number}[];
  readonly unresolvedClaims:readonly {readonly type:"position"|"relationship";readonly subjectId:string;readonly description:string}[];
  readonly policy:StartingPolicy;
  readonly approvedAttributes?:StartingAttributes;
  readonly approvedCompanion?:StartingCompanion & {readonly companionId:string};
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
  exact(input,["version","coinBudget","maxItemTypes","maxItemQuantity","allowedItemIds"],["maxBackgroundHours","companionSpeciesIds","companionRationId"]);
  const ids=(v:unknown)=>Array.isArray(v)&&v.length<=128&&v.every(id=>str(id,256))&&new Set(v).size===v.length;
  if(input.version!==1||!int(input.coinBudget)||!int(input.maxItemTypes)||!int(input.maxItemQuantity)||!ids(input.allowedItemIds)||
    (input.maxBackgroundHours!==undefined&&(!int(input.maxBackgroundHours)||input.maxBackgroundHours>20_000))||
    (input.companionSpeciesIds!==undefined&&(!ids(input.companionSpeciesIds)||(input.companionSpeciesIds as string[]).some(id=>!SPECIES.has(id))))||
    ((input.companionSpeciesIds===undefined)!==(input.companionRationId===undefined))||
    (input.companionRationId!==undefined&&!str(input.companionRationId,256)))
    throw new Error("Invalid starting policy.");
  return structuredClone(input as unknown as StartingPolicy);
}
export function parseStartingRequest(input:unknown):StartingRequest{
  if(!obj(input))throw new Error("Invalid starting request.");
  exact(input,["version","coins","items"],["positionClaims","relationshipClaims","attributes","companion"]);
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
  const attributes=input.attributes===undefined?undefined:parseAttributes(input.attributes);
  const companion=input.companion===undefined?undefined:parseCompanion(input.companion);
  return {version:1,coins:input.coins,items,...(positions&&{positionClaims:positions.map(p=>({institutionId:p.institutionId!,title:p.title!}))}),
    ...(relationships&&{relationshipClaims:relationships.map(p=>({otherId:p.otherId!,description:p.description!}))}),
    ...(attributes&&{attributes}),...(companion&&{companion})};
}
const isoDay=(v:unknown):v is string=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&new Date(v+"T00:00:00Z").toISOString().slice(0,10)===v;
function parseAttributes(input:unknown):StartingAttributes{
  if(!obj(input))throw new Error("Invalid starting attributes.");
  exact(input,[],["personality","born","skills","appearance"]);
  let personality:Partial<Personality>|undefined;
  if(input.personality!==undefined){
    const traits=input.personality;
    if(!obj(traits)||Object.keys(traits).some(k=>!(TRAITS as readonly string[]).includes(k)||
      !Number.isInteger(traits[k])||(traits[k] as number)<0||(traits[k] as number)>100))
      throw new Error("Personality traits are whole numbers from 0 to 100.");
    personality=Object.fromEntries(TRAITS.filter(t=>Object.hasOwn(input.personality as object,t)).map(t=>[t,(input.personality as Record<string,number>)[t]]));
  }
  if(input.born!==undefined&&!isoDay(input.born))throw new Error("A birth date is YYYY-MM-DD.");
  if(input.appearance!==undefined&&!str(input.appearance,2000))throw new Error("Invalid appearance.");
  let skills:StartingAttributes["skills"];
  if(input.skills!==undefined){
    if(!Array.isArray(input.skills)||input.skills.length>32)throw new Error("Invalid starting skills.");
    const seen=new Set<string>();
    skills=input.skills.map(raw=>{
      if(!obj(raw))throw new Error("Invalid starting skill.");
      exact(raw,["skillId","practiceHours","studyHours"]);
      if(!str(raw.skillId,64)||seen.has(raw.skillId)||!int(raw.practiceHours)||!int(raw.studyHours)||raw.practiceHours+raw.studyHours===0)
        throw new Error("Invalid or duplicate starting skill.");
      seen.add(raw.skillId);
      return {skillId:raw.skillId,practiceHours:raw.practiceHours,studyHours:raw.studyHours};
    });
  }
  return {...(personality&&{personality}),...(input.born!==undefined&&{born:input.born as string}),
    ...(skills&&{skills}),...(input.appearance!==undefined&&{appearance:input.appearance as string})};
}
function parseCompanion(input:unknown):StartingCompanion{
  if(!obj(input))throw new Error("Invalid starting companion.");
  exact(input,["speciesId","name"]);
  if(!str(input.speciesId,64)||!str(input.name,120))throw new Error("Invalid starting companion.");
  return {speciesId:input.speciesId,name:input.name};
}
const ageOn=(born:string,now:Date)=>{
  const b=new Date(born+"T00:00:00Z");
  let age=now.getUTCFullYear()-b.getUTCFullYear();
  if(now.getUTCMonth()<b.getUTCMonth()||(now.getUTCMonth()===b.getUTCMonth()&&now.getUTCDate()<b.getUTCDate()))age--;
  return age;
};
/** Attributes and companion within policy and the world's enabled modules. */
function checkChoices(world:WorldState,draft:CharacterDraft,request:StartingRequest,policy:StartingPolicy):void{
  const a=request.attributes;
  if(a?.born!==undefined){
    if(!world.isModuleEnabled("families"))throw new Error("A birth date requires the families module.");
    const now=world.getCurrentDate(),age=ageOn(a.born,now);
    if(age<0)throw new Error("A character is born before the campaign starts.");
    if(draft.ageYears!==undefined&&draft.ageYears!==age)throw new Error("The stated age does not match the birth date.");
  }
  if(a?.skills?.length){
    if(!world.isModuleEnabled("education"))throw new Error("Starting skills require the education module.");
    const known=new Set(world.education.skills().map(s=>s.id));
    for(const s of a.skills){
      if(!known.has(s.skillId))throw new Error(`Unknown skill: ${s.skillId}.`);
      if(s.practiceHours+s.studyHours>(policy.maxBackgroundHours??0))throw new Error("Starting skills exceed the approved starting policy.");
    }
  }
  const c=request.companion;
  if(c){
    if(!world.isModuleEnabled("companions"))throw new Error("A starting companion requires the companions module.");
    if(!policy.companionSpeciesIds?.includes(c.speciesId))throw new Error("That companion species is not allowed by the starting policy.");
    const ration=world.entities.get(policy.companionRationId!);
    if(ration?.type!==EntityType.ITEM||ration.status!==EntityStatus.ACTIVE)throw new Error("The starting policy names no available companion ration.");
  }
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
  checkChoices(world,draft,request,policy);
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
  const me=profile.entityId,a=planned.request.attributes,c=planned.request.companion;
  if(a?.born!==undefined)world.families.recordPerson(me,{born:a.born});
  for(const s of a?.skills??[])
    world.education.background(me,s.skillId,{practiceHours:s.practiceHours,studyHours:s.studyHours,note:"Reviewed starting background."});
  let companionId:string|undefined;
  if(c){
    companionId=world.entities.create({name:c.name,type:EntityType.POKEMON,locationId:planned.draft.startingLocationId,currentTime:world.getTime()}).id;
    world.companions.register({companionId,handlerId:me,rationId:planned.policy.companionRationId!,nutrition:80,energy:80,travelsWithHandler:true});
    if(world.isModuleEnabled("physiology"))world.physiology.establish(companionId,c.speciesId);
  }
  const review:StartingReview={version:1,playerId:me,reviewedAt:world.getTime(),
    approvedCoins:planned.request.coins,approvedItems:structuredClone(planned.request.items),
    unresolvedClaims:structuredClone(planned.unresolvedClaims),policy:planned.policy,
    ...(a&&{approvedAttributes:structuredClone(a)}),...(c&&companionId&&{approvedCompanion:{...c,companionId}})};
  world.setStartingReview(review);
  return {profile,review:structuredClone(review)};
}
export function validateStartingReview(input:unknown,world:WorldState):StartingReview{
  if(!obj(input))throw new Error("Invalid saved starting review.");
  exact(input,["version","playerId","reviewedAt","approvedCoins","approvedItems","unresolvedClaims","policy"],["approvedAttributes","approvedCompanion"]);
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
  const attributes=input.approvedAttributes===undefined?undefined:parseAttributes(input.approvedAttributes);
  if(attributes?.skills?.some(s=>s.practiceHours+s.studyHours>(policy.maxBackgroundHours??0)))
    throw new Error("Starting review exceeds its stated policy.");
  let companion:StartingReview["approvedCompanion"];
  if(input.approvedCompanion!==undefined){
    const raw=input.approvedCompanion;
    if(!obj(raw))throw new Error("Invalid saved companion.");
    exact(raw,["speciesId","name","companionId"]);
    const parsed=parseCompanion({speciesId:raw.speciesId,name:raw.name});
    if(!str(raw.companionId,256)||world.entities.get(raw.companionId)?.type!==EntityType.POKEMON||!policy.companionSpeciesIds?.includes(parsed.speciesId))
      throw new Error("Starting review references an invalid companion.");
    companion={...parsed,companionId:raw.companionId};
  }
  return {version:1,playerId:input.playerId as string,reviewedAt:input.reviewedAt as number,
    approvedCoins:requested.coins,approvedItems:requested.items,unresolvedClaims:unresolved,policy,
    ...(attributes&&{approvedAttributes:attributes}),...(companion&&{approvedCompanion:companion})};
}
