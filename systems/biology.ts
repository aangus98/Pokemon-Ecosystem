/** Phase II.7.1 — biological profiles.
 *
 * A species is an organism with coherent constraints: a body plan and the
 * features it has, how it breathes and keeps warm, how big it grows, how it
 * moves, what it senses, what it can tolerate, how it reproduces, which traits
 * it passes on and the abilities its body makes possible.
 *
 * Profiles are checked for coherence before use, against each other and
 * against the rest of the world's data: flight needs wings, an ability needs
 * the anatomy it uses, gill-breathers need water, energy needs fit body size
 * and how the animal keeps warm, night-active species can see in the dark, and
 * every habitat a species lives in lies within what it tolerates in every
 * season.
 *
 * The bundled profiles (`data/biology.json`) are original game design. They
 * never hold canonical attributes: a species' elemental types resolve only
 * from verified official claims in a foundation register (II.4.1), and are
 * otherwise reported as unresolved. */
import biologyData from "../data/biology.json" with { type: "json" };
import speciesData from "../data/species.json" with { type: "json" };
import cognitionData from "../data/cognition.json" with { type: "json" };
import { validateFoundationRegister } from "../engine/foundation-sources.js";
import type { FoundationRegister } from "../engine/foundation-sources.js";
import type { EntityId } from "../engine/types.js";
import type { WorldState } from "../saves/worldstate.js";

export const SEASONS = ["winter", "spring", "summer", "autumn"] as const;
export const SALINITIES = ["fresh", "brackish", "marine"] as const;
export const MOVEMENT = ["walk", "swim", "fly", "glide", "burrow", "climb"] as const;
export const SENSES = ["vision", "hearing", "smell", "vibration", "nightVision"] as const;
export const HERITABLE = ["size", "boldness", "curiosity", "sociability", "aggression"] as const;
export type Season = typeof SEASONS[number];
export type Salinity = typeof SALINITIES[number];
export type Movement = typeof MOVEMENT[number];
export type Sense = typeof SENSES[number];
export type Heritable = typeof HERITABLE[number];
type Range = readonly [number, number];

export interface BiologicalProfile {
  readonly speciesId: string;
  readonly anatomy: {
    readonly bodyPlan: string;
    readonly features: readonly string[];
    readonly respiration: readonly ("lungs" | "gills")[];
    readonly thermoregulation: "endotherm" | "ectotherm";
    readonly massKg: Range;
    readonly lengthM: Range;
  };
  /** Ability in each way of moving, 1–100. A way it cannot move is absent. */
  readonly locomotion: Partial<Readonly<Record<Movement, number>>>;
  readonly metabolism: { readonly restingEnergyPerDay: number; readonly maxDaysWithoutFood: number; readonly maxHoursWithoutDrinking: number };
  readonly senses: Readonly<Record<Sense, number>>;
  readonly tolerance: {
    readonly temperatureC: Range;
    readonly salinity: readonly Salinity[];
    /** How much it needs water on its body: none, kept moist, or immersed. */
    readonly waterDependence: "none" | "moist" | "immersion";
    readonly maxHoursDry: number | null;
  };
  readonly reproduction: {
    readonly maturityDays: number;
    readonly lifespanYears: number;
    readonly breedingSeasons: readonly Season[];
    readonly offspring: Range;
    readonly incubationDays: number;
    readonly parentalCare: "none" | "brief" | "extended";
  };
  /** How strongly each trait passes from parents to young, 0–1. */
  readonly genetics: Partial<Readonly<Record<Heritable, number>>>;
  readonly abilities: readonly { readonly id: string; readonly kind: "locomotor" | "foraging" | "physical" | "physiological" | "elemental" | "sensory"; readonly requires: readonly string[]; readonly description: string }[];
}
export interface HabitatEnvironment {
  readonly habitatId: string;
  readonly salinity: Salinity;
  readonly water: string;
  readonly temperatureC: Readonly<Record<Season, Range>>;
}
export interface Stressor { readonly kind: "cold" | "heat" | "salinity" | "drying"; readonly severity: number; readonly note: string }
export interface Genes { readonly size: number; readonly boldness: number; readonly curiosity: number; readonly sociability: number; readonly aggression: number }
export interface BiologySnapshot { readonly species: readonly BiologicalProfile[] }

interface EcologyLink { readonly diet?: readonly string[]; readonly habitats: readonly string[]; readonly activeHours: readonly { start: number; end: number }[] }
const DATA = biologyData as unknown as { species: BiologicalProfile[]; habitatEnvironments: HabitatEnvironment[] };
const ECOLOGY = new Map((speciesData as unknown as (EcologyLink & { id: string })[]).map(s => [s.id, s]));
const COGNITION = new Map((cognitionData as unknown as { species: { speciesId: string; temperament: Record<string, number> }[] }).species.map(s => [s.speciesId, s]));
const HABITATS = new Map(DATA.habitatEnvironments.map(h => [h.habitatId, h]));
const object = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
const score = (x: unknown) => Number.isInteger(x) && (x as number) >= 0 && (x as number) <= 100;
const range = (x: unknown, lo = 0): x is Range => Array.isArray(x) && x.length === 2 && x.every(v => typeof v === "number" && Number.isFinite(v)) && x[0] >= lo && x[0] <= x[1];
const NIGHT = [20, 21, 22, 23, 0, 1, 2, 3, 4, 5];

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

/** Every way a profile is malformed or biologically incoherent. Empty means usable. */
export function checkProfile(p: unknown, ecology: EcologyLink | undefined = object(p) ? ECOLOGY.get(p.speciesId as string) : undefined,
  habitats: ReadonlyMap<string, HabitatEnvironment> = HABITATS): string[] {
  const out: string[] = [];
  if (!object(p) || typeof p.speciesId !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(p.speciesId)) return ["Malformed species identity."];
  const b = p as unknown as BiologicalProfile, a = b.anatomy, t = b.tolerance, r = b.reproduction, m = b.metabolism;
  if (!object(a) || typeof a.bodyPlan !== "string" || !Array.isArray(a.features) || !Array.isArray(a.respiration) || !a.respiration.length ||
    a.respiration.some(x => x !== "lungs" && x !== "gills") || !["endotherm", "ectotherm"].includes(a.thermoregulation) || !range(a.massKg, 0.01) || !range(a.lengthM, 0.01))
    return ["Malformed anatomy."];
  if (!object(b.locomotion) || !Object.keys(b.locomotion).length || Object.entries(b.locomotion).some(([k, v]) => !(MOVEMENT as readonly string[]).includes(k) || !score(v) || v === 0))
    return ["Malformed locomotion."];
  if (!object(m) || !(m.restingEnergyPerDay > 0) || !(m.maxDaysWithoutFood > 0) || !(m.maxHoursWithoutDrinking > 0)) return ["Malformed metabolism."];
  if (!object(b.senses) || !SENSES.every(s => score(b.senses[s]))) return ["Malformed senses."];
  if (!object(t) || !range(t.temperatureC, -100) || !Array.isArray(t.salinity) || !t.salinity.length || t.salinity.some(s => !(SALINITIES as readonly string[]).includes(s)) ||
    !["none", "moist", "immersion"].includes(t.waterDependence) || (t.maxHoursDry !== null && !(t.maxHoursDry > 0))) return ["Malformed tolerance."];
  if (!object(r) || !(r.maturityDays > 0) || !(r.lifespanYears > 0) || !Array.isArray(r.breedingSeasons) || !r.breedingSeasons.length ||
    r.breedingSeasons.some(s => !(SEASONS as readonly string[]).includes(s)) || !range(r.offspring, 1) || !(r.incubationDays > 0) || !["none", "brief", "extended"].includes(r.parentalCare))
    return ["Malformed reproduction."];
  if (!object(b.genetics) || Object.entries(b.genetics).some(([k, v]) => !(HERITABLE as readonly string[]).includes(k) || typeof v !== "number" || v < 0 || v > 1)) return ["Malformed genetics."];
  if (!Array.isArray(b.abilities) || b.abilities.some(x => !object(x) || typeof x.id !== "string" || !Array.isArray(x.requires) || typeof x.description !== "string")) return ["Malformed abilities."];

  // Coherence.
  const has = (f: string) => a.features.includes(f);
  if ((b.locomotion.fly || b.locomotion.glide) && !has("wings")) out.push("Flight needs wings.");
  for (const x of b.abilities) for (const need of x.requires) if (!has(need)) out.push(`Ability ${x.id} needs ${need}, which the anatomy lacks.`);
  if (a.respiration.includes("gills") && !has("gills") && !has("external-gills")) out.push("Gill breathing needs gills in the anatomy.");
  if (!a.respiration.includes("lungs")) {
    if (t.waterDependence === "none") out.push("A gill-breather without lungs cannot live free of water.");
    if (t.maxHoursDry === null || t.maxHoursDry > 24) out.push("A gill-breather without lungs cannot stay dry for more than a day.");
  }
  if (t.waterDependence === "none" ? t.maxHoursDry !== null : t.maxHoursDry === null) out.push("Time out of water must be limited exactly when the species depends on water.");
  if (t.waterDependence === "immersion" && (t.maxHoursDry ?? 0) > 2) out.push("A species that must stay immersed cannot last hours dry.");
  if (t.waterDependence !== "none" && !b.locomotion.swim) out.push("A water-dependent species must be able to swim.");
  // Resting energy scales with body mass to the three-quarter power; ectotherms need far less than endotherms.
  const mid = (a.massKg[0] + a.massKg[1]) / 2, basal = 70 * mid ** 0.75, ratio = m.restingEnergyPerDay / basal;
  const band = a.thermoregulation === "endotherm" ? [0.7, 3] : [0.05, 0.6];
  if (ratio < band[0]! || ratio > band[1]!) out.push(`Resting energy ${m.restingEnergyPerDay}/day does not fit a ${mid} kg ${a.thermoregulation} (expected ${Math.round(basal * band[0]!)}–${Math.round(basal * band[1]!)}).`);
  if (r.maturityDays >= r.lifespanYears * 365) out.push("It must mature before the end of its lifespan.");
  if (ecology) {
    // Night-active species need to see in the dark.
    const hours = new Set<number>();
    for (const h of ecology.activeHours) for (let x = h.start; x !== h.end; x = (x + 1) % 24) hours.add(x);
    if (NIGHT.filter(x => hours.has(x)).length >= NIGHT.length / 2 && b.senses.nightVision < 50) out.push("A night-active species needs night vision of at least 50.");
    for (const habitatId of ecology.habitats) {
      const env = habitats.get(habitatId);
      if (!env) { out.push(`No environment is described for its habitat ${habitatId}.`); continue; }
      if (!t.salinity.includes(env.salinity)) out.push(`It cannot tolerate the ${env.salinity} water of ${habitatId}.`);
      for (const s of SEASONS) {
        const [lo, hi] = env.temperatureC[s];
        if (lo < t.temperatureC[0] || hi > t.temperatureC[1]) out.push(`${habitatId} in ${s} (${lo}–${hi} °C) is outside its tolerance.`);
      }
      if (env.water === "tidal" && t.waterDependence === "immersion") out.push(`A species that must stay immersed cannot live where tides expose the ground (${habitatId}).`);
    }
  }
  const cognition = COGNITION.get(b.speciesId);
  if (cognition) for (const g of Object.keys(b.genetics)) if (g !== "size" && !(g in cognition.temperament)) out.push(`Heritable trait ${g} has no temperament baseline.`);
  return out;
}

type BiologyWorld = Pick<WorldState, "random">;

export class BiologySystem {
  private profiles = new Map<string, BiologicalProfile>();

  constructor(private readonly world: BiologyWorld) {
    for (const p of DATA.species) {
      const problems = checkProfile(p);
      if (problems.length) throw new Error(`Bundled biology for ${p.speciesId} is incoherent: ${problems.join(" ")}`);
      this.profiles.set(p.speciesId, structuredClone(p));
    }
  }

  getProfile(speciesId: string): BiologicalProfile | undefined {
    return structuredClone(this.profiles.get(speciesId));
  }

  habitatEnvironment(habitatId: string): HabitatEnvironment | undefined {
    return structuredClone(HABITATS.get(habitatId));
  }

  /** Add a scenario species. It must be coherent; bundled species cannot be redefined. */
  defineSpecies(profile: BiologicalProfile, ecology?: EcologyLink): BiologicalProfile {
    if (this.profiles.has(profile?.speciesId)) throw new Error("That species already has a biological profile.");
    const problems = checkProfile(profile, ecology ?? ECOLOGY.get(profile?.speciesId));
    if (problems.length) throw new Error(`Incoherent biology: ${problems.join(" ")}`);
    this.profiles.set(profile.speciesId, structuredClone(profile));
    return structuredClone(profile);
  }

  /** Elemental types come only from verified official claims; otherwise they are unresolved. */
  elementsOf(speciesId: string, register?: FoundationRegister): { status: "official" | "unresolved"; types: string[]; sourceIds: string[] } {
    if (!register) return { status: "unresolved", types: [], sourceIds: [] };
    const claims = validateFoundationRegister(register).claims.filter(c => c.subject === `species:${speciesId}` && c.predicate === "biology.elemental-types");
    const official = claims.filter(c => c.category === "official");
    if (!official.length || claims.length !== official.length || new Set(official.map(c => c.value)).size > 1) return { status: "unresolved", types: [], sourceIds: [] };
    return { status: "official", types: official[0]!.value.split(",").map(s => s.trim()).filter(Boolean), sourceIds: [...new Set(official.flatMap(c => c.sourceIds))] };
  }

  /** An ability as any known species' body defines it. */
  findAbility(abilityId: string): BiologicalProfile["abilities"][number] | undefined {
    for (const p of this.profiles.values()) { const a = p.abilities.find(x => x.id === abilityId); if (a) return structuredClone(a); }
    return undefined;
  }

  /** How well it can move in a way: 0 if its body cannot. */
  movement(speciesId: string, mode: Movement): number {
    return this.require(speciesId).locomotion[mode] ?? 0;
  }

  canUse(speciesId: string, abilityId: string): boolean {
    return this.require(speciesId).abilities.some(a => a.id === abilityId);
  }

  /** What in these conditions strains it, worst first. Severity 1–100; nothing means comfortable. */
  stressors(speciesId: string, env: { temperatureC: number; salinity?: Salinity; hoursDry?: number }): Stressor[] {
    const p = this.require(speciesId), t = p.tolerance, out: Stressor[] = [];
    const span = Math.max(1, t.temperatureC[1] - t.temperatureC[0]);
    if (env.temperatureC < t.temperatureC[0]) out.push({ kind: "cold", severity: Math.min(100, Math.ceil(100 * (t.temperatureC[0] - env.temperatureC) / span)), note: `Below ${t.temperatureC[0]} °C.` });
    if (env.temperatureC > t.temperatureC[1]) out.push({ kind: "heat", severity: Math.min(100, Math.ceil(100 * (env.temperatureC - t.temperatureC[1]) / span)), note: `Above ${t.temperatureC[1]} °C.` });
    if (env.salinity && !t.salinity.includes(env.salinity)) out.push({ kind: "salinity", severity: 60, note: `Cannot live in ${env.salinity} water.` });
    if (env.hoursDry !== undefined && t.maxHoursDry !== null && env.hoursDry > 0) {
      const severity = Math.min(100, Math.ceil(100 * env.hoursDry / t.maxHoursDry));
      if (severity >= 25) out.push({ kind: "drying", severity, note: `${env.hoursDry} h of ${t.maxHoursDry} h it can stay dry.` });
    }
    return out.sort((x, y) => y.severity - x.severity || x.kind.localeCompare(y.kind));
  }

  /** Whether a habitat suits it in a season, and why not. */
  habitatFit(speciesId: string, habitatId: string, season: Season): { suitable: boolean; stressors: Stressor[] } {
    const env = HABITATS.get(habitatId);
    if (!env) throw new Error("No environment is described for that habitat.");
    const [lo, hi] = env.temperatureC[season];
    const found = [...this.stressors(speciesId, { temperatureC: lo, salinity: env.salinity }), ...this.stressors(speciesId, { temperatureC: hi })];
    return { suitable: found.length === 0, stressors: found };
  }

  /** An individual's adult size, from its size gene within the species range. */
  bodySize(speciesId: string, genes: Pick<Genes, "size">): { massKg: number; lengthM: number } {
    const a = this.require(speciesId).anatomy, z = Math.max(0, Math.min(100, genes.size)) / 100;
    return { massKg: Math.round((a.massKg[0] + z * (a.massKg[1] - a.massKg[0])) * 10) / 10, lengthM: Math.round((a.lengthM[0] + z * (a.lengthM[1] - a.lengthM[0])) * 100) / 100 };
  }

  /** Daily energy for a body of this mass at an activity level (1 resting, up to 3 very active). */
  energyNeed(speciesId: string, massKg: number, activity = 1): number {
    const p = this.require(speciesId), mid = (p.anatomy.massKg[0] + p.anatomy.massKg[1]) / 2;
    if (!(massKg > 0) || !(activity >= 1 && activity <= 3)) throw new Error("Invalid body or activity.");
    return Math.round(p.metabolism.restingEnergyPerDay * (massKg / mid) ** 0.75 * activity);
  }

  /** Founding genes for a wild or authored individual, from the world seed and its identity. Draws nothing from the world's random stream. */
  foundingGenes(speciesId: string, individualId: EntityId): Genes {
    this.require(speciesId);
    const seed = this.world.random.getSeed();
    const base = COGNITION.get(speciesId)?.temperament ?? {};
    const vary = (k: string, centre: number) => Math.max(0, Math.min(100, centre + (hash(`${seed}:${individualId}:gene:${k}`) % 41) - 20));
    return { size: vary("size", 50), boldness: vary("boldness", base.boldness ?? 50), curiosity: vary("curiosity", base.curiosity ?? 50),
      sociability: vary("sociability", base.sociability ?? 50), aggression: vary("aggression", base.aggression ?? 50) };
  }

  /** Young inherit each trait toward the parents' mean by its heritability, and toward the species otherwise, with variation. */
  inherit(speciesId: string, parents: readonly [Genes, Genes], offspringKey: string): Genes {
    const p = this.require(speciesId), seed = this.world.random.getSeed(), base = COGNITION.get(speciesId)?.temperament ?? {};
    const out = {} as Record<Heritable, number>;
    for (const k of HERITABLE) {
      const h = p.genetics[k] ?? 0, mean = (parents[0][k] + parents[1][k]) / 2, centre = k === "size" ? 50 : base[k] ?? 50;
      const spread = Math.round(20 * (1 - h)), noise = spread ? (hash(`${seed}:${offspringKey}:${k}`) % (2 * spread + 1)) - spread : 0;
      out[k] = Math.max(0, Math.min(100, Math.round(h * mean + (1 - h) * centre + noise)));
    }
    return out;
  }

  isEmpty(): boolean {
    return this.profiles.size === DATA.species.length;
  }

  exportSnapshot(): BiologySnapshot {
    return structuredClone({ species: [...this.profiles.values()].filter(p => !DATA.species.some(b => b.speciesId === p.speciesId)) });
  }

  restore(s: unknown): void {
    if (!object(s) || !Array.isArray(s.species)) throw new Error("Invalid saved biology.");
    const profiles = new Map(DATA.species.map(p => [p.speciesId, structuredClone(p)]));
    for (const p of s.species as BiologicalProfile[]) {
      if (!object(p) || profiles.has(p.speciesId) || checkProfile(p, undefined).length) throw new Error("Invalid saved biological profile.");
      profiles.set(p.speciesId, structuredClone(p));
    }
    this.profiles = profiles;
  }

  private require(speciesId: string): BiologicalProfile {
    const p = this.profiles.get(speciesId);
    if (!p) throw new Error("No biological profile for that species.");
    return p;
  }
}
