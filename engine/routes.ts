import type { WorldEvent } from "./events.js";
import type { WorldState } from "../saves/worldstate.js";
import { canReachTime } from "./validation.js";
import { EntityType } from "./types.js";
import type { LocationId, SimulationTime } from "./types.js";

export type Terrain = "road"|"forest"|"mountain"|"coast"|"sea"|"urban";
export type TransportMode = "walk"|"bicycle"|"road_vehicle"|"rail"|"ferry";
export interface RouteTransport {readonly mode:TransportMode;readonly terrain:Terrain;readonly distanceKm:number;readonly fareCoins:number;readonly signposted?:boolean;}
const ACCESS_EVENT = "routes.access-change";
type RouteWorld = Pick<WorldState, "entities" | "events" | "getTime" | "getCurrentDate">;

export interface TravelRoute {
  originId: LocationId;
  destinationId: LocationId;
  durationSeconds: number;
  closed?: true;
  transport?: RouteTransport;
}

export class RouteNetwork {
  private readonly routes = new Map<LocationId, Map<LocationId, TravelRoute>>();

  constructor(private readonly world: RouteWorld) {
    world.events.registerHandler(ACCESS_EVENT, {
      execute: (event, reportResult) => {
        const [originId, destinationId] = event.entityIds;
        const payload = event.payload;
        if (
          !originId || !destinationId || !payload || typeof payload !== "object" || Array.isArray(payload) ||
          typeof payload.open !== "boolean" || typeof payload.bothDirections !== "boolean"
        ) throw new Error("Invalid trail access change.");

        const routes = this.accessRoutes(originId, destinationId, payload.bothDirections);
        const changes=routes.filter(route=>(!route.closed)!==payload.open).map(route=>({originId:route.originId,destinationId:route.destinationId,open:payload.open as boolean}));
        for (const route of routes) {
          if (payload.open) delete route.closed;
          else route.closed = true;
        }
        reportResult({changes});
      }
    });
  }

  add(route: TravelRoute): void {
    const { originId, destinationId, durationSeconds } = route;
    if (originId === destinationId || !this.isPlace(originId) || !this.isPlace(destinationId)) {
      throw new Error("A route must connect two distinct locations or habitats.");
    }
    if (!Number.isSafeInteger(durationSeconds) || durationSeconds <= 0) {
      throw new Error("A route needs a positive duration in whole seconds.");
    }

    const destinations = this.routes.get(originId) ?? new Map<LocationId, TravelRoute>();
    if (destinations.has(destinationId)) throw new Error("This route already exists.");
    if (route.closed !== undefined && route.closed !== true) throw new Error("Invalid saved route access.");
    if(route.transport!==undefined){
      const t=route.transport;
      if(!t||!["walk","bicycle","road_vehicle","rail","ferry"].includes(t.mode)||
        !["road","forest","mountain","coast","sea","urban"].includes(t.terrain)||
        !Number.isFinite(t.distanceKm)||t.distanceKm<=0||t.distanceKm>100000||
        !Number.isSafeInteger(t.fareCoins)||t.fareCoins<0||t.fareCoins>1_000_000||
        (t.signposted!==undefined&&typeof t.signposted!=="boolean")||
        (t.mode==="walk"&&t.fareCoins!==0)||
        (t.terrain==="sea"&&!["ferry"].includes(t.mode)))throw new Error("Invalid route transport specification.");
    }
    destinations.set(destinationId, { originId, destinationId, durationSeconds, ...(route.closed && { closed: true }),...(route.transport&&{transport:{...route.transport}}) });
    this.routes.set(originId, destinations);
  }

  getDuration(originId: LocationId, destinationId: LocationId): number | undefined {
    const route = this.routes.get(originId)?.get(destinationId);
    return route?.closed || (route?.transport?.fareCoins??0)>0 ? undefined : route?.durationSeconds;
  }

  /** Private engine quote, including paid routes; never an asserted player-known timetable. */
  getTransport(originId:LocationId,destinationId:LocationId):TravelRoute|undefined {
    const route=this.routes.get(originId)?.get(destinationId);
    return route?{...route,...(route.transport&&{transport:{...route.transport}})}:undefined;
  }

  getRoutesFrom(originId: LocationId): TravelRoute[] {
    const destinations = this.routes.get(originId);
    if (!destinations) return [];
    return Array.from(destinations.values(), route => ({ ...route,...(route.transport&&{transport:{...route.transport}}) }));
  }

  scheduleAccessChange(
    originId: LocationId, destinationId: LocationId, dueAt: SimulationTime, open: boolean, bothDirections = false
  ): WorldEvent {
    this.accessRoutes(originId, destinationId, bothDirections);
    if (!canReachTime(this.world, dueAt) || typeof open !== "boolean") throw new Error("Invalid trail access change.");
    return this.world.events.schedule({
      type: ACCESS_EVENT, kind: "scheduled", dueAt, priority: 2,
      entityIds: [originId, destinationId], payload: { open, bothDirections }
    });
  }

  private accessRoutes(origin: LocationId, destination: LocationId, bothDirections: boolean): TravelRoute[] {
    const outbound = this.routes.get(origin)?.get(destination);
    if (!outbound) throw new Error("Trail access requires an existing route.");
    if (!bothDirections) return [outbound];
    const inbound = this.routes.get(destination)?.get(origin);
    if (!inbound) throw new Error("Two-way trail access requires a return route.");
    return [outbound, inbound];
  }

  exportSnapshot(): TravelRoute[] {
    return Array.from(this.routes.keys()).flatMap(originId => this.getRoutesFrom(originId));
  }

  private isPlace(id: LocationId): boolean {
    const type = this.world.entities.get(id)?.type;
    return type === EntityType.LOCATION || type === EntityType.HABITAT;
  }
}
