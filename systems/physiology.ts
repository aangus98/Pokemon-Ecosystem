/** Phase II.7.2 — individual physiology.
 *
 * Each Pokémon has a body whose condition follows from its species' biology
 * (II.7.1), what it is doing, where it is and how it is cared for:
 *
 * - **Nutrition and hydration** fall with time and activity, at rates set by
 *   how long the species can go without food and drink. Feeding the right food
 *   and access to water restore them.
 * - **Drying.** Water-dependent species out of water accumulate hours dry.
 * - **Fatigue** rises with activity and exertion and falls with rest; resting
 *   in the cold recovers ectotherms more slowly.
 * - **Elemental energy** recharges, fastest at rest, and is spent by elemental
 *   abilities.
 * - **Illness** sets in from sustained environmental stress (cold, heat, wrong
 *   water, drying), dehydration or starvation. **Injury** comes from accidents,
 *   combat or overexertion. Conditions worsen while their cause continues and
 *   heal when it stops, faster at rest, well fed and watered, and treated.
 * - **Growth.** Young grow toward their genetic adult size until maturity,
 *   more slowly when underfed, so poor care leaves a lasting mark.
 * - **Exertion** can be refused: a Pokémon that is too tired, unwell, injured or
 *   drained will not do it.
 *
 * Time is integrated in spans with fixed activity and surroundings, so the
 * result does not depend on how often anyone looks. An hourly tick samples
 * where each Pokémon is. */
import { getSeason, TIME } from "../engine/clock.js";
import type { JsonValue } from "../engine/events.js";
import { EntityStatus, EntityType } from "../engine/types.js";
import type { EntityId, SimulationTime } from "../engine/types.js";
import type { WorldState } from "../saves/worldstate.js";
import type { Genes, Salinity } from "./biology.js";

const TICK = "physiology.tick";
export type Activity = "resting" | "active" | "exertion";
const ACTIVITY = { resting: 1, active: 2, exertion: 3 } as const;
/** Hours a stress must last before it makes the body ill. */
const ONSET = { environment: 6, dehydration: 6, starvation: 24 } as const;

export interface Surroundings {
  readonly temperatureC: number;
  readonly salinity?: Salinity;
  /** Immersed or kept wet. */
  readonly inWater: boolean;
  /** Free to drink. */
  readonly waterAvailable: boolean;
}
export interface Condition {
  readonly id: string;
  readonly kind: "injury" | "illness";
  readonly name: string;
  /** 1–100. */
  readonly severity: number;
  readonly cause: string;
  readonly since: SimulationTime;
  readonly treated: boolean;
}
export interface Body {
  readonly pokemonId: EntityId;
  readonly speciesId: string;
  readonly genes: Genes;
  readonly bornAt: SimulationTime;
  readonly since: SimulationTime;
  readonly activity: Activity;
  /** Overrides what the location provides, if set. */
  readonly surroundings: Surroundings | null;
  readonly nutrition: number;
  readonly hydration: number;
  readonly fatigue: number;
  readonly elementalEnergy: number;
  readonly hoursDry: number;
  readonly massKg: number;
  /** Hours each ongoing stress has lasted. */
  readonly streaks: Readonly<Record<string, number>>;
  readonly conditions: readonly Condition[];
  readonly resolved: readonly (Condition & { readonly resolvedAt: SimulationTime })[];
}
export interface State extends Body {
  readonly health: number;
  readonly mature: boolean;
  readonly ageDays: number;
}
export type ExertionResult =
  | { readonly status: "done"; readonly fatigue: number; readonly elementalEnergy: number; readonly strained: boolean }
  | { readonly status: "refused"; readonly reasons: readonly string[] };
export interface PhysiologySnapshot { readonly nextId: number; readonly bodies: readonly Body[] }

type PhysiologyWorld = Pick<WorldState, "entities" | "events" | "getTime" | "getCurrentDate" | "optionalModule">;
const object = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
const clamp = (x: number, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, x));
const round = (x: number) => Math.round(x * 1000) / 1000;
const pct = (x: unknown) => typeof x === "number" && Number.isFinite(x) && x >= 0 && x <= 100;

export class PhysiologySystem {
  private bodies = new Map<EntityId, Body>();
  private nextId = 1;

  constructor(private readonly world: PhysiologyWorld) {
    world.events.registerHandler(TICK, { routine: true, execute: (_e, report) => report(this.tick()) });
  }

  // ---------------------------------------------------------------- bodies

  /** Give a Pokémon a body. Young ones start small and grow; adults start at their genetic size. */
  establish(pokemonId: EntityId, speciesId: string, o: { ageDays?: number; genes?: Genes } = {}): State {
    const biology = this.biology(), e = this.world.entities.get(pokemonId), p = biology.getProfile(speciesId);
    if (e?.type !== EntityType.POKEMON || !p || this.bodies.has(pokemonId) || (o.ageDays !== undefined && !(Number.isFinite(o.ageDays) && o.ageDays >= 0)))
      throw new Error("Invalid body.");
    const now = this.world.getTime(), genes = o.genes ?? biology.foundingGenes(speciesId, pokemonId);
    const ageDays = o.ageDays ?? p.reproduction.maturityDays, adult = biology.bodySize(speciesId, genes).massKg;
    const body: Body = { pokemonId, speciesId, genes: structuredClone(genes), bornAt: now - Math.round(ageDays * TIME.DAY), since: now, activity: "resting", surroundings: null,
      nutrition: 80, hydration: 80, fatigue: 10, elementalEnergy: 100, hoursDry: 0,
      massKg: round(adult * Math.min(1, 0.2 + 0.8 * ageDays / p.reproduction.maturityDays)), streaks: {}, conditions: [], resolved: [] };
    this.bodies.set(pokemonId, body);
    if (!this.world.events.getPending().some(x => x.type === TICK)) {
      const d = this.world.getCurrentDate(), into = d.getUTCMinutes() * TIME.MINUTE + d.getUTCSeconds();
      this.world.events.schedule({ type: TICK, kind: "recurring", dueAt: now + TIME.HOUR - into, repeatEvery: TIME.HOUR, entityIds: [] });
    }
    this.world.optionalModule("evolution")?.watch();
    return this.state(pokemonId);
  }

  hasBody(pokemonId: EntityId): boolean {
    return this.bodies.has(pokemonId);
  }

  pokemonIds(): EntityId[] {
    return [...this.bodies.keys()];
  }

  /** What its surroundings provide now: set surroundings, else its habitat, else comfortable care. */
  surroundingsOf(pokemonId: EntityId): Surroundings {
    return structuredClone(this.surroundings(this.integrate(this.require(pokemonId), this.world.getTime())));
  }

  /** It becomes another species (II.7.3). It keeps its genes, age, condition and history; its size scales to the new body at the same share of adult size. */
  metamorphose(pokemonId: EntityId, intoSpeciesId: string): State {
    const biology = this.biology();
    if (!biology.getProfile(intoSpeciesId)) throw new Error("No biological profile for that species.");
    this.commit(pokemonId, b => {
      const share = Math.min(1, b.massKg / biology.bodySize(b.speciesId, b.genes).massKg);
      return { ...b, speciesId: intoSpeciesId, massKg: round(biology.bodySize(intoSpeciesId, b.genes).massKg * share), streaks: {}, hoursDry: 0 };
    });
    return this.state(pokemonId);
  }

  /** The body now. Looking changes nothing. */
  state(pokemonId: EntityId): State {
    const body = this.integrate(this.require(pokemonId), this.world.getTime());
    const p = this.biology().getProfile(body.speciesId)!, ageDays = (this.world.getTime() - body.bornAt) / TIME.DAY;
    return structuredClone({ ...body, health: this.health(body), mature: ageDays >= p.reproduction.maturityDays, ageDays: Math.floor(ageDays) });
  }

  setActivity(pokemonId: EntityId, activity: Activity): State {
    if (!(activity in ACTIVITY)) throw new Error("Invalid activity.");
    this.commit(pokemonId, b => ({ ...b, activity }));
    return this.state(pokemonId);
  }

  /** Put it in particular surroundings (a tank, a cold night, a dry room), or back to wherever it is with null. */
  setSurroundings(pokemonId: EntityId, s: Surroundings | null): State {
    if (s !== null && (!object(s) || !Number.isFinite(s.temperatureC) || typeof s.inWater !== "boolean" || typeof s.waterAvailable !== "boolean")) throw new Error("Invalid surroundings.");
    this.commit(pokemonId, b => ({ ...b, surroundings: s ? structuredClone(s) : null }));
    return this.state(pokemonId);
  }

  // ---------------------------------------------------------------- care

  /** Offer food. It eats only what its species eats; each portion restores a quarter of its nutrition. */
  feed(pokemonId: EntityId, food: string, portions = 1): { accepted: boolean; state: State } {
    const body = this.require(pokemonId);
    const diet = this.world.optionalModule("ecology")?.getSpeciesProfile(body.speciesId)?.diet ?? this.world.optionalModule("cognition")?.getSpecies(body.speciesId)?.diet;
    if (!Number.isInteger(portions) || portions < 1 || portions > 4) throw new Error("Invalid portions.");
    if (diet && !diet.includes(food)) return { accepted: false, state: this.state(pokemonId) };
    this.commit(pokemonId, b => ({ ...b, nutrition: clamp(b.nutrition + 25 * portions), streaks: { ...b.streaks, starvation: 0 } }));
    return { accepted: true, state: this.state(pokemonId) };
  }

  /** Let it drink and wet its body. */
  water(pokemonId: EntityId): State {
    this.commit(pokemonId, b => ({ ...b, hydration: 100, hoursDry: 0, streaks: { ...b.streaks, dehydration: 0, drying: 0 } }));
    return this.state(pokemonId);
  }

  /** Professional treatment doubles the rate a condition heals at. */
  treat(pokemonId: EntityId, conditionId: string): State {
    this.commit(pokemonId, b => {
      if (!b.conditions.some(c => c.id === conditionId)) throw new Error("No such condition.");
      return { ...b, conditions: b.conditions.map(c => c.id === conditionId ? { ...c, treated: true } : c) };
    });
    return this.state(pokemonId);
  }

  /** An accident or blow. */
  injure(pokemonId: EntityId, i: { name: string; severity: number; cause: string }): Condition {
    if (typeof i.name !== "string" || !i.name.trim() || !(Number.isInteger(i.severity) && i.severity >= 1 && i.severity <= 100) || typeof i.cause !== "string" || !i.cause.trim())
      throw new Error("Invalid injury.");
    let made!: Condition;
    this.commit(pokemonId, b => {
      made = { id: `c-${String(this.nextId++).padStart(6, "0")}`, kind: "injury", name: i.name, severity: i.severity, cause: i.cause, since: this.world.getTime(), treated: false };
      return { ...b, conditions: [...b.conditions, made] };
    });
    return structuredClone(made);
  }

  // ---------------------------------------------------------------- exertion

  /** Why its body would refuse this effort now; empty if it would not. Looking changes nothing. */
  exertionBlockers(pokemonId: EntityId, e: { intensity: 1 | 2 | 3; durationMinutes: number; abilityId?: string }): string[] {
    if (![1, 2, 3].includes(e.intensity) || !Number.isInteger(e.durationMinutes) || e.durationMinutes < 1 || e.durationMinutes > 240) throw new Error("Invalid exertion.");
    const s = this.state(pokemonId), reasons: string[] = [];
    const ability = e.abilityId ? this.biology().getProfile(s.speciesId)!.abilities.find(a => a.id === e.abilityId) : undefined;
    if (e.abilityId && !ability) reasons.push("Its body cannot do that.");
    if (this.world.optionalModule("evolution")?.isTransforming(pokemonId)) reasons.push("Transforming.");
    if (s.health < 30) reasons.push("Too unwell.");
    if (s.fatigue >= 80) reasons.push("Too tired.");
    if (s.conditions.some(c => c.kind === "injury" && c.severity >= 50)) reasons.push("Too badly hurt.");
    if ((ability?.kind === "elemental" ? 10 * e.intensity : 0) > s.elementalEnergy) reasons.push("Drained of elemental energy.");
    return reasons;
  }

  /** Ask the body for effort. It refuses when too tired, unwell, badly injured, drained, or simply unable. */
  exert(pokemonId: EntityId, e: { intensity: 1 | 2 | 3; durationMinutes: number; abilityId?: string }): ExertionResult {
    const reasons = this.exertionBlockers(pokemonId, e);
    if (reasons.length) return { status: "refused", reasons };
    const ability = e.abilityId ? this.biology().getProfile(this.require(pokemonId).speciesId)!.abilities.find(a => a.id === e.abilityId) : undefined;
    const elementalCost = ability?.kind === "elemental" ? 10 * e.intensity : 0;
    let strained = false;
    this.commit(pokemonId, b => {
      const fatigue = clamp(b.fatigue + e.intensity * e.durationMinutes / 4);
      let conditions = b.conditions;
      // Pushing past exhaustion strains the body.
      if (fatigue >= 90) {
        strained = true;
        conditions = [...conditions, { id: `c-${String(this.nextId++).padStart(6, "0")}`, kind: "injury", name: "Muscle strain", severity: 15, cause: "overexertion", since: this.world.getTime(), treated: false }];
      }
      return { ...b, fatigue, elementalEnergy: clamp(b.elementalEnergy - elementalCost), conditions };
    });
    this.world.optionalModule("evolution")?.recordExperience(pokemonId, e.intensity * e.durationMinutes, "exertion");
    const after = this.state(pokemonId);
    return { status: "done", fatigue: after.fatigue, elementalEnergy: after.elementalEnergy, strained };
  }

  // ---------------------------------------------------------------- persistence

  isEmpty(): boolean {
    return !this.bodies.size;
  }

  exportSnapshot(): PhysiologySnapshot {
    return structuredClone({ nextId: this.nextId, bodies: [...this.bodies.values()] });
  }

  restore(s: unknown): void {
    if (!object(s) || !Number.isSafeInteger(s.nextId) || (s.nextId as number) < 1 || !Array.isArray(s.bodies)) throw new Error("Invalid saved physiology.");
    const bodies = new Map<EntityId, Body>(), now = this.world.getTime(), biology = this.biology();
    for (const b of s.bodies as Body[]) {
      if (!object(b) || bodies.has(b.pokemonId) || this.world.entities.get(b.pokemonId)?.type !== EntityType.POKEMON || !biology.getProfile(b.speciesId) ||
        !object(b.genes) || !Number.isSafeInteger(b.bornAt) || !Number.isSafeInteger(b.since) || b.since > now || !(b.activity in ACTIVITY) ||
        ![b.nutrition, b.hydration, b.fatigue, b.elementalEnergy].every(pct) || !(b.hoursDry >= 0) || !(b.massKg > 0) || !object(b.streaks) ||
        !Array.isArray(b.conditions) || !Array.isArray(b.resolved) ||
        b.conditions.some((c: Condition) => !object(c) || typeof c.id !== "string" || !["injury", "illness"].includes(c.kind) || !(c.severity > 0 && c.severity <= 100) || !Number.isSafeInteger(c.since)))
        throw new Error("Invalid saved body.");
      bodies.set(b.pokemonId, structuredClone(b));
    }
    this.bodies = bodies; this.nextId = s.nextId as number;
  }

  // ---------------------------------------------------------------- the passage of time

  private tick(): JsonValue {
    const now = this.world.getTime();
    for (const id of this.bodies.keys()) if (this.world.entities.has(id) && this.world.entities.get(id)!.status !== EntityStatus.DECEASED) this.bodies.set(id, this.integrate(this.bodies.get(id)!, now));
    return { status: "ticked", bodies: this.bodies.size };
  }

  private commit(pokemonId: EntityId, change: (b: Body) => Body): void {
    const now = this.world.getTime(), body = this.integrate(this.require(pokemonId), now);
    this.bodies.set(pokemonId, change(body));
  }

  /** Carry the body forward to `to` with its current activity and surroundings. */
  private integrate(body: Body, to: SimulationTime): Body {
    if (to <= body.since) return body;
    const p = this.biology().getProfile(body.speciesId)!, biology = this.biology();
    const h = (to - body.since) / TIME.HOUR, a = ACTIVITY[body.activity], env = this.surroundings(body);
    const t = p.tolerance, m = p.metabolism, dependent = t.waterDependence !== "none";

    // How long a falling level spends at zero during the span.
    const fall = (level: number, perHour: number) => { const next = level - perHour * h; return { next: clamp(next), atZero: next >= 0 ? 0 : Math.min(h, -next / perHour) }; };
    const food = fall(body.nutrition, a * 100 / (m.maxDaysWithoutFood * 24));
    const drink = env.waterAvailable ? { next: 100, atZero: 0 } : fall(body.hydration, a * 100 / m.maxHoursWithoutDrinking);
    const hoursDry = dependent && !env.inWater ? body.hoursDry + h : 0;
    const cold = env.temperatureC < t.temperatureC[0];
    const fatigueRate = body.activity === "resting" ? -(p.anatomy.thermoregulation === "ectotherm" && cold ? 5 : 10) : body.activity === "active" ? 5 : 15;
    const fatigue = clamp(body.fatigue + fatigueRate * h);
    const elementalEnergy = clamp(body.elementalEnergy + (body.activity === "resting" ? 5 : body.activity === "active" ? 2 : 0) * h);

    // Stresses and how long each has lasted.
    const stress = biology.stressors(body.speciesId, { temperatureC: env.temperatureC, ...(env.salinity && { salinity: env.salinity }), ...(dependent && { hoursDry }) })
      .filter(s => s.severity >= 50);
    const streaks: Record<string, number> = {};
    for (const s of stress) {
      // Temperature and water are constant through a span; drying builds up within it, so count only the part past the line.
      const line = t.maxHoursDry !== null ? t.maxHoursDry / 2 : 0;
      const part = s.kind === "drying" ? Math.max(0, hoursDry - Math.max(body.hoursDry, line)) : h;
      streaks[s.kind] = (body.streaks[s.kind] ?? 0) + part;
    }
    if (drink.atZero > 0) streaks.dehydration = (body.streaks.dehydration ?? 0) + drink.atZero;
    if (food.atZero > 0) streaks.starvation = (body.streaks.starvation ?? 0) + food.atZero;

    // Ongoing causes worsen their conditions; others heal.
    const active = new Set(Object.keys(streaks)), wellKept = food.next >= 30 && drink.next >= 30;
    let conditions: Condition[] = [], resolved = [...body.resolved];
    for (const c of body.conditions) {
      const worsening = active.has(c.cause), rate = worsening ? -10 : wellKept ? (c.kind === "injury" ? 10 : 8) * (body.activity === "resting" ? 1 : 0.5) * (c.treated ? 2 : 1) : 0;
      const severity = round(clamp(c.severity - rate * h / 24));
      if (severity <= 0) resolved = [...resolved, { ...c, severity: 0, resolvedAt: to }];
      else conditions.push({ ...c, severity });
    }
    // Sustained stress brings illness, dated to when it crossed the line.
    const names: Record<string, string> = { cold: "Cold stress", heat: "Heat stress", salinity: "Salt stress", drying: "Desiccation", dehydration: "Dehydration", starvation: "Starvation" };
    for (const [cause, hours] of Object.entries(streaks)) {
      const limit = cause === "dehydration" ? ONSET.dehydration : cause === "starvation" ? ONSET.starvation : ONSET.environment;
      if (hours < limit || conditions.some(c => c.cause === cause)) continue;
      const severity = cause === "dehydration" || cause === "starvation" ? 30 : Math.ceil((stress.find(s => s.kind === cause)?.severity ?? 50) / 2);
      const since = to - Math.round((hours - limit) * TIME.HOUR);
      // Named by cause and onset, so looking at a body never mints a different illness.
      conditions = [...conditions, { id: `ill:${cause}:${since}`, kind: "illness", name: names[cause]!, severity, cause, since, treated: false }];
    }

    // Young grow toward their genetic size; underfed, far more slowly.
    let massKg = body.massKg;
    const matureAt = body.bornAt + p.reproduction.maturityDays * TIME.DAY;
    if (body.since < matureAt) {
      const adult = biology.bodySize(body.speciesId, body.genes).massKg, remaining = Math.max(1, (matureAt - body.since) / TIME.HOUR);
      const grow = Math.min(h, remaining) * (adult - massKg) / remaining * (food.next >= 40 ? 1 : 0.3);
      massKg = round(Math.min(adult, massKg + Math.max(0, grow)));
    }
    return { ...body, since: to, nutrition: round(food.next), hydration: round(drink.next), fatigue: round(fatigue), elementalEnergy: round(elementalEnergy),
      hoursDry: round(hoursDry), massKg, streaks, conditions, resolved };
  }

  private health(b: Body): number {
    return Math.round(clamp(100 - b.conditions.reduce((s, c) => s + c.severity, 0) - (b.nutrition === 0 ? 20 : 0) - (b.hydration === 0 ? 30 : 0)));
  }

  /** Set surroundings, else the habitat it is in, else comfortable care. */
  private surroundings(b: Body): Surroundings {
    if (b.surroundings) return b.surroundings;
    const p = this.biology().getProfile(b.speciesId)!;
    const place = this.world.entities.get(b.pokemonId)?.locationId, profileId = place ? this.world.entities.get(place)?.habitatProfileId : undefined;
    const env = profileId ? this.biology().habitatEnvironment(profileId) : undefined;
    if (env) {
      const date = new Date(this.world.getCurrentDate().getTime() + (b.since - this.world.getTime()) * 1000);
      const [lo, hi] = env.temperatureC[getSeason(date.getUTCMonth() + 1)];
      return { temperatureC: (lo + hi) / 2, salinity: env.salinity, inWater: true, waterAvailable: true };
    }
    return { temperatureC: (p.tolerance.temperatureC[0] + p.tolerance.temperatureC[1]) / 2, inWater: p.tolerance.waterDependence !== "none", waterAvailable: true };
  }

  private biology() {
    const b = this.world.optionalModule("biology");
    if (!b) throw new Error("Physiology needs the biology module.");
    return b;
  }

  private require(pokemonId: EntityId): Body {
    const b = this.bodies.get(pokemonId);
    if (!b) throw new Error("That Pokémon has no established body.");
    return b;
  }
}
