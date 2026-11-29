import habitatData from "../data/habitats.json" with { type: "json" };
import speciesData from "../data/species.json" with { type: "json" };
import { TIME } from "../engine/clock.js";
import type { WorldEvent } from "../engine/events.js";
import { canReachTime } from "../engine/validation.js";
import { EntityStatus, EntityType } from "../engine/types.js";
import type { HabitatConditions, LocationId, SimulationTime } from "../engine/types.js";
import type { WorldState } from "../saves/worldstate.js";

// Start is inclusive and end is exclusive, in world clock hours.
interface ActiveHours {
  start: number;
  end: number;
}

export interface SpeciesProfile {
  id: string;
  name: string;
  diet: string[];
  habitats: string[];
  activeHours: ActiveHours[];
  activeHoursBySeason?: Partial<Record<Season, ActiveHours[]>>;
}

export type Season = "winter" | "spring" | "summer" | "autumn";

interface SeasonalHabitatConditions {
  additionalFood?: string[];
  unavailableFood?: string[];
  cover?: string[];
}

export type TidePhase = "high" | "falling" | "low" | "rising";

export interface HabitatProfile {
  id: string;
  name: string;
  food: string[];
  cover: string[];
  conditionsBySeason?: Partial<Record<Season, SeasonalHabitatConditions>>;
  tide?: {
    highTideHour: number;
    foodByPhase: Partial<Record<TidePhase, string[]>>;
  };
}

export interface FieldGuide {
  habitat: HabitatProfile;
  at: string;
  season: Season;
  tide: TidePhase | null;
  availableFood: string[];
  species: {
    profile: SpeciesProfile;
    withinActiveHours: boolean;
    matchingFood: string[];
  }[];
}

const habitats: readonly HabitatProfile[] = habitatData;
const species: readonly SpeciesProfile[] = speciesData;
const habitatsById = new Map(habitats.map(profile => [profile.id, profile]));
const speciesById = new Map(species.map(profile => [profile.id, profile]));

export function hasHabitatProfile(id: string): boolean {
  return habitatsById.has(id);
}

function isActiveAt({ start, end }: ActiveHours, hour: number): boolean {
  if (start < end) return hour >= start && hour < end;
  return hour >= start || hour < end;
}

// The prototype uses Northern Hemisphere meteorological seasons on the UTC world calendar.
function getSeason(at: Date): Season {
  const month = at.getUTCMonth();
  if (month < 2 || month === 11) return "winter";
  if (month < 5) return "spring";
  if (month < 8) return "summer";
  return "autumn";
}

function getTidePhase(highTideHour: number, secondsOfDay: number): TidePhase {
  // The prototype tide repeats twice a day with four equal phases.
  const cycle = 12 * TIME.HOUR;
  const elapsed = (secondsOfDay - highTideHour * TIME.HOUR + TIME.DAY) % cycle;
  if (elapsed < 3 * TIME.HOUR) return "high";
  if (elapsed < 6 * TIME.HOUR) return "falling";
  if (elapsed < 9 * TIME.HOUR) return "low";
  return "rising";
}

const HABITAT_CHANGE_EVENT = "ecology.habitat-change";

export function isHabitatConditions(value: unknown): value is HabitatConditions {
  if (!value || typeof value !== "object" || !("unavailableFood" in value) || !("cover" in value)) return false;
  function labels(list: unknown): boolean {
    return Array.isArray(list) &&
      list.every(label => typeof label === "string" && label.trim().length > 0) &&
      new Set(list).size === list.length;
  }
  return labels(value.unavailableFood) && (value.cover === null || labels(value.cover));
}

export class EcologySystem {
  constructor(private readonly world: WorldState) {
    world.events.registerHandler(HABITAT_CHANGE_EVENT, {
      condition: event => {
        const id = event.entityIds[0];
        const site = id === undefined ? undefined : world.entities.get(id);
        return (
          (site?.type === EntityType.HABITAT && site.status !== EntityStatus.DESTROYED &&
            site.status !== EntityStatus.DECEASED && !!site.habitatProfileId) ||
          "Habitat is unavailable."
        );
      },
      execute: event => {
        const habitatId = event.entityIds[0];
        if (habitatId === undefined || !isHabitatConditions(event.payload)) throw new Error("Invalid habitat change.");
        world.entities.update(habitatId, { habitatConditions: event.payload }, world.getTime());
      }
    });
  }

  // Conditions replace the site's previous change. An empty list and null cover restore the profile defaults.
  scheduleHabitatChange(habitatId: LocationId, dueAt: SimulationTime, conditions: HabitatConditions): WorldEvent {
    const site = this.world.entities.get(habitatId);
    if (site?.type !== EntityType.HABITAT || !site.habitatProfileId ||
      site.status === EntityStatus.DESTROYED || site.status === EntityStatus.DECEASED) {
      throw new Error("Habitat changes require a profiled habitat.");
    }
    if (!canReachTime(this.world, dueAt) || !isHabitatConditions(conditions)) {
      throw new Error("Invalid habitat change time or conditions.");
    }
    return this.world.events.schedule({
      kind: "scheduled", type: HABITAT_CHANGE_EVENT, dueAt, priority: 2, entityIds: [habitatId],
      payload: { unavailableFood: conditions.unavailableFood, cover: conditions.cover }
    });
  }

  getSpeciesProfile(id: string): SpeciesProfile | undefined {
    return structuredClone(speciesById.get(id));
  }

  getHabitatProfile(id: string): HabitatProfile | undefined {
    return structuredClone(habitatsById.get(id));
  }

  // Planning clues combine the requested season, tide and hour with the site's current conditions.
  getFieldGuide(habitatId: LocationId, at = this.world.getCurrentDate()): FieldGuide | undefined {
    const site = this.world.entities.get(habitatId);
    if (site?.type !== EntityType.HABITAT || site.habitatProfileId === undefined) return undefined;

    const habitat = this.getHabitatProfile(site.habitatProfileId);
    if (!habitat) throw new Error(`Unknown habitat profile: ${site.habitatProfileId}.`);
    if (!Number.isFinite(at.getTime())) throw new Error("Invalid field guide date.");

    const season = getSeason(at);
    const seasonal = habitat.conditionsBySeason?.[season];
    const conditions = site.habitatConditions;
    const unavailable = new Set([...(seasonal?.unavailableFood ?? []), ...(conditions?.unavailableFood ?? [])]);
    habitat.food = [...new Set([...habitat.food, ...(seasonal?.additionalFood ?? [])])]
      .filter(food => !unavailable.has(food));
    habitat.cover = conditions?.cover ?? seasonal?.cover ?? habitat.cover;

    const phases = habitat.tide?.foodByPhase;
    if (phases && unavailable.size > 0) {
      for (const phase of Object.keys(phases) as TidePhase[]) {
        phases[phase] = phases[phase]?.filter(food => !unavailable.has(food)) ?? [];
      }
    }

    const hour = at.getUTCHours();
    const secondsOfDay = hour * TIME.HOUR + at.getUTCMinutes() * TIME.MINUTE + at.getUTCSeconds();
    const tide = habitat.tide ? getTidePhase(habitat.tide.highTideHour, secondsOfDay) : null;
    const tidalFood = tide && habitat.tide ? habitat.tide.foodByPhase[tide] ?? [] : [];
    const availableFood = [...new Set([...habitat.food, ...tidalFood])];

    return {
      habitat,
      at: at.toISOString(),
      season,
      tide,
      availableFood,
      species: species.filter(profile => profile.habitats.includes(habitat.id)).map(profile => ({
        profile: structuredClone(profile),
        withinActiveHours: (profile.activeHoursBySeason?.[season] ?? profile.activeHours)
          .some(window => isActiveAt(window, hour)),
        matchingFood: profile.diet.filter(food => availableFood.includes(food))
      }))
    };
  }
}
