import type {WorldState} from "../saves/worldstate.js";
import type {TravelRoute,TransportMode,Terrain} from "./routes.js";
/** Explicitly authored travel links, not inferred from atlas containment.
 * Planning values are simulation estimates, never claims of real distances. */
export interface AuthoredConnection{
  readonly originId:string;readonly destinationId:string;
  readonly distanceKm:number;readonly terrain:Terrain;readonly mode:TransportMode;
  readonly fareCoins:number;readonly bidirectional?:boolean;readonly signposted?:boolean;
}
const speeds:Record<TransportMode,number>={walk:4.5,bicycle:15,road_vehicle:50,rail:90,ferry:24};
const terrainMultiplier:Record<Terrain,number>={road:1,forest:1.5,mountain:2.5,coast:1.2,sea:1.1,urban:1.4};
function validConnection(c:AuthoredConnection,world:WorldState):void{
  if(!c||typeof c!=="object"||Object.keys(c).some(k=>!["originId","destinationId","distanceKm","terrain","mode","fareCoins","bidirectional","signposted"].includes(k))||
    !["walk","bicycle","road_vehicle","rail","ferry"].includes(c.mode)||
    !["road","forest","mountain","coast","sea","urban"].includes(c.terrain)||
    !Number.isFinite(c.distanceKm)||c.distanceKm<=0||c.distanceKm>100000||
    !Number.isSafeInteger(c.fareCoins)||c.fareCoins<0||c.fareCoins>1_000_000||
    c.bidirectional!==undefined&&typeof c.bidirectional!=="boolean"||
    c.signposted!==undefined&&typeof c.signposted!=="boolean"||
    c.mode==="walk"&&c.fareCoins!==0||
    c.terrain==="sea"&&c.mode!=="ferry"||
    c.mode==="ferry"&&c.terrain!=="sea"&&c.terrain!=="coast"||
    (c.mode==="rail"||c.mode==="road_vehicle")&&c.terrain==="mountain"||
    c.fareCoins>0&&!world.isModuleEnabled("economy"))throw new Error("Invalid or unavailable transport link.");
}
export function calculateTravelSeconds(c:Pick<AuthoredConnection,"distanceKm"|"mode"|"terrain">):number{
  const kmh=speeds[c.mode],multiplier=terrainMultiplier[c.terrain];
  if(!kmh||!multiplier||!Number.isFinite(c.distanceKm)||c.distanceKm<=0||c.distanceKm>100000)
    throw new Error("Invalid transport estimate.");
  // Round floating-point noise before ceiling the actual duration.
  const seconds=Math.ceil(Math.round(c.distanceKm/kmh*3600*multiplier*1_000_000)/1_000_000);
  if(!Number.isSafeInteger(seconds)||seconds<=0)throw new Error("Invalid travel duration.");
  return seconds;
}
/** Preflight both directions before mutating the route registry. The caller
 * owns the trusted geography configuration transaction. */
export function addTransportConnection(world:WorldState,c:AuthoredConnection):readonly TravelRoute[]{
  validConnection(c,world);
  const seconds=calculateTravelSeconds(c),metadata={terrain:c.terrain,mode:c.mode,distanceKm:c.distanceKm,fareCoins:c.fareCoins,...(c.signposted&&{signposted:true})};
  const routes:TravelRoute[]=[{originId:c.originId,destinationId:c.destinationId,durationSeconds:seconds,transport:metadata}];
  if(c.bidirectional)routes.push({originId:c.destinationId,destinationId:c.originId,durationSeconds:seconds,transport:metadata});
  if(routes.some(r=>r.originId===r.destinationId||world.routes.getTransport(r.originId,r.destinationId)))
    throw new Error("Transport link overlaps an existing route.");
  for(const r of routes){
    const origin=world.entities.get(r.originId),destination=world.entities.get(r.destinationId);
    if(!origin||!destination||!["location","habitat"].includes(origin.type)||!["location","habitat"].includes(destination.type))
      throw new Error("Transport link requires existing places.");
  }
  for(const r of routes)world.routes.add(r);
  return routes;
}
/** A paid link cannot be traversed via free route APIs. The player must
 * explicitly authorize this transport choice and the fare once. */
export function transportQuote(world:WorldState,actorId:string,destinationId:string,mode:TransportMode){
  const actor=world.entities.get(actorId),origin=actor?.locationId;
  if(!origin)return undefined;
  const route=world.routes.getTransport(origin,destinationId);
  if(!route||route.closed||!route.transport||route.transport.mode!==mode)return undefined;
  const fare=route.transport.fareCoins;
  if(fare>0&&(!world.isModuleEnabled("economy")||world.economy.getWallet(actorId).balance<fare))
    return undefined;
  return {route,durationSeconds:route.durationSeconds,fareCoins:fare};
}
