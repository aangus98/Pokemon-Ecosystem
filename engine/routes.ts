import type { EntityRegistry } from "./entities.js";
import { EntityType } from "./types.js";
import type { LocationId } from "./types.js";

export interface TravelRoute {
  originId: LocationId;
  destinationId: LocationId;
  durationSeconds: number;
}

export class RouteNetwork {
  private readonly routes = new Map<LocationId, Map<LocationId, number>>();

  constructor(private readonly entities: EntityRegistry) {}

  add(route: TravelRoute): void {
    const { originId, destinationId, durationSeconds } = route;
    if (originId === destinationId || !this.isPlace(originId) || !this.isPlace(destinationId)) {
      throw new Error("A route must connect two distinct locations or habitats.");
    }
    if (!Number.isSafeInteger(durationSeconds) || durationSeconds <= 0) {
      throw new Error("A route needs a positive duration in whole seconds.");
    }

    const destinations = this.routes.get(originId) ?? new Map<LocationId, number>();
    if (destinations.has(destinationId)) throw new Error("This route already exists.");
    destinations.set(destinationId, durationSeconds);
    this.routes.set(originId, destinations);
  }

  getDuration(originId: LocationId, destinationId: LocationId): number | undefined {
    return this.routes.get(originId)?.get(destinationId);
  }

  getRoutesFrom(originId: LocationId): TravelRoute[] {
    const destinations = this.routes.get(originId);
    if (!destinations) return [];
    return Array.from(destinations, ([destinationId, durationSeconds]) => ({
      originId, destinationId, durationSeconds
    }));
  }

  exportSnapshot(): TravelRoute[] {
    return Array.from(this.routes.keys()).flatMap(originId => this.getRoutesFrom(originId));
  }

  private isPlace(id: LocationId): boolean {
    const type = this.entities.get(id)?.type;
    return type === EntityType.LOCATION || type === EntityType.HABITAT;
  }
}
