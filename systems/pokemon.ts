import { getSeason, TIME } from "../engine/clock.js";
import type { EventRecord, WorldEvent } from "../engine/events.js";
import { EntityStatus, EntityType } from "../engine/types.js";
import type { EntityId, LocationId, SimulationTime } from "../engine/types.js";
import { canReachTime } from "../engine/validation.js";
import type { WorldState } from "../saves/worldstate.js";
import type { FieldGuide, Season } from "./ecology.js";

const BEHAVIOR_EVENT = "wildlife.behavior";
const POPULATION_EVENT = "wildlife.population-review";
const MONTHLY_REVIEW_EVENT = "wildlife.monthly-population-review";
const DISTURBANCE_EVENT = "wildlife.disturbance";

type Site = {
  id: LocationId;
  cover: string[];
  food: string[];
  withinActiveHours: boolean;
  disturbed: boolean;
  roomToSettle: boolean;
};

type Activity =
  | {
      kind: "moving";
      locationId: LocationId;
      fromLocationId: LocationId | null;
      reason: "food" | "disturbance" | "site-unavailable" | "population-pressure";
    }
  | { kind: "foraging"; locationId: LocationId; food: string[] }
  | { kind: "resting" | "sheltering"; locationId: LocationId | null; cover: string[] };

export type WildlifeBehavior = Activity & { at: SimulationTime; speciesId: string };

type PopulationMovement = { pokemonId: EntityId; behavior: WildlifeBehavior };

export type MonthlyPopulationReview = {
  speciesId: string;
  at: SimulationTime;
  date: string;
  season: Season;
  sites: { habitatId: LocationId; capacity: number; before: number; after: number }[];
  movements: PopulationMovement[];
};

export type WildlifeEvidence =
  | { kind: "sighting"; speciesId: string; behavior: "foraging" | "resting" | "moving" }
  | { kind: "sign"; speciesId: string; sign: "tracks"; detectedBy?: "companion" };

export class WildlifeSystem {
  constructor(private readonly world: WorldState) {
    world.events.registerHandler(BEHAVIOR_EVENT, {
      condition: event => this.isActivePokemon(event.entityIds[0]) || "Wild Pokémon is unavailable.",
      execute: (event, reportResult) => reportResult(this.checkBehavior(event))
    });
    world.events.registerHandler(POPULATION_EVENT, {
      execute: (event, reportResult) => {
        if (typeof event.payload !== "string") throw new Error("Invalid wildlife population review.");
        const movement = this.reviewPopulation(event.payload, 1).movements[0];
        if (movement) reportResult(movement);
      }
    });
    world.events.registerHandler(MONTHLY_REVIEW_EVENT, {
      execute: (event, reportResult) => {
        if (typeof event.payload !== "string") throw new Error("Invalid monthly population review.");
        const date = world.getCurrentDate();
        const at = world.getTime();
        const { sites, movements } = this.reviewPopulation(event.payload, Infinity);
        reportResult({
          speciesId: event.payload, at, date: date.toISOString(),
          season: getSeason(date.getUTCMonth() + 1), sites, movements
        } satisfies MonthlyPopulationReview);
        this.enqueueMonthlyReview(event.payload);
      }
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

  schedulePopulationReview(speciesId: string, firstReviewAt: SimulationTime): WorldEvent {
    this.requireUnscheduledReview(speciesId);
    if (!canReachTime(this.world, firstReviewAt)) throw new Error("Invalid population review time.");
    return this.world.events.schedule({
      kind: "recurring", type: POPULATION_EVENT, dueAt: firstReviewAt, repeatEvery: TIME.DAY,
      priority: 1, payload: speciesId
    });
  }

  // Use UTC calendar boundaries, including leap days and year changes.
  scheduleMonthlyPopulationReview(speciesId: string): WorldEvent {
    this.requireUnscheduledReview(speciesId);
    const event = this.enqueueMonthlyReview(speciesId);
    if (!event) throw new Error("The next month is outside the world calendar.");
    return event;
  }

  getMonthlyPopulationReviews(speciesId?: string): MonthlyPopulationReview[] {
    return this.world.events.getHistory().flatMap(record =>
      record.event.type === MONTHLY_REVIEW_EVENT && record.outcome === "completed" && record.result !== undefined &&
      (speciesId === undefined || record.event.payload === speciesId)
        ? [record.result as MonthlyPopulationReview]
        : []
    );
  }

  private requireUnscheduledReview(speciesId: string): void {
    if (!this.world.ecology.getSpeciesProfile(speciesId)) throw new Error("Unknown wildlife species.");
    if (this.world.events.getPending().some(event => isPopulationReview(event, speciesId))) {
      throw new Error("This species already has a population review.");
    }
  }

  private enqueueMonthlyReview(speciesId: string): WorldEvent | undefined {
    const now = this.world.getCurrentDate();
    const boundary = new Date(now);
    boundary.setUTCHours(0, 0, 0, 0);
    boundary.setUTCMonth(now.getUTCMonth() + 1, 1);
    const dueAt = this.world.getTime() + Math.ceil((boundary.getTime() - now.getTime()) / 1000);
    if (!canReachTime(this.world, dueAt)) return undefined;
    return this.world.events.schedule({
      kind: "scheduled", type: MONTHLY_REVIEW_EVENT, dueAt, priority: 1, payload: speciesId
    });
  }

  getLocalAbundance(habitatId: LocationId, speciesId: string): number {
    return this.countByHabitat(this.world.events.getPending(), speciesId).get(habitatId) ?? 0;
  }

  getLastBehavior(pokemonId: EntityId): WildlifeBehavior | undefined {
    for (const record of this.world.events.getHistory().reverse()) {
      const entry = readBehaviors(record).find(behavior => behavior.pokemonId === pokemonId);
      if (entry) return entry.behavior;
    }
    return undefined;
  }

  isDisturbed(habitatId: LocationId): boolean {
    return disturbedHabitats(this.world.events.getPending(), this.world.getTime()).has(habitatId);
  }

  observeHabitat(habitatId: LocationId, trackWindow: number = TIME.HOUR): WildlifeEvidence[] {
    const now = this.world.getTime();
    const occupants = new Set(this.world.entities.getByLocation(habitatId)
      .filter(entity => entity.type === EntityType.POKEMON && entity.status === EntityStatus.ACTIVE)
      .map(entity => entity.id));
    const seen = new Set<EntityId>();
    const tracks = new Map<string, number>();
    const evidence: WildlifeEvidence[] = [];

    for (const entry of this.world.events.getHistory().reverse().flatMap(readBehaviors)) {
      if (entry.behavior.at > now) continue;
      const { pokemonId, behavior } = entry;

      if (
        behavior.kind === "moving" && behavior.fromLocationId === habitatId &&
        now - behavior.at < trackWindow && !tracks.has(behavior.speciesId)
      ) {
        tracks.set(behavior.speciesId, now - behavior.at);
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
    for (const [speciesId, age] of tracks) {
      evidence.push({ kind: "sign", speciesId, sign: "tracks", ...(age >= TIME.HOUR && { detectedBy: "companion" }) });
    }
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

  private countByHabitat(pending: readonly WorldEvent[], speciesId: string): Map<LocationId, number> {
    const counts = new Map<LocationId, number>();
    for (const event of pending) {
      const pokemonId = event.entityIds[0];
      if (event.type !== BEHAVIOR_EVENT || event.payload !== speciesId || pokemonId === undefined) continue;
      const pokemon = this.world.entities.get(pokemonId);
      if (pokemon?.type !== EntityType.POKEMON || pokemon.status !== EntityStatus.ACTIVE || pokemon.locationId === null) {
        continue;
      }
      counts.set(pokemon.locationId, (counts.get(pokemon.locationId) ?? 0) + 1);
    }
    return counts;
  }

  private reviewPopulation(speciesId: string, movementLimit: number) {
    const pending = this.world.events.getPending();
    const counts = this.countByHabitat(pending, speciesId);
    const at = this.world.getTime();
    const disturbed = disturbedHabitats(pending, at);
    const sites = new Map<LocationId, MonthlyPopulationReview["sites"][number]>();
    const tracked = pending.filter(event => event.type === BEHAVIOR_EVENT && event.payload === speciesId);
    for (const { entityIds: [pokemonId, ...habitatIds] } of tracked) {
      if (!this.isActivePokemon(pokemonId)) continue;
      for (const habitatId of habitatIds) {
        if (sites.has(habitatId)) continue;
        const before = counts.get(habitatId) ?? 0;
        sites.set(habitatId, { habitatId, capacity: habitatCapacity(this.getOpenGuide(habitatId), speciesId), before, after: before });
      }
    }

    const movements: PopulationMovement[] = [];
    for (const { entityIds: [pokemonId, ...habitatIds] } of tracked) {
      if (movements.length === movementLimit) break;
      const pokemon = pokemonId === undefined ? undefined : this.world.entities.get(pokemonId);
      if (pokemon?.status !== EntityStatus.ACTIVE || pokemon.locationId === null) continue;
      const origin = sites.get(pokemon.locationId);
      if (!origin || origin.after <= origin.capacity) continue;
      const destination = habitatIds.map(id => sites.get(id)).find(site =>
        site && site !== origin && !disturbed.has(site.habitatId) && site.after < site.capacity);
      if (!destination) continue;

      this.world.entities.move(pokemon.id, destination.habitatId, at);
      origin.after--;
      destination.after++;
      movements.push({
        pokemonId: pokemon.id,
        behavior: {
          at, speciesId, kind: "moving", locationId: destination.habitatId,
          fromLocationId: origin.habitatId, reason: "population-pressure"
        }
      });
    }
    return { sites: [...sites.values()], movements };
  }

  private checkBehavior(event: WorldEvent): WildlifeBehavior {
    const [pokemonId, ...habitatIds] = event.entityIds;
    const speciesId = event.payload;
    if (pokemonId === undefined || typeof speciesId !== "string") throw new Error("Invalid wildlife event.");
    const pokemon = this.world.entities.get(pokemonId);
    if (!pokemon) throw new Error("Unknown wildlife entity.");

    const at = this.world.getTime();
    const pending = this.world.events.getPending();
    const disturbed = disturbedHabitats(pending, at);
    const managed = pending.some(item => isPopulationReview(item, speciesId));
    const counts = managed ? this.countByHabitat(pending, speciesId) : undefined;
    const sites: Site[] = [];
    for (const id of habitatIds) {
      const guide = this.getOpenGuide(id);
      const clues = guide?.species.find(entry => entry.profile.id === speciesId);
      if (guide && clues) {
        sites.push({
          id, cover: guide.habitat.cover, food: clues.matchingFood,
          withinActiveHours: clues.withinActiveHours, disturbed: disturbed.has(id),
          roomToSettle: counts === undefined || (counts.get(id) ?? 0) < habitatCapacity(guide, speciesId)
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
      if (site.roomToSettle && site.food.length > best.food.length) best = site;
    }
    if (best !== current) {
      return { kind: "moving", locationId: best.id, fromLocationId: current.id, reason: "food" };
    }
    if (current.food.length > 0) return { kind: "foraging", locationId: current.id, food: current.food };
  }
  return { kind: "resting", locationId, cover: current?.cover ?? [] };
}

function disturbedHabitats(pending: readonly WorldEvent[], at: SimulationTime): Set<LocationId> {
  return new Set(pending.flatMap(event =>
    event.type === DISTURBANCE_EVENT && typeof event.payload === "number" &&
    event.payload <= at && at < event.dueAt ? event.entityIds : []
  ));
}

function habitatCapacity(guide: FieldGuide | undefined, speciesId: string): number {
  const profile = guide?.species.find(entry => entry.profile.id === speciesId)?.profile;
  if (!guide || !profile) return 0;
  // All food available across the tide cycle counts toward long-term capacity.
  const foods = new Set([...guide.habitat.food, ...Object.values(guide.habitat.tide?.foodByPhase ?? {}).flat()]);
  const matching = profile.diet.filter(food => foods.has(food)).length;
  return matching === 0 ? 0 : matching + guide.habitat.cover.length;
}

function isPopulationReview(event: WorldEvent, speciesId: string): boolean {
  return (event.type === POPULATION_EVENT || event.type === MONTHLY_REVIEW_EVENT) && event.payload === speciesId;
}

function readBehaviors(record: EventRecord): PopulationMovement[] {
  if (record.outcome !== "completed" || record.result === undefined) return [];
  if (record.event.type === MONTHLY_REVIEW_EVENT) return (record.result as MonthlyPopulationReview).movements;
  if (record.event.type === POPULATION_EVENT) return [record.result as PopulationMovement];
  const pokemonId = record.event.entityIds[0];
  if (record.event.type === BEHAVIOR_EVENT && pokemonId !== undefined) {
    return [{ pokemonId, behavior: record.result as WildlifeBehavior }];
  }
  return [];
}
