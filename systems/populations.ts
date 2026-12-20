/** Phase II.7.4 — ecological dynamics.
 *
 * Wild populations change on their own, day by day, whether or not anyone is
 * watching. Each watched habitat site holds a population of adults and young
 * for each species that lives there, and every midnight:
 *
 * - **Weather.** The day's temperature and whether a storm blows come from the
 *   world seed and the date, within the habitat's seasonal range (II.7.1).
 * - **Food and capacity.** How many a site can support follows its area and
 *   the share of the species' diet the site offers that season (the ecology
 *   field guide, with every tide phase counted), halved while the site is
 *   disturbed, and nothing in a season the species cannot tolerate there.
 * - **Migration.** Animals leave sites that are disturbed, unsuitable for the
 *   season or over capacity, for linked sites that have room. Seasonal food
 *   change therefore moves populations between habitats.
 * - **Births** happen in the species' breeding seasons, more at low density
 *   and none when the site is full.
 * - **Deaths** come from age, harder on the young; storms; weather beyond what
 *   the species tolerates; and starvation where more remain than food allows.
 * - **Maturation.** Young join the adults over the species' maturity age.
 *
 * Populations are kept as expected values, so no random draws are taken and
 * the same history results however often anyone looks or reloads. A census is
 * kept on the first day of each month. The bundled tuning values
 * (`data/population-dynamics.json`) are original design. */
import dynamicsData from "../data/population-dynamics.json" with { type: "json" };
import { getSeason, TIME } from "../engine/clock.js";
import type { JsonValue } from "../engine/events.js";
import { EntityStatus, EntityType } from "../engine/types.js";
import type { EntityId, SimulationTime } from "../engine/types.js";
import type { WorldState } from "../saves/worldstate.js";
import type { Season } from "./biology.js";

const TICK = "populations.day";
const EXTINCT = 0.5;

interface Tuning { readonly speciesId: string; readonly adultsPerHa: number; readonly youngMortalityFactor: number; readonly stormYoungMortality: number }
const DATA = dynamicsData as unknown as { climate: { stormChance: Record<Season, number>; temperatureSpreadC: number }; species: Tuning[] };
const TUNING = new Map(DATA.species.map(s => [s.speciesId, s]));

export interface Site { readonly siteId: EntityId; readonly areaHa: number; /** Sites animals can move to; empty means every watched site. */ readonly links: readonly EntityId[] }
export interface Totals {
  readonly births: number;
  readonly matured: number;
  readonly deaths: { readonly age: number; readonly storm: number; readonly weather: number; readonly starvation: number };
  readonly emigrated: number;
  readonly immigrated: number;
}
export interface Population { readonly siteId: EntityId; readonly speciesId: string; readonly adults: number; readonly young: number; readonly totals: Totals }
export interface Disturbance { readonly siteId: EntityId; readonly from: SimulationTime; readonly until: SimulationTime; readonly kind: string }
export interface Weather { readonly date: string; readonly season: Season; readonly temperatureC: number; readonly storm: boolean }
export interface Movement { readonly at: SimulationTime; readonly speciesId: string; readonly from: EntityId; readonly to: EntityId; readonly animals: number; readonly reason: "disturbance" | "season" | "food" }
export interface CensusEntry { readonly siteId: EntityId; readonly speciesId: string; readonly adults: number; readonly young: number; readonly total: number; readonly capacity: number }
export interface MonthlyCensus { readonly at: SimulationTime; readonly date: string; readonly season: Season; readonly entries: readonly CensusEntry[] }
/** One individual entering or leaving a wild population by human hand (custody, release, relocation). */
export interface Adjustment { readonly ref: string; readonly at: SimulationTime; readonly siteId: EntityId; readonly speciesId: string; readonly delta: 1 | -1; readonly reason: string }
export interface PopulationsSnapshot {
  readonly adjustments?: readonly Adjustment[];
  readonly sites: readonly Site[];
  readonly populations: readonly Population[];
  readonly disturbances: readonly Disturbance[];
  readonly movements: readonly Movement[];
  readonly monthly: readonly MonthlyCensus[];
  /** The midnight each site was last simulated to (II.9.6). */
  readonly stepped?: Readonly<Record<string, SimulationTime>>;
}

type PopulationsWorld = Pick<WorldState, "entities" | "events" | "getTime" | "getCurrentDate" | "optionalModule" | "random">;
const object = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
const r3 = (x: number) => Math.round(x * 1000) / 1000;
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const ZERO: Totals = { births: 0, matured: 0, deaths: { age: 0, storm: 0, weather: 0, starvation: 0 }, emigrated: 0, immigrated: 0 };

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

export class PopulationsSystem {
  private sites = new Map<EntityId, Site>();
  private populations = new Map<string, Population>();
  private disturbances: Disturbance[] = [];
  private movementLog: Movement[] = [];
  private monthlyLog: MonthlyCensus[] = [];
  private adjustmentLog: Adjustment[] = [];
  private stepped = new Map<EntityId, SimulationTime>();

  constructor(private readonly world: PopulationsWorld) {
    world.events.registerHandler(TICK, { routine: true, execute: (_e, report) => report(this.day()) });
  }

  // ---------------------------------------------------------------- setting up

  /** Follow the populations of a habitat site of a given area. */
  watch(siteId: EntityId, o: { areaHa: number; links?: readonly EntityId[] }): Site {
    const site = this.world.entities.get(siteId);
    if (site?.type !== EntityType.HABITAT || !site.habitatProfileId || !this.biology().habitatEnvironment(site.habitatProfileId) || this.sites.has(siteId) ||
      !(Number.isFinite(o.areaHa) && o.areaHa > 0 && o.areaHa <= 100_000) || (o.links !== undefined && (!Array.isArray(o.links) || o.links.includes(siteId) || new Set(o.links).size !== o.links.length)))
      throw new Error("Invalid site.");
    const s: Site = { siteId, areaHa: o.areaHa, links: [...(o.links ?? [])] };
    this.sites.set(siteId, s);
    this.stepped.set(siteId, this.lastMidnight());
    if (!this.world.events.getPending().some(x => x.type === TICK)) {
      const d = this.world.getCurrentDate(), into = d.getUTCHours() * TIME.HOUR + d.getUTCMinutes() * TIME.MINUTE + d.getUTCSeconds();
      this.world.events.schedule({ type: TICK, kind: "recurring", dueAt: this.world.getTime() + TIME.DAY - into, repeatEvery: TIME.DAY, entityIds: [] });
    }
    return structuredClone(s);
  }

  /** Place a founding population at a watched site where the species lives. */
  populate(siteId: EntityId, speciesId: string, n: { adults: number; young?: number }): Population {
    const young = n.young ?? 0;
    if (!this.sites.has(siteId) || !this.livesThere(siteId, speciesId) || !TUNING.has(speciesId) ||
      ![n.adults, young].every(x => Number.isFinite(x) && x >= 0 && x <= 1_000_000) || this.populations.has(this.key(siteId, speciesId)))
      throw new Error("Invalid population.");
    const p: Population = { siteId, speciesId, adults: n.adults, young, totals: structuredClone(ZERO) };
    this.populations.set(this.key(siteId, speciesId), p);
    return structuredClone(p);
  }

  /** Something disturbs a site for a while: construction, a fire, a crowd. */
  disturb(siteId: EntityId, d: { from: SimulationTime; until: SimulationTime; kind: string }): Disturbance {
    if (!this.sites.has(siteId) || !Number.isSafeInteger(d.from) || !Number.isSafeInteger(d.until) || d.until <= d.from || typeof d.kind !== "string" || !d.kind.trim())
      throw new Error("Invalid disturbance.");
    const x: Disturbance = { siteId, from: d.from, until: d.until, kind: d.kind };
    this.disturbances.push(x);
    return structuredClone(x);
  }

  /** An individual leaves (−1) or joins (+1) a watched site's wild population. Each ref counts once per site, however often it is applied. */
  adjust(ref: string, siteId: EntityId, speciesId: string, delta: 1 | -1, reason: string): { applied: boolean } {
    if (typeof ref !== "string" || !ref.trim() || (delta !== 1 && delta !== -1) || typeof reason !== "string" || !reason.trim()) throw new Error("Invalid adjustment.");
    if (!this.sites.has(siteId) || !TUNING.has(speciesId)) return { applied: false };
    if (this.adjustmentLog.some(a => a.ref === ref && a.siteId === siteId)) return { applied: false };
    const k = this.key(siteId, speciesId), p = this.populations.get(k) ?? { siteId, speciesId, adults: 0, young: 0, totals: structuredClone(ZERO) };
    const adults = delta === 1 ? p.adults + 1 : Math.max(0, p.adults - Math.min(1, p.adults)), young = delta === -1 && p.adults < 1 ? Math.max(0, p.young - (1 - p.adults)) : p.young;
    this.populations.set(k, { ...p, adults: r3(adults), young: r3(young),
      totals: { ...p.totals, ...(delta === 1 ? { immigrated: r3(p.totals.immigrated + 1) } : { emigrated: r3(p.totals.emigrated + 1) }) } });
    this.adjustmentLog.push({ ref, at: this.world.getTime(), siteId, speciesId, delta, reason });
    return { applied: true };
  }

  adjustments(): Adjustment[] {
    return structuredClone(this.adjustmentLog);
  }

  // ---------------------------------------------------------------- reading (changes nothing)

  /** The day's weather at a site, from the world seed and the date. */
  weather(siteId: EntityId, at: Date = this.world.getCurrentDate()): Weather {
    const env = this.environment(siteId), day = Math.floor(at.getTime() / TIME.DAY / 1000), seed = this.world.random.getSeed();
    const season = getSeason(at.getUTCMonth() + 1), [lo, hi] = env.temperatureC[season], spread = DATA.climate.temperatureSpreadC;
    const u1 = (hash(`${seed}:weather:temperature:${day}`) % 10_000) / 10_000, u2 = (hash(`${seed}:weather:storm:${day}`) % 10_000) / 10_000;
    return { date: new Date(day * TIME.DAY * 1000).toISOString().slice(0, 10), season, temperatureC: Math.round((lo - spread + (hi - lo + 2 * spread) * u1) * 10) / 10, storm: u2 < DATA.climate.stormChance[season] };
  }

  /** How many adults a site can support now (or on a date). */
  capacity(siteId: EntityId, speciesId: string, at: Date = this.world.getCurrentDate()): number {
    const site = this.sites.get(siteId), t = TUNING.get(speciesId), entity = this.world.entities.get(siteId);
    if (!site || !t || entity?.status !== EntityStatus.ACTIVE || !this.livesThere(siteId, speciesId)) return 0;
    const season = getSeason(at.getUTCMonth() + 1);
    if (!this.biology().habitatFit(speciesId, entity.habitatProfileId!, season).suitable) return 0;
    const noon = new Date(at); noon.setUTCHours(12, 0, 0, 0);
    const guide = this.world.optionalModule("ecology")?.getFieldGuide(siteId, noon);
    const entry = guide?.species.find(s => s.profile.id === speciesId);
    if (!guide || !entry) return 0;
    const foods = new Set([...guide.habitat.food, ...Object.values(guide.habitat.tide?.foodByPhase ?? {}).flat()]);
    const share = entry.profile.diet.filter(f => foods.has(f)).length / Math.max(1, entry.profile.diet.length);
    return r3(site.areaHa * t.adultsPerHa * share * (this.isDisturbed(siteId, this.timeOf(at)) ? 0.5 : 1));
  }

  /** The watched sites. */
  watched(): EntityId[] { return [...this.sites.keys()].sort(); }

  /** What is disturbing a site at a time, if anything (II.9.6). */
  disturbanceAt(siteId: EntityId, at: SimulationTime = this.world.getTime()): string | null {
    return this.disturbances.find(d => d.siteId === siteId && d.from <= at && at < d.until)?.kind ?? null;
  }

  isDisturbed(siteId: EntityId, at: SimulationTime = this.world.getTime()): boolean {
    return this.disturbances.some(d => d.siteId === siteId && d.from <= at && at < d.until) ||
      (at === this.world.getTime() && (this.world.optionalModule("wildlife")?.isDisturbed(siteId) ?? false));
  }

  /** Current counts, rounded to whole animals, as of the last midnight. */
  census(siteId?: EntityId): CensusEntry[] {
    return [...this.populations.values()].filter(p => siteId === undefined || p.siteId === siteId).map(p => this.entry(p));
  }

  population(siteId: EntityId, speciesId: string): Population | undefined {
    return structuredClone(this.populations.get(this.key(siteId, speciesId)));
  }

  movements(speciesId?: string): Movement[] {
    return structuredClone(this.movementLog.filter(m => speciesId === undefined || m.speciesId === speciesId));
  }

  monthly(): MonthlyCensus[] {
    return structuredClone(this.monthlyLog);
  }

  // ---------------------------------------------------------------- persistence

  isEmpty(): boolean {
    return !this.sites.size;
  }

  exportSnapshot(): PopulationsSnapshot {
    return structuredClone({ adjustments: this.adjustmentLog, sites: [...this.sites.values()], populations: [...this.populations.values()], disturbances: this.disturbances, movements: this.movementLog, monthly: this.monthlyLog, stepped: Object.fromEntries(this.stepped) });
  }

  restore(s: unknown): void {
    if (!object(s) || ![s.sites, s.populations, s.disturbances, s.movements, s.monthly].every(Array.isArray)) throw new Error("Invalid saved populations.");
    const sites = new Map<EntityId, Site>();
    for (const x of s.sites as Site[]) {
      if (!object(x) || sites.has(x.siteId) || this.world.entities.get(x.siteId)?.type !== EntityType.HABITAT || !(x.areaHa > 0) || !Array.isArray(x.links)) throw new Error("Invalid saved site.");
      sites.set(x.siteId, structuredClone(x));
    }
    const populations = new Map<string, Population>();
    for (const p of s.populations as Population[]) {
      if (!object(p) || !sites.has(p.siteId) || !TUNING.has(p.speciesId) || !(p.adults >= 0) || !(p.young >= 0) || !object(p.totals) || populations.has(this.key(p.siteId, p.speciesId)))
        throw new Error("Invalid saved population.");
      populations.set(this.key(p.siteId, p.speciesId), structuredClone(p));
    }
    for (const d of s.disturbances as Disturbance[]) if (!object(d) || !sites.has(d.siteId) || !(d.until > d.from)) throw new Error("Invalid saved disturbance.");
    this.sites = sites; this.populations = populations;
    this.disturbances = structuredClone(s.disturbances as Disturbance[]);
    this.movementLog = structuredClone(s.movements as Movement[]);
    this.monthlyLog = structuredClone(s.monthly as MonthlyCensus[]);
    if (s.adjustments !== undefined && !Array.isArray(s.adjustments)) throw new Error("Invalid saved adjustments.");
    this.adjustmentLog = structuredClone((s.adjustments ?? []) as Adjustment[]);
    this.stepped = new Map(Object.entries(object(s.stepped) ? s.stepped as Record<string, SimulationTime> : {}));
  }

  // ---------------------------------------------------------------- one day

  /** Sites joined by migration links are simulated together. A group steps on
   *  the finest ecology cadence of the regions it touches (II.9.6); one that is
   *  not due waits and catches up day by day, each day dated as it was. */
  private day(): JsonValue {
    return { steps: this.catchUp(this.world.getTime(), false) };
  }

  /** Bring the groups holding these sites (all, if none named) up to the last midnight. Returns days stepped. */
  sync(siteIds?: readonly EntityId[]): number {
    return this.catchUp(this.lastMidnight(), true, siteIds ? new Set(siteIds) : undefined);
  }

  steppedTo(siteId: EntityId): SimulationTime { return this.stepped.get(siteId) ?? this.lastMidnight(); }

  private catchUp(until: SimulationTime, force: boolean, only?: Set<EntityId>): number {
    const regions = this.world.optionalModule("regions"), plan = new Map<SimulationTime, Set<EntityId>>();
    const last = (id: EntityId) => this.stepped.get(id) ?? until - TIME.DAY;
    for (const group of this.groups()) {
      if (only && !group.some(id => only.has(id))) continue;
      const every = force ? 1 : Math.min(...group.map(id => regions?.cadence("ecology", id) ?? 1));
      const from = Math.min(...group.map(last));
      if (until - from < every * TIME.DAY) continue;
      for (let t = from + TIME.DAY; t <= until; t += TIME.DAY) for (const id of group) if (last(id) < t) { if (!plan.has(t)) plan.set(t, new Set()); plan.get(t)!.add(id); }
    }
    const times = [...plan.keys()].sort((a, b) => a - b);
    let moved = 0;
    for (const t of times) moved += this.step(t, plan.get(t)!);
    return times.length;
  }

  private groups(): EntityId[][] {
    const ids = [...this.sites.keys()].sort(), parent = new Map(ids.map(id => [id, id]));
    const find = (x: EntityId): EntityId => { while (parent.get(x) !== x) x = parent.get(x)!; return x; };
    for (const s of this.sites.values()) for (const l of s.links.length ? s.links : ids) if (parent.has(l)) parent.set(find(s.siteId), find(l));
    const out = new Map<EntityId, EntityId[]>();
    for (const id of ids) { const k = find(id); if (!out.has(k)) out.set(k, []); out.get(k)!.push(id); }
    return [...out.values()];
  }

  private lastMidnight(): SimulationTime {
    const d = this.world.getCurrentDate();
    return this.world.getTime() - (d.getUTCHours() * TIME.HOUR + d.getUTCMinutes() * TIME.MINUTE + d.getUTCSeconds());
  }

  private step(now: SimulationTime, scope: ReadonlySet<EntityId>): number {
    const date = new Date(this.world.getCurrentDate().getTime() + (now - this.world.getTime()) * 1000), biology = this.biology();
    const season = getSeason(date.getUTCMonth() + 1);
    const sites = [...this.sites.values()].filter(s => scope.has(s.siteId) && this.world.entities.get(s.siteId)?.status === EntityStatus.ACTIVE);
    const species = [...new Set([...this.populations.values()].map(p => p.speciesId))].sort();
    let moved = 0;
    for (const sp of species) {
      const t = TUNING.get(sp)!, profile = biology.getProfile(sp)!, r = profile.reproduction;
      const cap = new Map(sites.map(s => [s.siteId, this.capacity(s.siteId, sp, date)]));
      const disturbed = new Set(sites.filter(s => this.isDisturbed(s.siteId, now)).map(s => s.siteId));

      // Movement first, all sites planned from the same morning.
      const plans: { from: EntityId; out: number; reason: Movement["reason"] }[] = [];
      for (const s of sites) {
        const p = this.populations.get(this.key(s.siteId, sp)), n = p ? p.adults + p.young : 0, k = cap.get(s.siteId)!;
        if (n < EXTINCT) continue;
        const plan = disturbed.has(s.siteId) ? { out: n * 0.5, reason: "disturbance" as const } : k === 0 ? { out: n * 0.5, reason: "season" as const } : n > k ? { out: (n - k) * 0.25, reason: "food" as const } : null;
        if (plan && plan.out >= EXTINCT) plans.push({ from: s.siteId, ...plan });
      }
      const incoming = new Map<EntityId, number>();
      for (const plan of plans) {
        const from = this.sites.get(plan.from)!;
        const room = sites.filter(d => d.siteId !== plan.from && (from.links.length === 0 || from.links.includes(d.siteId)) && !disturbed.has(d.siteId) && this.livesThere(d.siteId, sp))
          .map(d => ({ id: d.siteId, room: cap.get(d.siteId)! - this.total(d.siteId, sp) - (incoming.get(d.siteId) ?? 0) })).filter(d => d.room > 0);
        const totalRoom = room.reduce((a, d) => a + d.room, 0);
        if (totalRoom <= 0) continue;
        const out = Math.min(plan.out, totalRoom), src = this.populations.get(this.key(plan.from, sp))!, n = src.adults + src.young;
        for (const d of room) {
          const animals = out * d.room / totalRoom;
          if (animals <= 0) continue;
          const share = animals / n;
          this.shift(plan.from, d.id, sp, src.adults * share, src.young * share);
          incoming.set(d.id, (incoming.get(d.id) ?? 0) + animals);
          this.movementLog.push({ at: now, speciesId: sp, from: plan.from, to: d.id, animals: r3(animals), reason: plan.reason });
          moved++;
        }
      }

      // Then births, deaths and growing up at each site.
      for (const s of sites) {
        const p = this.populations.get(this.key(s.siteId, sp));
        if (!p) continue;
        const k = cap.get(s.siteId)!, w = this.weather(s.siteId, date), n = p.adults + p.young, env = this.environment(s.siteId);
        const room = k > 0 ? clamp01(1 - n / k) : 0;
        const breeding = r.breedingSeasons.includes(season);
        const births = breeding ? p.adults * ((r.offspring[0] + r.offspring[1]) / 4) / (91 * r.breedingSeasons.length) * room : 0;
        const base = 1 / (r.lifespanYears * 365);
        const ageAdults = p.adults * base, ageYoung = p.young * Math.min(1, base * t.youngMortalityFactor);
        const storm = w.storm ? p.young * t.stormYoungMortality : 0;
        const severity = biology.stressors(sp, { temperatureC: w.temperatureC, salinity: env.salinity })[0]?.severity ?? 0;
        const weatherRate = severity >= 50 ? 0.01 * severity / 50 : 0;
        let adults = Math.max(0, p.adults - ageAdults - p.adults * weatherRate);
        let young = Math.max(0, p.young - ageYoung - storm - p.young * weatherRate);
        const starveRate = n > k ? 0.05 * (n - k) / Math.max(n, 1e-9) : 0;
        const starvedA = adults * starveRate, starvedY = young * starveRate;
        adults -= starvedA; young -= starvedY;
        const matured = young / r.maturityDays;
        adults += matured; young = young - matured + births;
        let dwindled = 0;
        if (adults + young < EXTINCT) { dwindled = adults + young; adults = 0; young = 0; }
        const d = p.totals.deaths;
        this.populations.set(this.key(s.siteId, sp), { ...p, adults: r3(adults), young: r3(young), totals: { ...p.totals, births: r3(p.totals.births + births), matured: r3(p.totals.matured + matured),
          deaths: { age: r3(d.age + ageAdults + ageYoung + dwindled), storm: r3(d.storm + storm), weather: r3(d.weather + (p.adults + p.young) * weatherRate), starvation: r3(d.starvation + starvedA + starvedY) } } });
      }
    }
    for (const id of scope) this.stepped.set(id, now);
    if (date.getUTCDate() === 1) {
      const entries = [...this.populations.values()].filter(p => scope.has(p.siteId)).map(p => this.entry(p, date));
      const same = this.monthlyLog.findIndex(c => c.at === now);
      if (same >= 0) this.monthlyLog[same] = { ...this.monthlyLog[same]!, entries: [...this.monthlyLog[same]!.entries, ...entries] };
      else { this.monthlyLog.push({ at: now, date: date.toISOString().slice(0, 10), season, entries }); this.monthlyLog.sort((a, b) => a.at - b.at); }
    }
    return moved;
  }

  private shift(from: EntityId, to: EntityId, sp: string, adults: number, young: number): void {
    const a = this.populations.get(this.key(from, sp))!, k = this.key(to, sp);
    const b = this.populations.get(k) ?? { siteId: to, speciesId: sp, adults: 0, young: 0, totals: structuredClone(ZERO) };
    this.populations.set(this.key(from, sp), { ...a, adults: r3(a.adults - adults), young: r3(a.young - young), totals: { ...a.totals, emigrated: r3(a.totals.emigrated + adults + young) } });
    this.populations.set(k, { ...b, adults: r3(b.adults + adults), young: r3(b.young + young), totals: { ...b.totals, immigrated: r3(b.totals.immigrated + adults + young) } });
  }

  private entry(p: Population, at?: Date): CensusEntry {
    return { siteId: p.siteId, speciesId: p.speciesId, adults: Math.round(p.adults), young: Math.round(p.young), total: Math.round(p.adults + p.young), capacity: Math.round(this.capacity(p.siteId, p.speciesId, at)) };
  }

  private total(siteId: EntityId, sp: string): number {
    const p = this.populations.get(this.key(siteId, sp));
    return p ? p.adults + p.young : 0;
  }

  private livesThere(siteId: EntityId, speciesId: string): boolean {
    const profileId = this.world.entities.get(siteId)?.habitatProfileId;
    return !!profileId && (this.world.optionalModule("ecology")?.getSpeciesProfile(speciesId)?.habitats.includes(profileId) ?? false) && !!this.biology().getProfile(speciesId);
  }

  private environment(siteId: EntityId) {
    const profileId = this.world.entities.get(siteId)?.habitatProfileId, env = profileId ? this.biology().habitatEnvironment(profileId) : undefined;
    if (!env) throw new Error("No environment is described for that site.");
    return env;
  }

  private timeOf(at: Date): SimulationTime {
    return this.world.getTime() + Math.round((at.getTime() - this.world.getCurrentDate().getTime()) / 1000);
  }

  private key(siteId: EntityId, speciesId: string): string {
    return `${siteId}|${speciesId}`;
  }

  private biology() {
    const b = this.world.optionalModule("biology");
    if (!b) throw new Error("Populations need the biology module.");
    return b;
  }
}
