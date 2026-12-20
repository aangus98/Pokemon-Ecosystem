import { EntityType } from "./types.js";

/** Original game design (category: original; source: living-world-design-register).
 * Places below a settlement: a district of a town, a property (a holding of
 * land), a building on it, and a site (a room, yard, dock or other spot) that
 * may nest inside any of them. Regions, settlements, landmarks and habitats
 * carry no `placeKind`; saves written before this field existed stay valid. */
export const FINE_PLACE_KINDS=["district","property","building","site"] as const;
export type FinePlaceKind=typeof FINE_PLACE_KINDS[number];
export const isFinePlaceKind=(v:unknown):v is FinePlaceKind=>FINE_PLACE_KINDS.includes(v as FinePlaceKind);

/** "place" is any location without a fine kind: a region, settlement or landmark. */
const PARENTS:Record<FinePlaceKind,readonly ("place"|FinePlaceKind)[]>={
  district:["place","district"],
  property:["place","district"],
  building:["place","district","property"],
  site:["place","district","property","building","site"]
};
interface PlaceLike{readonly type:EntityType;readonly placeKind?:FinePlaceKind}
const isPlace=(t:EntityType)=>t===EntityType.LOCATION||t===EntityType.HABITAT;

/** Null when `child` may lie inside `parent`; otherwise the reason it may not.
 * Non-place entities (people, businesses, items) may be at any place. */
export function containmentProblem(child:PlaceLike,parent:PlaceLike):string|null{
  if(child.placeKind!==undefined){
    if(!isFinePlaceKind(child.placeKind)||child.type!==EntityType.LOCATION)return "Only a location can be a district, property, building or site.";
    if(parent.type!==EntityType.LOCATION||!PARENTS[child.placeKind].includes(parent.placeKind??"place"))
      return `A ${child.placeKind} cannot lie inside ${parent.placeKind?`a ${parent.placeKind}`:parent.type===EntityType.HABITAT?"a habitat":"that place"}.`;
    return null;
  }
  if(isPlace(child.type)&&parent.placeKind!==undefined&&parent.placeKind!=="district")
    return `A settlement, landmark or habitat cannot lie inside a ${parent.placeKind}.`;
  return null;
}
