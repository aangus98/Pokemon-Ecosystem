import { createHash } from "node:crypto";
import { canonNameKey,validateGeography } from "./canon.js";
import { EntityStatus,EntityType,SimulationTier } from "./types.js";
import type { BaseEntity } from "./types.js";
import type { WorldState } from "../saves/worldstate.js";
import { FINE_PLACE_KINDS,containmentProblem,isFinePlaceKind } from "./places.js";
import type { FinePlaceKind } from "./places.js";

/** Editorial geographic proposals. Familiar names are not a claim that an
 * exact edition or episode has been verified; authority is resolved by II.4.1. */
export const REGION_IDS=["kanto","johto","hoenn","sinnoh","unova","kalos","alola","galar","paldea"] as const;
export type RegionId=typeof REGION_IDS[number];
export type PlaceKind="region"|"settlement"|"landmark"|"habitat"|FinePlaceKind;
const PLACE_KINDS:readonly string[]=["region","settlement","landmark","habitat",...FINE_PLACE_KINDS];
const asEntity=(kind:PlaceKind)=>({type:kind==="habitat"?EntityType.HABITAT:EntityType.LOCATION,...(isFinePlaceKind(kind)&&{placeKind:kind})});
export type GeographicOrigin="reference_candidate"|"original";
export interface AtlasPlace{
  readonly id:string;
  readonly parentId:string|null;
  readonly name:string;
  readonly kind:PlaceKind;
  readonly origin:GeographicOrigin;
  /** Editorial attribution only; NOT a verified CanonOrigin. */
  readonly sourceId:string;
  readonly habitatProfileId?:string;
}
export interface AtlasDefinition{readonly version:1;readonly places:readonly AtlasPlace[];}
export interface AtlasIndex{
  readonly roots:readonly AtlasPlace[];
  place(id:string):AtlasPlace|undefined;
  children(parentId:string):readonly AtlasPlace[];
  ancestry(id:string):readonly AtlasPlace[];
  regionOf(id:string):RegionId|undefined;
}
const slug=(v:unknown):v is string=>typeof v==="string"&&/^[a-z][a-z0-9:-]{1,127}$/.test(v);
const text=(v:unknown):v is string=>typeof v==="string"&&v.trim()===v&&!!v&&v.length<=120&&!/[\x00-\x1f\x7f]/.test(v);
const isObject=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==="object"&&!Array.isArray(v);
const fields=(v:Record<string,unknown>,required:readonly string[],optional:readonly string[]=[])=>{
  if(required.some(k=>!Object.hasOwn(v,k))||Object.keys(v).some(k=>![...required,...optional].includes(k)))
    throw new Error("Invalid geographic record fields.");
};
export function validateAtlas(input:unknown):AtlasIndex{
  if(!isObject(input))throw new Error("Invalid geographic atlas.");
  fields(input,["version","places"]);
  if(input.version!==1||!Array.isArray(input.places)||input.places.length>20000)
    throw new Error("Invalid atlas version or size.");
  const places:AtlasPlace[]=[],ids=new Map<string,AtlasPlace>();
  for(const item of input.places){
    if(!isObject(item))throw new Error("Invalid atlas place.");
    fields(item,["id","parentId","name","kind","origin","sourceId"],["habitatProfileId"]);
    if(!slug(item.id)||ids.has(item.id)||!text(item.name)||
       (item.parentId!==null&&!slug(item.parentId))||
       !PLACE_KINDS.includes(item.kind as string)||
       !["reference_candidate","original"].includes(item.origin as string)||
       !slug(item.sourceId)||item.habitatProfileId!==undefined&&!slug(item.habitatProfileId))
      throw new Error("Invalid or duplicate atlas place.");
    if(item.kind==="region"&&item.parentId!==null||item.kind!=="region"&&item.parentId===null)
      throw new Error("Invalid region or nested geography.");
    if(item.kind!=="habitat"&&item.habitatProfileId!==undefined)
      throw new Error("Habitat profile belongs only to a habitat.");
    const p=item as unknown as AtlasPlace;places.push(structuredClone(p));ids.set(p.id,p);
  }
  const roots=places.filter(p=>p.parentId===null);
  if(roots.length!==9||roots.some(p=>p.kind!=="region")||
     REGION_IDS.some(r=>!ids.has(`region:${r}`))||
     roots.some(p=>!REGION_IDS.includes(p.id.slice(7) as RegionId)||p.id!==`region:${canonNameKey(p.name)}`))
    throw new Error("Atlas requires exactly the nine established region identities.");
  const siblings=new Set<string>();
  for(const p of places){
    if(p.parentId!==null&&!ids.has(p.parentId))throw new Error("Atlas has a missing parent.");
    if(p.parentId!==null&&ids.get(p.parentId)?.kind==="habitat")
      throw new Error("A habitat cannot contain settlements.");
    if(p.parentId!==null){
      const parent=ids.get(p.parentId)!;
      if(isFinePlaceKind(p.kind)&&parent.kind==="region")throw new Error("Places below a settlement cannot sit directly in a region.");
      const problem=containmentProblem(asEntity(p.kind),asEntity(parent.kind));
      if(problem)throw new Error(problem);
    }
    const key=JSON.stringify([p.parentId,canonNameKey(p.name)]);
    if(siblings.has(key))throw new Error("Atlas contains duplicate sibling place names.");
    siblings.add(key);
    const visited=new Set<string>(),path=[p.id];
    let cursor:AtlasPlace|undefined=p;
    while(cursor){
      if(visited.has(cursor.id))throw new Error("Geographic hierarchy contains a cycle.");
      visited.add(cursor.id);
      if(cursor.parentId===null){
        if(cursor.kind!=="region")throw new Error("Place is not rooted in a region.");
        break;
      }
      cursor=ids.get(cursor.parentId);
      if(!cursor)throw new Error("Place has an unknown ancestor.");
      path.push(cursor.id);
    }
  }
  return {
    roots:structuredClone(roots),
    place:(id)=>structuredClone(ids.get(id)),
    children:(parentId)=>structuredClone(places.filter(p=>p.parentId===parentId)),
    ancestry:(id)=>{
      const result:AtlasPlace[]=[];let p=ids.get(id);
      while(p){result.push(structuredClone(p));p=p.parentId===null?undefined:ids.get(p.parentId);}
      return result;
    },
    regionOf:(id)=>{
      const p=ids.get(id);if(!p)return undefined;
      let cursor:AtlasPlace=p;
      while(cursor.parentId!==null)cursor=ids.get(cursor.parentId)!;
      return cursor.id.slice(7) as RegionId;
    }
  };
}
const stableId=(id:string)=>"location-geo-"+createHash("sha256").update(id).digest("hex").slice(0,32);
export function atlasEntityId(placeId:string):string {
  if(!slug(placeId))throw new Error("Invalid geographic ID.");
  return stableId(placeId);
}
function entityOf(place:AtlasPlace,time:number):BaseEntity{
  return {id:atlasEntityId(place.id),name:place.name,
    type:place.kind==="habitat"?EntityType.HABITAT:EntityType.LOCATION,
    status:EntityStatus.ACTIVE,
    locationId:place.parentId===null?null:atlasEntityId(place.parentId),
    createdAt:time,updatedAt:time,
    simulationTier:place.kind==="region"?SimulationTier.REGIONAL:SimulationTier.LOCAL,
    ...(place.habitatProfileId&&{habitatProfileId:place.habitatProfileId}),
    ...(isFinePlaceKind(place.kind)&&{placeKind:place.kind})};
}
/** Atomically seed a NEW empty geography. Do not rewrite legacy saves or
 * infer that an editorial candidate is officially verified. Caller controls
 * when the new world and its checkpoint are committed. */
export function seedAtlas(world:WorldState,definition:AtlasDefinition):ReadonlyMap<string,string>{
  const index=validateAtlas(definition),before=world.entities.getAll(),time=world.getTime();
  if(before.some(e=>e.type===EntityType.LOCATION||e.type===EntityType.HABITAT))
    throw new Error("Atlas seeding requires an empty geography.");
  const ordered:AtlasPlace[]=[];
  const visit=(id:string)=>{
    const p=index.place(id)!;ordered.push(p);
    for(const child of index.children(id))visit(child.id);
  };
  for(const root of index.roots)visit(root.id);
  const proposed=ordered.map(p=>entityOf(p,time));
  const existing=new Set(before.map(e=>e.id));
  if(proposed.some(e=>existing.has(e.id)))throw new Error("Atlas ID collides with an existing entity.");
  validateGeography([...before,...proposed]);
  for(const e of proposed)world.entities.register(e);
  return new Map(ordered.map(p=>[p.id,atlasEntityId(p.id)]));
}
/** An original locality is strictly a child of an existing geography node.
 * Its stable ID derives from the parent and an explicitly supplied unique
 * local slug; stable across separate campaign worlds and branch copies.
 * No routes, wallets or authorities are created as side effects. A district,
 * property, building or site (II.4 closure) follows the nesting rules of
 * engine/places.ts. */
export function addOriginalPlace(world:WorldState,input:{
  parentId:string;slug:string;name:string;kind:Exclude<PlaceKind,"region">;
  habitatProfileId?:string;
}):BaseEntity{
  if(!slug(input.slug)||!text(input.name)||!PLACE_KINDS.includes(input.kind)||(input.kind as string)==="region"||
    (input.kind!=="habitat"&&input.habitatProfileId!==undefined)||
    input.habitatProfileId!==undefined&&!slug(input.habitatProfileId))
    throw new Error("Invalid original geographic proposal.");
  const parent=world.entities.get(input.parentId);
  if(!parent||parent.status!==EntityStatus.ACTIVE||parent.type!==EntityType.LOCATION)
    throw new Error("Original geography requires an active place parent.");
  const id=atlasEntityId(`original:${input.parentId.slice(0,80)}:${input.slug}`);
  const time=world.getTime();
  const entity:BaseEntity={id,name:input.name,type:input.kind==="habitat"?EntityType.HABITAT:EntityType.LOCATION,
    locationId:parent.id,status:EntityStatus.ACTIVE,createdAt:time,updatedAt:time,simulationTier:SimulationTier.LOCAL,
    ...(input.habitatProfileId&&{habitatProfileId:input.habitatProfileId}),
    ...(isFinePlaceKind(input.kind)&&{placeKind:input.kind})};
  if(isFinePlaceKind(input.kind)&&parent.locationId===null)throw new Error("Places below a settlement cannot sit directly in a region.");
  const nesting=containmentProblem(entity,parent);
  if(nesting)throw new Error(nesting);
  if(world.entities.has(id))throw new Error("Original place identity already exists.");
  validateGeography([...world.entities.getAll(),entity]);
  world.entities.register(entity);
  return structuredClone(entity);
}
