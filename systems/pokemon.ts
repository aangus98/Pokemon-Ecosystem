import { TIME } from "../engine/clock.js";
import type { WorldEvent } from "../engine/events.js";
import { EntityStatus, EntityType } from "../engine/types.js";
import type { EntityId, LocationId, SimulationTime } from "../engine/types.js";
import { canReachTime } from "../engine/validation.js";
import type { WorldState } from "../saves/worldstate.js";
import type { FieldGuide } from "./ecology.js";

const BEHAVIOR_EVENT = "wildlife.behavior";
const DISTURBANCE_EVENT = "wildlife.disturbance";

type Site = {
  id: LocationId;
  cover: string[];
  food: string[];
  withinActiveHours: boolean;
  disturbed: boolean;
};

type Activity =
  | {
      kind: "moving";
      locationId: LocationId;
      fromLocationId: LocationId | null;
      reason: "food" | "disturbance" | "site-unavailable";
    }
  | { kind: "foraging"; locationId: LocationId; food: string[] }
  | { kind: "resting" | "sheltering"; locationId: LocationId | null; cover: string[] };

export type WildlifeBehavior = Activity & { at: SimulationTime; speciesId: string };

export type WildlifeEvidence =
  | { kind: "sighting"; speciesId: string; behavior: "foraging" | "resting" | "moving" }
  | { kind: "sign"; speciesId: string; sign: "tracks" };

export class WildlifeSystem {
  constructor(private readonly world: WorldState) {
    world.events.registerHandler(BEHAVIOR_EVENT, {
      condition: event => this.isActivePokemon(event.entityIds[0]) || "Wild Pokémon is unavailable.",
      execute: (event, reportResult) => reportResult(this.checkBehavior(event))
    });
    // Pending expiry events preserve the full disturbance window across saves.
    world.events.registerHandler(DISTURBANCE_EVENT, { execute: () => {} });
  }

  track(pokemonId: EntityId, speciesId: string, habitatIds: readonly LocationId[]): void {
    const pokemon = this.world.entities.get(pokemonId);
    if (pokemon?.type !== EntityType.POKEMON || pokemon.status !== EntityStatus.ACTIVE) {
      throw new Error("Tracking requires an active Pokémon.");
    }
    if (!this.world.ecology.getSpeciesProfile(speciesId)) throw new Error("Unknown wildlife species.");
    if (
      pokemon.locationId === null ||
      !habitatIds.includes(pokemon.locationId) ||
      new Set(habitatIds).size !== habitatIds.length ||
      habitatIds.some(id => !this.getOpenGuide(id)?.species.some(entry => entry.profile.id === speciesId))
    ) {
      throw new Error("Wildlife requires distinct, open habitats for its species, including its starting site.");
    }
    if (this.world.events.getPending().some(event => this.isBehaviorEvent(event, pokemonId))) {
      throw new Error("This Pokémon is already tracked.");
    }
    this.scheduleCheck(pokemonId, speciesId, habitatIds, this.world.getTime());
  }

  // Wildlife samples the disturbance at its next behavior check.
  scheduleDisturbance(habitatId: LocationId, startsAt: SimulationTime, durationSeconds: number): WorldEvent {
    if (!this.getOpenGuide(habitatId)) throw new Error("Disturbance requires an open, profiled habitat.");
    const expiresAt = startsAt + durationSeconds;
    if (
      !Number.isSafeInteger(durationSeconds) || durationSeconds <= 0 ||
      !canReachTime(this.world, startsAt) || !canReachTime(this.world, expiresAt)
    ) {
      throw new Error("Invalid disturbance time or duration.");
    }
    return this.world.events.schedule({
      kind: "scheduled", type: DISTURBANCE_EVENT, dueAt: expiresAt,
      entityIds: [habitatId], payload: startsAt
    });
  }

  getLastBehavior(pokemonId: EntityId): WildlifeBehavior | undefined {
    const record = this.world.events.getHistory().reverse().find(
      entry => entry.outcome === "completed" && this.isBehaviorEvent(entry.event, pokemonId)
    );
    return record?.result as WildlifeBehavior | undefined;
  }

  observeHabitat(habitatId: LocationId): WildlifeEvidence[] {
    const now = this.world.getTime();
    const occupants = new Set(this.world.entities.getByLocation(habitatId)
      .filter(entity => entity.type === EntityType.POKEMON && entity.status === EntityStatus.ACTIVE)
      .map(entity => entity.id));
    const seen = new Set<EntityId>();
    const tracks = new Set<string>();
    const evidence: WildlifeEvidence[] = [];

    for (const record of this.world.events.getHistory().reverse()) {
      if (record.event.type !== BEHAVIOR_EVENT || record.outcome !== "completed") continue;
      const behavior = record.result as WildlifeBehavior | undefined;
      const pokemonId = record.event.entityIds[0];
      if (!behavior || pokemonId === undefined || behavior.at > now) continue;

      if (
        behavior.kind === "moving" && behavior.fromLocationId === habitatId &&
        now - behavior.at < TIME.HOUR
      ) {
        tracks.add(behavior.speciesId);
      }

      if (seen.has(pokemonId)) continue;
      seen.add(pokemonId);
      if (!occupants.has(pokemonId) || behavior.locationId !== habitatId) continue;

      // Cover hides resting wildlife. A movement check shows an arrival only at that instant.
      const kind = behavior.kind;
      if (
        kind === "foraging" ||
        (kind === "moving" && behavior.at === now) ||
        (kind === "resting" && behavior.cover.length === 0)
      ) {
        evidence.push({ kind: "sighting", speciesId: behavior.speciesId, behavior: kind });
      }
    }
    for (const speciesId of tracks) evidence.push({ kind: "sign", speciesId, sign: "tracks" });
    return evidence;
  }

  private scheduleCheck(
    pokemonId: EntityId, speciesId: string, habitatIds: readonly LocationId[], dueAt: SimulationTime
  ): void {
    this.world.events.schedule({
      kind: "scheduled", type: BEHAVIOR_EVENT, dueAt, priority: 0,
      entityIds: [pokemonId, ...habitatIds], payload: speciesId
    });
  }

  private isBehaviorEvent(event: WorldEvent, pokemonId: EntityId): boolean {
    return event.type === BEHAVIOR_EVENT && event.entityIds[0] === pokemonId;
  }

  private isActivePokemon(id: EntityId | undefined): boolean {
    const pokemon = id === undefined ? undefined : this.world.entities.get(id);
    return pokemon?.type === EntityType.POKEMON && pokemon.status === EntityStatus.ACTIVE;
  }

  private getOpenGuide(id: LocationId): FieldGuide | undefined {
    if (this.world.entities.get(id)?.status !== EntityStatus.ACTIVE) return undefined;
    return this.world.ecology.getFieldGuide(id);
  }

  private checkBehavior(event: WorldEvent): WildlifeBehavior {
    const [pokemonId, ...habitatIds] = event.entityIds;
    const speciesId = event.payload;
    if (pokemonId === undefined || typeof speciesId !== "string") throw new Error("Invalid wildlife event.");
    const pokemon = this.world.entities.get(pokemonId);
    if (!pokemon) throw new Error("Unknown wildlife entity.");

    const at = this.world.getTime();
    const disturbed = new Set(this.world.events.getPending().flatMap(pending =>
      pending.type === DISTURBANCE_EVENT && typeof pending.payload === "number" &&
      pending.payload <= at && at < pending.dueAt ? pending.entityIds : []
    ));
    const sites: Site[] = [];
    for (const id of habitatIds) {
      const guide = this.getOpenGuide(id);
      const clues = guide?.species.find(entry => entry.profile.id === speciesId);
      if (guide && clues) {
        sites.push({
          id, cover: guide.habitat.cover, food: clues.matchingFood,
          withinActiveHours: clues.withinActiveHours, disturbed: disturbed.has(id)
        });
      }
    }

    const activity = chooseActivity(pokemon.locationId, sites);
    const next = at + TIME.HOUR;
    if (canReachTime(this.world, next)) this.scheduleCheck(pokemonId, speciesId, habitatIds, next);
    if (activity.kind === "moving") this.world.entities.move(pokemonId, activity.locationId, at);
    return { at, speciesId, ...activity };
  }
}

function chooseActivity(locationId: LocationId | null, sites: readonly Site[]): Activity {
  const current = sites.find(site => site.id === locationId);
  const quiet = sites.filter(site => !site.disturbed);
  if (!current || current.disturbed) {
    const refuge = quiet.find(site => site.cover.length > 0) ?? quiet[0];
    if (refuge) {
      return {
        kind: "moving", locationId: refuge.id, fromLocationId: locationId,
        reason: current ? "disturbance" : "site-unavailable"
      };
    }
    if (current) return { kind: "sheltering", locationId, cover: current.cover };
  } else if (current.withinActiveHours) {
    // Keep the current site when food options are equal, avoiding needless travel.
    let best = current;
    for (const site of quiet) {
      if (site.food.length > best.food.length) best = site;
    }
    if (best !== current) {
      return { kind: "moving", locationId: best.id, fromLocationId: current.id, reason: "food" };
    }
    if (current.food.length > 0) return { kind: "foraging", locationId: current.id, food: current.food };
  }
  return { kind: "resting", locationId, cover: current?.cover ?? [] };
}
