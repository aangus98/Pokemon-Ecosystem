/** Phase II.7.5 — companionship and welfare.
 *
 * Keeping a Pokémon involves several separate things, and the module keeps
 * them separate:
 *
 * - **Legal custody** says who is responsible for it and on what basis: a
 *   permit, adoption, rehabilitation, rescue or a welfare seizure. Custody is
 *   a legal record. It earns no trust and makes no bond.
 * - **Containment.** It may roam free, live in an enclosure with particular
 *   surroundings, or travel in a carrier. Each species tolerates a carrier only
 *   for so long, and longer as it becomes habituated.
 * - **Trust** is what the Pokémon remembers of how a person has treated it
 *   (II.6.5 cognition). **Attachment** grows from care given by its custodian
 *   on distinct days and fades with neglect. **Habituation** (domestication)
 *   builds day by day while its welfare is good, up to a ceiling for its
 *   species, and falls when its welfare is critical.
 * - **Welfare** is assessed from its body (II.7.2) and situation: hunger,
 *   thirst, illness and injury, exhaustion, harmful surroundings, overlong
 *   confinement and fear of its custodian.
 * - **Cooperation.** Asked to do something, it weighs what its body can do,
 *   how dangerous the demand is, whether the surroundings would harm it, and
 *   how far it trusts and is attached to the one asking. It can decline.
 *   Severe danger is always declined, and nothing in this module overrides a
 *   refusal.
 * - **Relocation.** Moving a Pokémon is recorded once, under the caller's
 *   reference, however often it is repeated. Taking a wild Pokémon into
 *   custody, releasing it, or relocating it updates the wild population it
 *   came from or joins (II.7.4) once, so no individual is counted twice.
 *   Welfare that stays critical for three daily checks leads to relocation to
 *   a designated sanctuary, with custody passing to its keeper.
 *
 * Daily checks happen at midnight and reads change nothing. The tuning in
 * `data/welfare.json` is original design. */
import welfareData from "../data/welfare.json" with { type: "json" };
import { getSeason, TIME } from "../engine/clock.js";
import type { JsonValue } from "../engine/events.js";
import { EntityStatus, EntityType } from "../engine/types.js";
import type { EntityId, SimulationTime } from "../engine/types.js";
import type { WorldState } from "../saves/worldstate.js";
import type { Surroundings } from "./physiology.js";

const TICK = "welfare.day";
const MAX_LOG = 60;
const SEIZE_AFTER_DAYS = 3;

interface Tuning { readonly carrierToleranceHours: number; readonly habituationPerDay: number; readonly maxHabituation: number }
const DATA = welfareData as unknown as { species: (Tuning & { speciesId: string })[]; default: Tuning };
const TUNING = new Map(DATA.species.map(s => [s.speciesId, s]));

export type Basis = "permit" | "adoption" | "rehabilitation" | "rescue" | "welfare-seizure";
export type Containment = "free" | "enclosure" | "carrier";
export type Risk = "none" | "low" | "high" | "severe";
export interface Custody { readonly status: "wild" | "held"; readonly custodianId: EntityId | null; readonly basis: Basis | null; readonly permitRef: string | null; readonly since: SimulationTime }
export interface CustodyChange { readonly at: SimulationTime; readonly from: EntityId | null; readonly to: EntityId | null; readonly basis: Basis | "release"; readonly permitRef: string | null }
export interface Relocation { readonly ref: string; readonly at: SimulationTime; readonly from: EntityId | null; readonly to: EntityId; readonly byId: EntityId | null; readonly reason: string }
export interface Issue { readonly id: "hunger" | "thirst" | "illness" | "exhaustion" | "surroundings" | "confinement" | "fear"; readonly severity: number; readonly note: string }
export interface Assessment { readonly score: number; readonly status: "good" | "poor" | "critical"; readonly issues: readonly Issue[] }
export interface Demand {
  readonly handlerId: EntityId;
  readonly task: string;
  readonly intensity: 1 | 2 | 3;
  readonly durationMinutes: number;
  readonly abilityId?: string;
  readonly risk: Risk;
  /** Where it would have to do it, if not where it is. */
  readonly surroundings?: Surroundings;
}
export interface Decision {
  readonly at: SimulationTime;
  readonly handlerId: EntityId;
  readonly task: string;
  readonly risk: Risk;
  readonly decision: "cooperate" | "decline";
  readonly reasons: readonly string[];
}
interface Record_ {
  readonly pokemonId: EntityId;
  readonly custody: Custody;
  readonly custodyHistory: readonly CustodyChange[];
  readonly containment: { readonly kind: Containment; readonly since: SimulationTime };
  readonly careDays: readonly { readonly day: number; readonly by: EntityId }[];
  readonly poorDays: readonly number[];
  readonly criticalStreak: number;
  readonly habituation: number;
  readonly relocations: readonly Relocation[];
  readonly decisions: readonly Decision[];
}
export type WelfareRecord = Record_;
export interface WelfareSnapshot { readonly sanctuary: { readonly locationId: EntityId; readonly keeperId: EntityId } | null; readonly records: readonly Record_[] }

type WelfareWorld = Pick<WorldState, "entities" | "events" | "getTime" | "getCurrentDate" | "optionalModule">;
const object = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
const clamp = (x: number, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, x));
const words = (x: unknown) => typeof x === "string" && x.trim().length > 0 && x.length <= 200;

export class WelfareSystem {
  private records = new Map<EntityId, Record_>();
  private sanctuary: WelfareSnapshot["sanctuary"] = null;

  constructor(private readonly world: WelfareWorld) {
    world.events.registerHandler(TICK, { routine: true, execute: (_e, report) => report(this.day()) });
  }

  // ---------------------------------------------------------------- custody

  /** Take a wild Pokémon into legal custody. A permit needs its reference. It leaves its wild population once. */
  takeIntoCustody(pokemonId: EntityId, o: { custodianId: EntityId; basis: Exclude<Basis, "adoption" | "welfare-seizure">; permitRef?: string }): Custody {
    const r = this.ensure(pokemonId);
    if (r.custody.status !== "wild") throw new Error("It is already in someone's custody.");
    if (!["permit", "rehabilitation", "rescue"].includes(o.basis) || (o.basis === "permit" && !words(o.permitRef)) || !this.isPerson(o.custodianId))
      throw new Error("Custody needs a person and a lawful basis; a permit needs its reference.");
    const now = this.now(), site = this.world.entities.get(pokemonId)!.locationId;
    if (site) this.world.optionalModule("populations")?.adjust(`custody:${pokemonId}:${now}`, site, this.speciesOf(pokemonId), -1, "custody");
    const custody: Custody = { status: "held", custodianId: o.custodianId, basis: o.basis, permitRef: o.permitRef ?? null, since: now };
    this.records.set(pokemonId, { ...r, custody, custodyHistory: [...r.custodyHistory, { at: now, from: null, to: o.custodianId, basis: o.basis, permitRef: custody.permitRef }], careDays: [] });
    return structuredClone(custody);
  }

  /** Pass custody to another person. Trust and attachment do not pass with it. */
  transferCustody(pokemonId: EntityId, o: { to: EntityId; basis: "adoption" | "rehabilitation" }): Custody {
    const r = this.require(pokemonId);
    if (r.custody.status !== "held" || !["adoption", "rehabilitation"].includes(o.basis) || !this.isPerson(o.to) || o.to === r.custody.custodianId) throw new Error("Invalid custody transfer.");
    return this.handOver(r, o.to, o.basis);
  }

  /** Return it to the wild at a habitat that suits it this season. It joins that wild population once. */
  release(pokemonId: EntityId, o: { siteId: EntityId; byId: EntityId }): Custody {
    const r = this.require(pokemonId), site = this.world.entities.get(o.siteId), now = this.now(), sp = this.speciesOf(pokemonId);
    if (r.custody.status !== "held" || r.custody.custodianId !== o.byId) throw new Error("Only its custodian can release it.");
    const season = getSeason(this.world.getCurrentDate().getUTCMonth() + 1);
    if (site?.type !== EntityType.HABITAT || site.status !== EntityStatus.ACTIVE || !site.habitatProfileId || !this.biology().habitatEnvironment(site.habitatProfileId) ||
      !this.biology().habitatFit(sp, site.habitatProfileId, season).suitable)
      throw new Error("Releasing it there would harm it.");
    this.world.entities.move(pokemonId, o.siteId, now);
    this.physiology().setSurroundings(pokemonId, null);
    this.world.optionalModule("populations")?.adjust(`release:${pokemonId}:${now}`, o.siteId, sp, 1, "release");
    const custody: Custody = { status: "wild", custodianId: null, basis: null, permitRef: null, since: now };
    this.records.set(pokemonId, { ...r, custody, containment: { kind: "free", since: now }, careDays: [], custodyHistory: [...r.custodyHistory, { at: now, from: o.byId, to: null, basis: "release", permitRef: null }] });
    return structuredClone(custody);
  }

  /** Name a sanctuary and its keeper, where Pokémon whose welfare stays critical are taken. */
  designateSanctuary(locationId: EntityId, keeperId: EntityId): void {
    const place = this.world.entities.get(locationId);
    if ((place?.type !== EntityType.LOCATION && place?.type !== EntityType.HABITAT) || !this.isPerson(keeperId)) throw new Error("Invalid sanctuary.");
    this.sanctuary = { locationId, keeperId };
  }

  // ---------------------------------------------------------------- relocation

  /** Move it somewhere. The same reference is recorded, and counted in wild populations, only once. */
  relocate(pokemonId: EntityId, o: { to: EntityId; byId: EntityId | null; reason: string; ref: string }): { counted: boolean; relocation: Relocation } {
    const r = this.ensure(pokemonId), done = r.relocations.find(x => x.ref === o.ref);
    if (done) return { counted: false, relocation: structuredClone(done) };
    const place = this.world.entities.get(o.to), now = this.now();
    if (!words(o.ref) || !words(o.reason) || (place?.type !== EntityType.LOCATION && place?.type !== EntityType.HABITAT) || place.status !== EntityStatus.ACTIVE ||
      (r.custody.status === "held" && o.byId !== r.custody.custodianId && o.byId !== null))
      throw new Error("Invalid relocation.");
    const from = this.world.entities.get(pokemonId)!.locationId;
    if (from === o.to) throw new Error("It is already there.");
    this.world.entities.move(pokemonId, o.to, now);
    if (r.custody.status === "wild") {
      const populations = this.world.optionalModule("populations"), sp = this.speciesOf(pokemonId);
      if (from) populations?.adjust(o.ref, from, sp, -1, "relocation");
      populations?.adjust(o.ref, o.to, sp, 1, "relocation");
    }
    const relocation: Relocation = { ref: o.ref, at: now, from, to: o.to, byId: o.byId, reason: o.reason };
    this.records.set(pokemonId, { ...this.records.get(pokemonId)!, relocations: [...r.relocations, relocation] });
    return { counted: true, relocation: structuredClone(relocation) };
  }

  // ---------------------------------------------------------------- containment and care

  /** Let it roam, keep it in an enclosure with given surroundings, or put it in a carrier. */
  contain(pokemonId: EntityId, o: { kind: Containment; byId: EntityId; surroundings?: Surroundings }): void {
    const r = this.require(pokemonId);
    if (r.custody.custodianId !== o.byId || !["free", "enclosure", "carrier"].includes(o.kind) || (o.kind === "enclosure") !== (o.surroundings !== undefined))
      throw new Error("Only its custodian can contain it; an enclosure needs its surroundings.");
    const p = this.biology().getProfile(this.speciesOf(pokemonId))!, t = p.tolerance;
    const carrier: Surroundings = { temperatureC: (t.temperatureC[0] + t.temperatureC[1]) / 2, inWater: false, waterAvailable: false };
    this.physiology().setSurroundings(pokemonId, o.kind === "free" ? null : o.kind === "carrier" ? carrier : o.surroundings!);
    this.records.set(pokemonId, { ...r, containment: { kind: o.kind, since: this.now() } });
  }

  /** Care given in person. Food it does not eat is refused and counts for nothing. */
  care(pokemonId: EntityId, o: { byId: EntityId; kind: "feed" | "water" | "rest" | "comfort"; food?: string }): { accepted: boolean } {
    const r = this.ensure(pokemonId);
    this.together(pokemonId, o.byId);
    const physiology = this.physiology(), now = this.now();
    let accepted = true;
    if (o.kind === "feed") accepted = physiology.feed(pokemonId, o.food ?? "").accepted;
    else if (o.kind === "water") physiology.water(pokemonId);
    else if (o.kind === "rest") physiology.setActivity(pokemonId, "resting");
    else if (o.kind !== "comfort") throw new Error("Unknown care.");
    if (!accepted) return { accepted };
    const mind = this.world.optionalModule("cognition");
    if (mind?.getMind(pokemonId))
      mind.impress(pokemonId, { aboutId: o.byId, at: now, kind: o.kind === "feed" ? "fed" : "calmed", valence: o.kind === "feed" ? 10 : 6, sourceRef: `welfare:${o.kind}:${now}` });
    const day = this.dayIndex();
    const careDays = r.careDays.some(c => c.day === day && c.by === o.byId) ? r.careDays : [...r.careDays, { day, by: o.byId }].slice(-MAX_LOG);
    this.records.set(pokemonId, { ...this.records.get(pokemonId)!, careDays });
    return { accepted };
  }

  // ---------------------------------------------------------------- cooperation

  /** Ask it to do something. It weighs its body, the danger, the surroundings and the one asking, and may decline. */
  request(pokemonId: EntityId, d: Demand): Decision {
    const r = this.ensure(pokemonId);
    this.together(pokemonId, d.handlerId);
    if (!words(d.task) || !["none", "low", "high", "severe"].includes(d.risk)) throw new Error("Invalid demand.");
    const physiology = this.physiology(), s = physiology.state(pokemonId), reasons = [...physiology.exertionBlockers(pokemonId, d)];
    if (d.risk === "severe") reasons.push("Too dangerous: it will not risk serious harm.");
    if (d.surroundings) {
      const worst = this.biology().stressors(s.speciesId, { temperatureC: d.surroundings.temperatureC, ...(d.surroundings.salinity && { salinity: d.surroundings.salinity }) })[0];
      const drying = !d.surroundings.inWater && this.biology().getProfile(s.speciesId)!.tolerance.waterDependence === "immersion";
      if ((worst && worst.severity >= 50) || drying) reasons.push(`Unsafe surroundings: ${drying ? "it cannot leave the water" : worst!.note}`);
    }
    if (s.nutrition < 20) reasons.push("Too hungry.");
    const trust = this.trust(pokemonId, d.handlerId), attachment = this.attachment(pokemonId, d.handlerId);
    if (d.risk === "high" && (trust < 50 || attachment < 40)) reasons.push("Does not trust them enough for something risky.");
    if (trust + attachment / 2 + r.habituation / 4 < 30) reasons.push(r.custody.custodianId === d.handlerId ? "Not willing yet." : "Not its handler, and not trusted.");
    const decision: Decision = { at: this.now(), handlerId: d.handlerId, task: d.task, risk: d.risk, decision: reasons.length ? "decline" : "cooperate", reasons };
    if (!reasons.length) physiology.exert(pokemonId, { intensity: d.intensity, durationMinutes: d.durationMinutes, ...(d.abilityId && { abilityId: d.abilityId }) });
    this.records.set(pokemonId, { ...this.records.get(pokemonId)!, decisions: [...this.records.get(pokemonId)!.decisions, decision].slice(-MAX_LOG) });
    return structuredClone(decision);
  }

  // ---------------------------------------------------------------- reading (changes nothing)

  record(pokemonId: EntityId): WelfareRecord | undefined {
    return structuredClone(this.records.get(pokemonId));
  }

  custody(pokemonId: EntityId): Custody {
    return structuredClone(this.records.get(pokemonId)?.custody ?? { status: "wild", custodianId: null, basis: null, permitRef: null, since: 0 });
  }

  trust(pokemonId: EntityId, personId: EntityId): number {
    const mind = this.world.optionalModule("cognition");
    return mind?.getMind(pokemonId) ? mind.regard(pokemonId, personId).trust : 0;
  }

  /** Care from this person on distinct days in the last 30, less neglect. Only its custodian's care builds it. */
  attachment(pokemonId: EntityId, personId: EntityId): number {
    const r = this.records.get(pokemonId);
    if (!r || r.custody.custodianId !== personId) return 0;
    const today = this.dayIndex(), recent = (d: number) => today - d < 30;
    return clamp(4 * r.careDays.filter(c => c.by === personId && recent(c.day)).length - 10 * r.poorDays.filter(recent).length);
  }

  habituation(pokemonId: EntityId): number {
    return this.records.get(pokemonId)?.habituation ?? 0;
  }

  assess(pokemonId: EntityId): Assessment {
    const r = this.ensureRead(pokemonId), physiology = this.physiology(), s = physiology.state(pokemonId), env = physiology.surroundingsOf(pokemonId);
    const p = this.biology().getProfile(s.speciesId)!, issues: Issue[] = [];
    if (s.nutrition < 30) issues.push({ id: "hunger", severity: s.nutrition === 0 ? 40 : 25, note: `Nutrition ${Math.round(s.nutrition)}.` });
    if (s.hydration < 30) issues.push({ id: "thirst", severity: s.hydration === 0 ? 40 : 25, note: `Hydration ${Math.round(s.hydration)}.` });
    if (s.health < 80) issues.push({ id: "illness", severity: Math.min(60, 80 - s.health), note: s.conditions.map(c => c.name).join(", ") || "Unwell." });
    if (s.fatigue >= 80) issues.push({ id: "exhaustion", severity: 20, note: `Fatigue ${Math.round(s.fatigue)}.` });
    const worst = this.biology().stressors(s.speciesId, { temperatureC: env.temperatureC, ...(env.salinity && { salinity: env.salinity }), ...(p.tolerance.waterDependence !== "none" && { hoursDry: s.hoursDry }) })[0];
    if (worst && worst.severity >= 50) issues.push({ id: "surroundings", severity: Math.ceil(worst.severity / 2), note: worst.note });
    if (r.containment.kind === "carrier") {
      const hours = (this.now() - r.containment.since) / TIME.HOUR, limit = this.tuning(s.speciesId).carrierToleranceHours * (1 + r.habituation / 100);
      if (hours > limit) issues.push({ id: "confinement", severity: 30, note: `${Math.round(hours)} h in a carrier; tolerates ${Math.round(limit)} h.` });
    }
    if (r.custody.custodianId && this.trust(pokemonId, r.custody.custodianId) <= -20) issues.push({ id: "fear", severity: 20, note: "Afraid of its custodian." });
    const score = clamp(100 - issues.reduce((a, i) => a + i.severity, 0));
    return { score, status: score >= 70 ? "good" : score >= 40 ? "poor" : "critical", issues };
  }

  // ---------------------------------------------------------------- persistence

  isEmpty(): boolean {
    return !this.records.size && !this.sanctuary;
  }

  exportSnapshot(): WelfareSnapshot {
    return structuredClone({ sanctuary: this.sanctuary, records: [...this.records.values()] });
  }

  restore(s: unknown): void {
    if (!object(s) || !Array.isArray(s.records) || (s.sanctuary !== null && !object(s.sanctuary))) throw new Error("Invalid saved welfare.");
    const records = new Map<EntityId, Record_>();
    for (const r of s.records as Record_[]) {
      if (!object(r) || records.has(r.pokemonId) || this.world.entities.get(r.pokemonId)?.type !== EntityType.POKEMON || !object(r.custody) || !["wild", "held"].includes(r.custody.status) ||
        !object(r.containment) || !["free", "enclosure", "carrier"].includes(r.containment.kind) || ![r.custodyHistory, r.careDays, r.poorDays, r.relocations, r.decisions].every(Array.isArray) ||
        !(r.habituation >= 0 && r.habituation <= 100) || !Number.isInteger(r.criticalStreak))
        throw new Error("Invalid saved welfare record.");
      records.set(r.pokemonId, structuredClone(r));
    }
    this.records = records;
    this.sanctuary = s.sanctuary ? structuredClone(s.sanctuary as WelfareSnapshot["sanctuary"]) : null;
  }

  // ---------------------------------------------------------------- the daily check

  private day(): JsonValue {
    let seized = 0;
    const today = this.dayIndex();
    for (const [id, r] of [...this.records]) {
      if (r.custody.status !== "held" || !this.world.entities.has(id) || !this.physiology().hasBody(id)) continue;
      const a = this.assess(id), t = this.tuning(this.speciesOf(id));
      const habituation = clamp(r.habituation + (a.status === "good" ? t.habituationPerDay : a.status === "critical" ? -2 * t.habituationPerDay : 0), 0, t.maxHabituation);
      const criticalStreak = a.status === "critical" ? r.criticalStreak + 1 : 0;
      const poorDays = a.status === "good" ? r.poorDays : [...r.poorDays, today].slice(-MAX_LOG);
      this.records.set(id, { ...r, habituation, criticalStreak, poorDays });
      if (criticalStreak >= SEIZE_AFTER_DAYS && this.sanctuary && this.sanctuary.keeperId !== r.custody.custodianId) {
        const { locationId, keeperId } = this.sanctuary;
        if (this.world.entities.get(id)!.locationId !== locationId) this.relocate(id, { to: locationId, byId: null, reason: "Welfare stayed critical.", ref: `welfare:${id}:${today}` });
        this.physiology().setSurroundings(id, null);
        const after = this.records.get(id)!;
        this.handOver({ ...after, containment: { kind: "free", since: this.now() }, criticalStreak: 0 }, keeperId, "welfare-seizure");
        seized++;
      }
    }
    return { status: "checked", seized };
  }

  private handOver(r: Record_, to: EntityId, basis: Basis): Custody {
    const now = this.now(), custody: Custody = { status: "held", custodianId: to, basis, permitRef: null, since: now };
    this.records.set(r.pokemonId, { ...r, custody, careDays: [], custodyHistory: [...r.custodyHistory, { at: now, from: r.custody.custodianId, to, basis, permitRef: null }] });
    return structuredClone(custody);
  }

  private ensure(pokemonId: EntityId): Record_ {
    const r = this.ensureRead(pokemonId);
    if (!this.records.has(pokemonId)) {
      this.records.set(pokemonId, r);
      if (!this.world.events.getPending().some(x => x.type === TICK)) {
        const d = this.world.getCurrentDate(), into = d.getUTCHours() * TIME.HOUR + d.getUTCMinutes() * TIME.MINUTE + d.getUTCSeconds();
        this.world.events.schedule({ type: TICK, kind: "recurring", dueAt: this.now() + TIME.DAY - into, repeatEvery: TIME.DAY, entityIds: [] });
      }
    }
    return this.records.get(pokemonId)!;
  }

  private ensureRead(pokemonId: EntityId): Record_ {
    const existing = this.records.get(pokemonId);
    if (existing) return existing;
    if (this.world.entities.get(pokemonId)?.type !== EntityType.POKEMON || !this.physiology().hasBody(pokemonId)) throw new Error("Welfare needs a Pokémon with an established body.");
    return { pokemonId, custody: { status: "wild", custodianId: null, basis: null, permitRef: null, since: this.now() }, custodyHistory: [], containment: { kind: "free", since: this.now() },
      careDays: [], poorDays: [], criticalStreak: 0, habituation: 0, relocations: [], decisions: [] };
  }

  private require(pokemonId: EntityId): Record_ {
    const r = this.records.get(pokemonId);
    if (!r) throw new Error("No welfare record for that Pokémon.");
    return r;
  }

  private together(pokemonId: EntityId, personId: EntityId): void {
    const me = this.world.entities.get(pokemonId), them = this.world.entities.get(personId);
    if (!this.isPerson(personId) || me?.status !== EntityStatus.ACTIVE || !me.locationId || them?.locationId !== me.locationId) throw new Error("They must be together.");
  }

  private isPerson(id: EntityId): boolean {
    const e = this.world.entities.get(id);
    return e?.type === EntityType.HUMAN && e.status === EntityStatus.ACTIVE;
  }

  private speciesOf(pokemonId: EntityId): string {
    return this.physiology().state(pokemonId).speciesId;
  }

  private tuning(speciesId: string): Tuning {
    return TUNING.get(speciesId) ?? DATA.default;
  }

  private dayIndex(): number {
    return Math.floor(this.world.getCurrentDate().getTime() / 1000 / TIME.DAY);
  }

  private now(): SimulationTime {
    return this.world.getTime();
  }

  private biology() {
    const b = this.world.optionalModule("biology");
    if (!b) throw new Error("Welfare needs the biology module.");
    return b;
  }

  private physiology() {
    const p = this.world.optionalModule("physiology");
    if (!p) throw new Error("Welfare needs the physiology module.");
    return p;
  }
}
