import habitatData from "../data/habitats.json" with { type: "json" };
import speciesData from "../data/species.json" with { type: "json" };
import { TIME } from "../engine/clock.js";
import { EntityType } from "../engine/types.js";
import type { LocationId } from "../engine/types.js";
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
}

export type TidePhase = "high" | "falling" | "low" | "rising";

export interface HabitatProfile {
  id: string;
  name: string;
  food: string[];
  cover: string[];
  tide?: {
    highTideHour: number;
    foodByPhase: Partial<Record<TidePhase, string[]>>;
  };
}

export interface FieldGuide {
  habitat: HabitatProfile;
  at: string;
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

function getTidePhase(highTideHour: number, secondsOfDay: number): TidePhase {
  // The prototype tide repeats twice a day with four equal phases.
  const cycle = 12 * TIME.HOUR;
  const elapsed = (secondsOfDay - highTideHour * TIME.HOUR + TIME.DAY) % cycle;
  if (elapsed < 3 * TIME.HOUR) return "high";
  if (elapsed < 6 * TIME.HOUR) return "falling";
  if (elapsed < 9 * TIME.HOUR) return "low";
  return "rising";
}

export class EcologySystem {
  constructor(private readonly world: WorldState) {}

  getSpeciesProfile(id: string): SpeciesProfile | undefined {
    return structuredClone(speciesById.get(id));
  }

  getHabitatProfile(id: string): HabitatProfile | undefined {
    return structuredClone(habitatsById.get(id));
  }

  // These are planning clues for the habitat, independent of wildlife presence.
  getFieldGuide(habitatId: LocationId, at = this.world.getCurrentDate()): FieldGuide | undefined {
    const site = this.world.entities.get(habitatId);
    if (site?.type !== EntityType.HABITAT || site.habitatProfileId === undefined) return undefined;

    const habitat = this.getHabitatProfile(site.habitatProfileId);
    if (!habitat) throw new Error(`Unknown habitat profile: ${site.habitatProfileId}.`);
    if (!Number.isFinite(at.getTime())) throw new Error("Invalid field guide date.");

    const hour = at.getUTCHours();
    const secondsOfDay = hour * TIME.HOUR + at.getUTCMinutes() * TIME.MINUTE + at.getUTCSeconds();
    const tide = habitat.tide ? getTidePhase(habitat.tide.highTideHour, secondsOfDay) : null;
    const tidalFood = tide && habitat.tide ? habitat.tide.foodByPhase[tide] ?? [] : [];
    const availableFood = [...new Set([...habitat.food, ...tidalFood])];

    return {
      habitat,
      at: at.toISOString(),
      tide,
      availableFood,
      species: species.filter(profile => profile.habitats.includes(habitat.id)).map(profile => ({
        profile: structuredClone(profile),
        withinActiveHours: profile.activeHours.some(window => isActiveAt(window, hour)),
        matchingFood: profile.diet.filter(food => availableFood.includes(food))
      }))
    };
  }
}
