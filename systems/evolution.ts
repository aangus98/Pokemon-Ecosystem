/** Phase II.7.3 — evolution as a documented biological process.
 *
 * A Pokémon develops into another form only by a process its species has:
 * a set of conditions its body must meet, a trigger, and time to change.
 *
 * - **Readiness** is judged from the body (II.7.2): it must be mature enough,
 *   grown close to its genetic size, healthy and fed.
 * - **Experience** accumulates from effort (exertion reported by physiology)
 *   and from recorded activity.
 * - **Environment.** A process may need water, a salinity, a temperature band
 *   or a season, as the Pokémon's surroundings provide them.
 * - **Triggers.** A *sustained* process starts once every condition has held
 *   at each hourly check for a span of hours; a *stimulus* process starts when
 *   the Pokémon meets a named stimulus while every condition holds.
 * - **Transformation** takes time. During it the body rests and will not exert
 *   itself; if conditions lapse it pauses rather than failing dramatically, and
 *   resumes when they return.
 * - **Evidence.** Each completed evolution records the process and the value
 *   of every condition when it began.
 *
 * The bundled processes (`data/evolution.json`) are original game design and
 * never say what a species becomes: the outcome resolves only from a verified,
 * uncontested official claim in a foundation register (II.4.1). Without one a
 * process can become ready but cannot complete. Scenario processes may name a
 * scenario species as their outcome.
 *
 * Checks happen on an hourly tick and reads change nothing, so the result does
 * not depend on how often anyone looks. */
import evolutionData from "../data/evolution.json" with { type: "json" };
import registerData from "../data/canon-source-register.json" with { type: "json" };
import { getSeason, TIME } from "../engine/clock.js";
import type { JsonValue } from "../engine/events.js";
import { validateFoundationRegister } from "../engine/foundation-sources.js";
import type { FoundationRegister } from "../engine/foundation-sources.js";
import { EntityType } from "../engine/types.js";
import type { EntityId, SimulationTime } from "../engine/types.js";
import type { WorldState } from "../saves/worldstate.js";
import { SALINITIES, SEASONS } from "./biology.js";
import type { Salinity, Season } from "./biology.js";

const TICK = "evolution.tick";
const PREDICATE = "development.evolves-into";

export interface EvolutionProcess {
  readonly id: string;
  readonly speciesId: string;
  readonly kind: "maturation" | "metamorphosis";
  /** A scenario species, or null to resolve from verified claims only. */
  readonly into: string | null;
  readonly description: string;
  readonly requires: {
    /** Fraction of the species' maturity age. */
    readonly maturity: number;
    /** Fraction of its genetic adult mass. */
    readonly grown: number;
    readonly experience: number;
    readonly health: number;
    readonly nutrition: number;
    readonly environment?: { readonly inWater?: boolean; readonly salinity?: readonly Salinity[]; readonly temperatureC?: readonly [number, number]; readonly seasons?: readonly Season[] };
  };
  readonly trigger: { readonly kind: "sustained"; readonly hours: number } | { readonly kind: "stimulus"; readonly stimulus: string };
  readonly durationHours: number;
}
export interface ConditionCheck { readonly id: string; readonly met: boolean; readonly detail: string }
export interface Outcome { readonly status: "scenario" | "official" | "unresolved"; readonly into: string | null; readonly sourceIds: readonly string[] }
export interface Readiness {
  readonly processId: string;
  readonly kind: EvolutionProcess["kind"];
  readonly ready: boolean;
  readonly conditions: readonly ConditionCheck[];
  readonly heldHours: number;
  readonly trigger: EvolutionProcess["trigger"];
  readonly outcome: Outcome;
}
export interface Transformation {
  readonly processId: string;
  readonly from: string;
  readonly into: string;
  readonly startedAt: SimulationTime;
  readonly hoursDone: number;
  readonly paused: boolean;
  readonly evidence: readonly ConditionCheck[];
}
export interface Evolved {
  readonly processId: string;
  readonly from: string;
  readonly into: string;
  readonly startedAt: SimulationTime;
  readonly completedAt: SimulationTime;
  readonly outcome: Outcome;
  readonly evidence: readonly ConditionCheck[];
}
interface Track {
  readonly pokemonId: EntityId;
  readonly experience: number;
  readonly experienceBySource: Readonly<Record<string, number>>;
  readonly held: Readonly<Record<string, number>>;
  readonly transformation: Transformation | null;
  readonly history: readonly Evolved[];
}
export interface EvolutionSnapshot {
  readonly processes: readonly EvolutionProcess[];
  readonly register: FoundationRegister | null;
  readonly tracks: readonly Track[];
}

type EvolutionWorld = Pick<WorldState, "entities" | "events" | "getTime" | "getCurrentDate" | "optionalModule">;
const BUNDLED = (evolutionData as unknown as { processes: EvolutionProcess[] }).processes;
const object = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
const fraction = (x: unknown, hi = 1) => typeof x === "number" && Number.isFinite(x) && x >= 0 && x <= hi;
const pct = (x: unknown) => Number.isInteger(x) && (x as number) >= 0 && (x as number) <= 100;
const round = (x: number) => Math.round(x * 100) / 100;

export class EvolutionSystem {
  private processes = new Map<string, EvolutionProcess>();
  private register: FoundationRegister | null = null;
  private tracks = new Map<EntityId, Track>();

  constructor(private readonly world: EvolutionWorld) {
    world.events.registerHandler(TICK, { routine: true, execute: (_e, report) => report(this.tick()) });
    this.processes = this.bundled();
  }

  // ---------------------------------------------------------------- processes

  /** Every way a process is malformed or could never be met by its species. Empty means usable. */
  checkProcess(p: unknown): string[] {
    const out: string[] = [];
    if (!object(p)) return ["Not a process."];
    const biology = this.biology(), from = typeof p.speciesId === "string" ? biology.getProfile(p.speciesId) : undefined;
    if (typeof p.id !== "string" || !p.id.trim()) out.push("A process needs an id.");
    if (!from) out.push("The species has no biological profile.");
    if (!["maturation", "metamorphosis"].includes(p.kind as string)) out.push("Unknown kind of process.");
    if (typeof p.description !== "string" || !p.description.trim()) out.push("A process must be documented.");
    if (p.into !== null && (typeof p.into !== "string" || !biology.getProfile(p.into) || p.into === p.speciesId)) out.push("The outcome must be another species with a biological profile, or null.");
    if (!(Number.isInteger(p.durationHours) && (p.durationHours as number) >= 1 && (p.durationHours as number) <= 720)) out.push("Transformation takes 1 to 720 hours.");
    const t = p.trigger as Record<string, unknown> | undefined;
    if (!object(t) || !(t.kind === "sustained" ? Number.isInteger(t.hours) && (t.hours as number) >= 1 && (t.hours as number) <= 720 : t.kind === "stimulus" && typeof t.stimulus === "string" && t.stimulus.trim()))
      out.push("A trigger is sustained for 1 to 720 hours, or a named stimulus.");
    const r = p.requires as Record<string, unknown> | undefined;
    if (!object(r) || !fraction(r.maturity, 2) || !fraction(r.grown) || !(Number.isInteger(r.experience) && (r.experience as number) >= 0) || !pct(r.health) || !pct(r.nutrition)) {
      out.push("Requirements need maturity (0–2), grown (0–1), experience, health and nutrition (0–100).");
      return out;
    }
    const env = r.environment as Record<string, unknown> | undefined;
    if (env !== undefined && from) {
      const tol = from.tolerance;
      if (!object(env)) out.push("Invalid environment.");
      else {
        if (env.inWater !== undefined && typeof env.inWater !== "boolean") out.push("inWater is true or false.");
        if (env.inWater === true && tol.waterDependence === "none" && !from.locomotion.swim) out.push("A species that neither needs nor swims in water cannot need immersion.");
        if (env.salinity !== undefined && (!Array.isArray(env.salinity) || !env.salinity.length || env.salinity.some(s => !SALINITIES.includes(s) || !tol.salinity.includes(s))))
          out.push("Required water must be water the species tolerates.");
        const tc = env.temperatureC;
        if (tc !== undefined && (!Array.isArray(tc) || tc.length !== 2 || !tc.every(Number.isFinite) || tc[0] > tc[1] || tc[1] < tol.temperatureC[0] || tc[0] > tol.temperatureC[1]))
          out.push("The required temperatures must overlap what the species tolerates.");
        if (env.seasons !== undefined && (!Array.isArray(env.seasons) || !env.seasons.length || env.seasons.some(s => !SEASONS.includes(s)))) out.push("Unknown season.");
      }
    }
    return out;
  }

  /** Add a scenario process. It must be coherent; ids are unique. */
  defineProcess(process: EvolutionProcess): EvolutionProcess {
    if (this.processes.has(process?.id)) throw new Error("That process already exists.");
    const problems = this.checkProcess(process);
    if (problems.length) throw new Error(`Incoherent process: ${problems.join(" ")}`);
    this.processes.set(process.id, structuredClone(process));
    return structuredClone(process);
  }

  processesFor(speciesId: string): EvolutionProcess[] {
    return structuredClone([...this.processes.values()].filter(p => p.speciesId === speciesId));
  }

  /** Use a foundation register to resolve outcomes. Only verified official claims count. */
  useRegister(register: FoundationRegister): void {
    this.register = structuredClone(validateFoundationRegister(register));
  }

  /** What a process leads to: a scenario species, a verified uncontested official claim, or unresolved. */
  outcomeOf(processId: string): Outcome {
    const p = this.processes.get(processId);
    if (!p) throw new Error("No such process.");
    if (p.into !== null) return { status: "scenario", into: p.into, sourceIds: [] };
    const register = this.register ?? (registerData as unknown as FoundationRegister);
    const claims = validateFoundationRegister(register).claims.filter(c => c.subject === `species:${p.speciesId}` && c.predicate === PREDICATE);
    const official = claims.filter(c => c.category === "official");
    const values = new Set(official.map(c => c.value.trim()));
    if (!official.length || claims.length !== official.length || values.size !== 1) return { status: "unresolved", into: null, sourceIds: [] };
    return { status: "official", into: [...values][0]!, sourceIds: [...new Set(official.flatMap(c => c.sourceIds))] };
  }

  // ---------------------------------------------------------------- experience and triggers

  /** Start the hourly checks, once anything has a body. */
  watch(): void {
    if (this.world.events.getPending().some(x => x.type === TICK)) return;
    const d = this.world.getCurrentDate(), into = d.getUTCMinutes() * TIME.MINUTE + d.getUTCSeconds();
    this.world.events.schedule({ type: TICK, kind: "recurring", dueAt: this.world.getTime() + TIME.HOUR - into, repeatEvery: TIME.HOUR, entityIds: [] });
  }

  /** Effort and activity add to what it has learned through its body. */
  recordExperience(pokemonId: EntityId, amount: number, source: string): number {
    if (this.world.entities.get(pokemonId)?.type !== EntityType.POKEMON || !(Number.isFinite(amount) && amount > 0 && amount <= 10_000) || typeof source !== "string" || !source.trim())
      throw new Error("Invalid experience.");
    const t = this.track(pokemonId);
    const next = { ...t, experience: round(t.experience + amount), experienceBySource: { ...t.experienceBySource, [source]: round((t.experienceBySource[source] ?? 0) + amount) } };
    this.tracks.set(pokemonId, next);
    this.watch();
    return next.experience;
  }

  experience(pokemonId: EntityId): number {
    return this.tracks.get(pokemonId)?.experience ?? 0;
  }

  /** It meets a stimulus. A stimulus process whose conditions all hold begins at once. */
  expose(pokemonId: EntityId, stimulus: string): { started: boolean; processId?: string; unmet: string[] } {
    const physiology = this.physiology();
    if (!physiology.hasBody(pokemonId)) throw new Error("That Pokémon has no established body.");
    if (this.tracks.get(pokemonId)?.transformation) return { started: false, unmet: ["Already transforming."] };
    const species = physiology.state(pokemonId).speciesId;
    const candidates = [...this.processes.values()].filter(p => p.speciesId === species && p.trigger.kind === "stimulus" && p.trigger.stimulus === stimulus);
    if (!candidates.length) return { started: false, unmet: ["Nothing in its biology answers that stimulus."] };
    let unmet: string[] = [];
    for (const p of candidates) {
      const r = this.assess(pokemonId, p);
      if (r.ready && r.outcome.into) { this.begin(pokemonId, p, r); return { started: true, processId: p.id, unmet: [] }; }
      unmet = [...r.conditions.filter(c => !c.met).map(c => c.detail), ...(r.outcome.into ? [] : ["What it would become is not established by verified sources."])];
    }
    return { started: false, unmet };
  }

  // ---------------------------------------------------------------- reading

  /** How close it is to each process its species has. Looking changes nothing. */
  readiness(pokemonId: EntityId): Readiness[] {
    const physiology = this.physiology();
    if (!physiology.hasBody(pokemonId)) throw new Error("That Pokémon has no established body.");
    const species = physiology.state(pokemonId).speciesId;
    return [...this.processes.values()].filter(p => p.speciesId === species).map(p => this.assess(pokemonId, p));
  }

  transformation(pokemonId: EntityId): Transformation | null {
    return structuredClone(this.tracks.get(pokemonId)?.transformation ?? null);
  }

  isTransforming(pokemonId: EntityId): boolean {
    return !!this.tracks.get(pokemonId)?.transformation;
  }

  history(pokemonId: EntityId): Evolved[] {
    return structuredClone([...(this.tracks.get(pokemonId)?.history ?? [])]);
  }

  // ---------------------------------------------------------------- persistence

  isEmpty(): boolean {
    return !this.tracks.size && this.register === null && this.processes.size === BUNDLED.length;
  }

  exportSnapshot(): EvolutionSnapshot {
    return structuredClone({ processes: [...this.processes.values()].filter(p => !BUNDLED.some(b => b.id === p.id)), register: this.register, tracks: [...this.tracks.values()] });
  }

  restore(s: unknown): void {
    if (!object(s) || !Array.isArray(s.processes) || !Array.isArray(s.tracks)) throw new Error("Invalid saved evolution.");
    const before = { processes: this.processes, register: this.register };
    this.processes = this.bundled();
    try {
      this.register = s.register === null || s.register === undefined ? null : structuredClone(validateFoundationRegister(s.register as FoundationRegister));
      for (const p of s.processes as EvolutionProcess[]) {
        if (!object(p) || this.processes.has(p.id) || this.checkProcess(p).length) throw new Error("Invalid saved process.");
        this.processes.set(p.id, structuredClone(p));
      }
      const tracks = new Map<EntityId, Track>();
      for (const t of s.tracks as Track[]) {
        if (!object(t) || tracks.has(t.pokemonId) || this.world.entities.get(t.pokemonId)?.type !== EntityType.POKEMON || !(t.experience >= 0) || !object(t.experienceBySource) ||
          !object(t.held) || !Array.isArray(t.history) || (t.transformation !== null && (!object(t.transformation) || !this.processes.has(t.transformation.processId))))
          throw new Error("Invalid saved evolution track.");
        tracks.set(t.pokemonId, structuredClone(t));
      }
      this.tracks = tracks;
    } catch (e) {
      this.processes = before.processes; this.register = before.register;
      throw e;
    }
  }

  // ---------------------------------------------------------------- the hourly check

  private tick(): JsonValue {
    const physiology = this.physiology(), now = this.world.getTime();
    let started = 0, completed = 0;
    for (const id of physiology.pokemonIds()) {
      if (!this.world.entities.has(id)) continue;
      const t = this.track(id);
      if (t.transformation) {
        const x = t.transformation, p = this.processes.get(x.processId)!;
        // Conditions of the body and surroundings must keep holding; what it has learned and how old it is cannot lapse.
        const holding = this.assess(id, p).conditions.filter(c => !["maturity", "experience", "grown"].includes(c.id)).every(c => c.met);
        const hoursDone = x.hoursDone + (holding ? 1 : 0);
        if (hoursDone >= p.durationHours) {
          physiology.metamorphose(id, x.into);
          const mind = this.world.optionalModule("cognition");
          if (mind?.getMind(id) && mind.getSpecies(x.into)) mind.reassignSpecies(id, x.into);
          const done: Evolved = { processId: p.id, from: x.from, into: x.into, startedAt: x.startedAt, completedAt: now, outcome: this.outcomeOf(p.id), evidence: x.evidence };
          this.tracks.set(id, { ...t, held: {}, transformation: null, history: [...t.history, done] });
          completed++;
        } else this.tracks.set(id, { ...t, transformation: { ...x, hoursDone, paused: !holding } });
        continue;
      }
      const held: Record<string, number> = {};
      let begun = false;
      for (const p of this.processes.values()) {
        if (begun || p.speciesId !== physiology.state(id).speciesId || p.trigger.kind !== "sustained") continue;
        const r = this.assess(id, p);
        if (!r.ready) continue;
        held[p.id] = Math.min(p.trigger.hours, (t.held[p.id] ?? 0) + 1);
        if (held[p.id]! >= p.trigger.hours && r.outcome.into) { this.tracks.set(id, { ...t, held }); this.begin(id, p, r); begun = true; started++; }
      }
      if (!begun && (this.tracks.has(id) || Object.keys(held).length)) this.tracks.set(id, { ...t, held });
    }
    return { status: "checked", started, completed };
  }

  private begin(pokemonId: EntityId, p: EvolutionProcess, r: Readiness): void {
    const t = this.track(pokemonId), into = r.outcome.into!;
    const transformation: Transformation = { processId: p.id, from: p.speciesId, into, startedAt: this.world.getTime(), hoursDone: 0, paused: false, evidence: r.conditions };
    this.tracks.set(pokemonId, { ...t, held: {}, transformation });
    this.physiology().setActivity(pokemonId, "resting");
  }

  private assess(pokemonId: EntityId, p: EvolutionProcess): Readiness {
    const physiology = this.physiology(), biology = this.biology(), s = physiology.state(pokemonId), env = physiology.surroundingsOf(pokemonId);
    const profile = biology.getProfile(s.speciesId)!, rq = p.requires, experience = this.experience(pokemonId);
    const age = (this.world.getTime() - s.bornAt) / TIME.DAY, needAge = rq.maturity * profile.reproduction.maturityDays;
    const adult = biology.bodySize(s.speciesId, s.genes).massKg;
    const checks: ConditionCheck[] = [
      { id: "maturity", met: age >= needAge, detail: `Age ${Math.floor(age)} of ${Math.ceil(needAge)} days.` },
      { id: "grown", met: s.massKg >= rq.grown * adult - 1e-9, detail: `Mass ${s.massKg} of ${round(rq.grown * adult)} kg.` },
      { id: "experience", met: experience >= rq.experience, detail: `Experience ${round(experience)} of ${rq.experience}.` },
      { id: "health", met: s.health >= rq.health, detail: `Health ${s.health} of ${rq.health}.` },
      { id: "nutrition", met: s.nutrition >= rq.nutrition, detail: `Nutrition ${Math.round(s.nutrition)} of ${rq.nutrition}.` }
    ];
    const e = rq.environment;
    if (e?.inWater !== undefined) checks.push({ id: "water", met: env.inWater === e.inWater, detail: e.inWater ? (env.inWater ? "In water." : "Needs to be in water.") : (env.inWater ? "Needs to be out of water." : "Out of water.") });
    if (e?.salinity) checks.push({ id: "salinity", met: !!env.salinity && e.salinity.includes(env.salinity), detail: `Water ${env.salinity ?? "unknown"}; needs ${e.salinity.join(" or ")}.` });
    if (e?.temperatureC) checks.push({ id: "temperature", met: env.temperatureC >= e.temperatureC[0] && env.temperatureC <= e.temperatureC[1], detail: `${env.temperatureC} °C; needs ${e.temperatureC[0]}–${e.temperatureC[1]} °C.` });
    if (e?.seasons) {
      const season = getSeason(this.world.getCurrentDate().getUTCMonth() + 1);
      checks.push({ id: "season", met: e.seasons.includes(season), detail: `It is ${season}; needs ${e.seasons.join(" or ")}.` });
    }
    const ready = checks.every(c => c.met);
    return { processId: p.id, kind: p.kind, ready, conditions: checks, heldHours: this.tracks.get(pokemonId)?.held[p.id] ?? 0, trigger: structuredClone(p.trigger), outcome: this.outcomeOf(p.id) };
  }

  private track(pokemonId: EntityId): Track {
    return this.tracks.get(pokemonId) ?? { pokemonId, experience: 0, experienceBySource: {}, held: {}, transformation: null, history: [] };
  }

  private bundled(): Map<string, EvolutionProcess> {
    const out = new Map<string, EvolutionProcess>();
    for (const p of BUNDLED) {
      const problems = this.checkProcess(p);
      if (problems.length) throw new Error(`Bundled evolution process ${p.id} is incoherent: ${problems.join(" ")}`);
      out.set(p.id, structuredClone(p));
    }
    return out;
  }

  private biology() {
    const b = this.world.optionalModule("biology");
    if (!b) throw new Error("Evolution needs the biology module.");
    return b;
  }

  private physiology() {
    const p = this.world.optionalModule("physiology");
    if (!p) throw new Error("Evolution needs the physiology module.");
    return p;
  }
}
