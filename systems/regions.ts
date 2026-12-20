/** Phase II.9.6 — nine-region autonomy.
 *
 * Each of the world's regions runs on its own: its weather, its wild
 * populations, its markets and its institutions advance whether or not the
 * player is there.
 *
 * - **Regions.** A region is a top-level place registered with a climate
 *   profile (`data/climates.json`, original design). The world holds at most
 *   nine.
 * - **Cadences.** Every region has a cadence for each kind of simulation:
 *   weather readings every few hours, and ecology, markets and institutions
 *   every few days. The region the player is in uses the focus cadence (weather
 *   every 6 hours, everything else daily). Remote regions use the remote
 *   cadence (weather daily, the rest weekly), which can be set per region. A
 *   remote region's markets and wild populations are not skipped: they wait,
 *   then catch up day by day, each day dated as it was. The result is the same
 *   as stepping daily. Markets joined by routes, and sites joined by migration,
 *   step together on the finest cadence among them. A region the player enters
 *   is brought up to date at once.
 * - **Weather.** Each day's rain and temperature come from the world seed, the
 *   region and the date, within the climate's monthly ranges. They are the same
 *   however often anyone looks or reloads. The focus region gets a reading for
 *   every few hours, which add up to the day's total; a remote region gets one
 *   reading for the whole day.
 * - **Floods.** When a day's rain reaches the climate's heavy-rain mark, the
 *   region floods. Its farmland produces less for a few days, roads out of it
 *   close, and watched habitats are disturbed. Wildlife moves away, and
 *   producers working those habitats lose output. Every effect names the rain
 *   as its cause, so the path from rain to prices, jobs and policy can be traced.
 * - **Accounts.** Catch-up market days post one balanced transaction each, so
 *   remote regions advance with balanced accounts.
 */
import climateData from "../data/climates.json" with { type: "json" };
import { TIME } from "../engine/clock.js";
import type { JsonValue } from "../engine/events.js";
import { EntityType } from "../engine/types.js";
import type { EntityId, LocationId, SimulationTime } from "../engine/types.js";
import type { WorldState } from "../saves/worldstate.js";

const TICK = "regions.hour";
const MAX_REGIONS = 9;
const KEEP_DAYS = 120;
const HOURS = [1, 2, 3, 4, 6, 8, 12, 24] as const;

export interface Climate {
  readonly id: string; readonly name: string; readonly rainMm: readonly number[]; readonly rainChance: readonly number[];
  readonly heavyRainMm: number; readonly meanC: readonly number[]; readonly spreadC: number;
}
const CLIMATES = new Map((climateData as unknown as { climates: Climate[] }).climates.map(c => [c.id, c]));

export type SimulationKind = "ecology" | "markets" | "institutions";
export interface Cadence { readonly weatherHours: number; readonly ecologyDays: number; readonly marketsDays: number; readonly institutionsDays: number }
export const FOCUS_CADENCE: Cadence = { weatherHours: 6, ecologyDays: 1, marketsDays: 1, institutionsDays: 1 };
export const REMOTE_CADENCE: Cadence = { weatherHours: 24, ecologyDays: 7, marketsDays: 7, institutionsDays: 7 };

export interface Region { readonly id: string; readonly name: string; readonly rootId: LocationId; readonly climate: string; readonly cadence: Cadence }
export interface Reading { readonly at: SimulationTime; readonly regionId: string; readonly hours: number; readonly rainMm: number; readonly temperatureC: number }
export interface DayWeather { readonly date: string; readonly rainMm: number; readonly temperatureC: number; readonly heavy: boolean }
export interface Flood { readonly at: SimulationTime; readonly regionId: string; readonly date: string; readonly rainMm: number; readonly days: number; readonly cause: string; readonly effects: readonly string[] }
export interface RegionStatus {
  readonly id: string; readonly name: string; readonly focus: boolean; readonly cadence: Cadence; readonly lastReading: SimulationTime | null;
  readonly marketsSteppedTo: SimulationTime | null; readonly sitesSteppedTo: SimulationTime | null;
}
export interface RegionsSnapshot { readonly regions: Region[]; readonly readings: Reading[]; readonly floods: Flood[]; readonly focus: string | null; readonly counter: number }

type RegionsWorld = Pick<WorldState, "entities" | "events" | "getTime" | "getCurrentDate" | "optionalModule" | "random" | "getPlayerId">;
const slug = (v: unknown): v is string => typeof v === "string" && /^[a-z][a-z0-9-]{1,63}$/.test(v);
const r1 = (x: number) => Math.round(x * 10) / 10;

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
const unit = (text: string) => (hash(text) % 1_000_003 + 0.5) / 1_000_003;

export class RegionsSystem {
  private regions = new Map<string, Region>();
  private readings: Reading[] = [];
  private floodLog: Flood[] = [];
  private focusId: string | null = null;
  private counter = 0;

  constructor(private readonly world: RegionsWorld) {
    world.events.registerHandler(TICK, { routine: true, execute: (_e, report) => report(this.hour()) });
  }

  // ---------------------------------------------------------------- regions
  /** Register a top-level place as one of the world's regions. */
  register(o: { id: string; rootId: LocationId; climate: string; name?: string; cadence?: Partial<Cadence> }): Region {
    if (!slug(o.id) || this.regions.has(o.id)) throw new Error("A region needs a new lowercase ID.");
    if (this.regions.size >= MAX_REGIONS) throw new Error("The world has nine regions.");
    const root = this.world.entities.get(o.rootId);
    if (root?.type !== EntityType.LOCATION || root.locationId) throw new Error("A region is a top-level place.");
    if ([...this.regions.values()].some(r => r.rootId === o.rootId)) throw new Error(`${root.name} is already a region.`);
    if (!CLIMATES.has(o.climate)) throw new Error(`Unknown climate: ${o.climate}.`);
    const r: Region = { id: o.id, name: o.name ?? root.name, rootId: o.rootId, climate: o.climate, cadence: this.checkCadence({ ...REMOTE_CADENCE, ...o.cadence }) };
    this.regions.set(r.id, r);
    this.schedule();
    return structuredClone(r);
  }
  /** Change a region's remote cadence. */
  setCadence(regionId: string, cadence: Partial<Cadence>): Region {
    const r = this.region(regionId), next = { ...r, cadence: this.checkCadence({ ...r.cadence, ...cadence }) };
    this.regions.set(r.id, next);
    return structuredClone(next);
  }
  get(regionId: string): Region | undefined { const r = this.regions.get(regionId); return r && structuredClone(r); }
  list(): Region[] { return [...this.regions.values()].map(r => structuredClone(r)); }
  climates(): Climate[] { return [...CLIMATES.values()].map(c => structuredClone(c)); }

  /** The region a place or entity is in, if it is registered. */
  regionOf(id: EntityId | LocationId): Region | undefined {
    const seen = new Set<string>();
    let cur = this.world.entities.get(id);
    while (cur?.locationId && !seen.has(cur.id)) { seen.add(cur.id); cur = this.world.entities.get(cur.locationId); }
    const r = cur && [...this.regions.values()].find(x => x.rootId === cur!.id);
    return r && structuredClone(r);
  }
  /** The region the player is in. */
  focus(): Region | undefined { const p = this.world.getPlayerId(); return p ? this.regionOf(p) : undefined; }

  /** The cadence that applies to a region now: the focus cadence where the player is. */
  cadenceOf(regionId: string): Cadence {
    const r = this.region(regionId);
    if (this.focus()?.id !== r.id) return structuredClone(r.cadence);
    return { weatherHours: Math.min(FOCUS_CADENCE.weatherHours, r.cadence.weatherHours), ecologyDays: 1, marketsDays: 1, institutionsDays: 1 };
  }
  /** Days between steps of a kind of simulation at a place. Places outside any registered region step daily. */
  cadence(kind: SimulationKind, placeId: EntityId | LocationId): number {
    const r = this.regionOf(placeId);
    if (!r) return 1;
    const c = this.cadenceOf(r.id);
    return kind === "ecology" ? c.ecologyDays : kind === "markets" ? c.marketsDays : c.institutionsDays;
  }

  /** Bring a region's markets and wild populations up to the last midnight. Returns days stepped. */
  sync(regionId: string): number {
    this.region(regionId);
    let days = 0;
    const markets = this.world.optionalModule("markets"), populations = this.world.optionalModule("populations");
    if (markets) { const ids = this.marketsIn(regionId); if (ids.length) days += markets.sync(ids); }
    if (populations) { const ids = populations.watched().filter(s => this.regionOf(s)?.id === regionId); if (ids.length) days += populations.sync(ids); }
    return days;
  }

  status(): RegionStatus[] {
    const markets = this.world.optionalModule("markets"), populations = this.world.optionalModule("populations"), focus = this.focus()?.id;
    return [...this.regions.values()].map(r => {
      const m = markets ? this.marketsIn(r.id).map(id => markets.steppedTo(id)) : [];
      const s = populations ? populations.watched().filter(x => this.regionOf(x)?.id === r.id).map(x => populations.steppedTo(x)) : [];
      return { id: r.id, name: r.name, focus: r.id === focus, cadence: this.cadenceOf(r.id), lastReading: this.readings.filter(x => x.regionId === r.id).at(-1)?.at ?? null,
        marketsSteppedTo: m.length ? Math.min(...m) : null, sitesSteppedTo: s.length ? Math.min(...s) : null };
    });
  }

  // ---------------------------------------------------------------- weather
  /** A day's weather in a region, fixed by the world seed, the region and the date. */
  dayWeather(regionId: string, date: Date | string): DayWeather {
    const r = this.region(regionId), c = CLIMATES.get(r.climate)!, d = typeof date === "string" ? new Date(`${date}T00:00:00Z`) : date;
    const iso = d.toISOString().slice(0, 10), month = d.getUTCMonth(), seed = `${this.world.random.getSeed()}|${r.id}|${iso}`;
    const days = new Date(Date.UTC(d.getUTCFullYear(), month + 1, 0)).getUTCDate(), chance = c.rainChance[month]!;
    const rainMm = unit(`${seed}|wet`) < chance ? r1(-Math.log(1 - unit(`${seed}|amount`)) * c.rainMm[month]! / (days * chance)) : 0;
    const temperatureC = r1(c.meanC[month]! + (unit(`${seed}|temp`) * 2 - 1) * c.spreadC - Math.min(3, rainMm / 20));
    return { date: iso, rainMm, temperatureC, heavy: rainMm >= c.heavyRainMm };
  }
  /** The days ahead, for planning; the same days will happen. */
  outlook(regionId: string, days: number): DayWeather[] {
    if (!Number.isSafeInteger(days) || days < 1 || days > 366) throw new Error("An outlook covers 1 to 366 days.");
    const start = this.world.getCurrentDate();
    return Array.from({ length: days }, (_, i) => this.dayWeather(regionId, new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate() + i))));
  }
  /** Readings taken in a region, oldest first. */
  weather(regionId: string, o: { since?: SimulationTime } = {}): Reading[] {
    this.region(regionId);
    return structuredClone(this.readings.filter(x => x.regionId === regionId && (o.since === undefined || x.at >= o.since)));
  }
  floods(regionId?: string): Flood[] { return structuredClone(this.floodLog.filter(f => !regionId || f.regionId === regionId)); }

  // ---------------------------------------------------------------- persistence
  isEmpty(): boolean { return !this.regions.size; }
  exportSnapshot(): RegionsSnapshot {
    return structuredClone({ regions: [...this.regions.values()], readings: this.readings, floods: this.floodLog, focus: this.focusId, counter: this.counter });
  }
  restore(snapshot: unknown): void {
    const s = snapshot as RegionsSnapshot;
    if (!s || !Array.isArray(s.regions) || !Array.isArray(s.readings) || !Array.isArray(s.floods) || !Number.isSafeInteger(s.counter)) throw new Error("Invalid regions snapshot.");
    for (const r of s.regions) if (!slug(r.id) || !CLIMATES.has(r.climate) || this.world.entities.get(r.rootId)?.type !== EntityType.LOCATION) throw new Error("Invalid saved region.");
    const c = structuredClone(s);
    this.regions = new Map(c.regions.map(r => [r.id, r])); this.readings = c.readings; this.floodLog = c.floods; this.focusId = c.focus ?? null; this.counter = c.counter;
  }

  // ---------------------------------------------------------------- the hourly round
  private hour(): JsonValue {
    const now = this.world.getTime(), date = this.world.getCurrentDate(), h = date.getUTCHours();
    // A region the player has just entered is brought up to date.
    const focus = this.focus()?.id ?? null;
    let synced = 0;
    if (focus !== this.focusId) { this.focusId = focus; if (focus) synced = this.sync(focus); }
    let readings = 0;
    for (const r of [...this.regions.values()].sort((a, b) => a.id.localeCompare(b.id))) {
      const every = this.cadenceOf(r.id).weatherHours;
      if (h % every !== 0) continue;
      const day = this.dayWeather(r.id, date), share = this.share(r.id, day.date, h, every);
      const reading: Reading = { at: now, regionId: r.id, hours: every, rainMm: r1(day.rainMm * share), temperatureC: day.temperatureC };
      this.readings.push(reading);
      readings++;
      // Rain so far today, as read: the flood comes when it crosses the mark.
      const midnight = now - h * TIME.HOUR, fallen = this.readings.filter(x => x.regionId === r.id && x.at >= midnight).reduce((s, x) => s + x.rainMm, 0);
      if (day.heavy && fallen + 1e-9 >= Math.min(day.rainMm, CLIMATES.get(r.climate)!.heavyRainMm) && !this.floodLog.some(f => f.regionId === r.id && f.date === day.date))
        this.flood(r, day);
    }
    const cutoff = now - KEEP_DAYS * TIME.DAY;
    this.readings = this.readings.filter(x => x.at >= cutoff);
    return { readings, synced };
  }

  /** The share of a day's rain that falls in the block of hours starting at `hour`. */
  private share(regionId: string, iso: string, hour: number, hours: number): number {
    const w = Array.from({ length: 24 }, (_, i) => unit(`${this.world.random.getSeed()}|${regionId}|${iso}|h${i}`) ** 3);
    const total = w.reduce((a, b) => a + b, 0);
    return w.slice(hour, hour + hours).reduce((a, b) => a + b, 0) / total;
  }

  private flood(r: Region, day: DayWeather): void {
    const now = this.world.getTime();
    let days = Math.max(1, Math.min(14, Math.ceil(day.rainMm / 8))), roadDays = Math.max(1, Math.ceil(days / 2));
    let factor = Math.max(0.2, Math.round((1 - day.rainMm / 80) * 100) / 100), damping: string | null = null;
    // Flood works (II.10.3) soften the blow where they are in use.
    const works = this.world.optionalModule("development")?.modifier("flood-damage", r.rootId);
    if (works && works.factor < 1) {
      factor = Math.round((1 - (1 - factor) * works.factor) * 100) / 100;
      days = Math.max(1, Math.round(days * works.factor)); roadDays = Math.max(1, Math.round(roadDays * works.factor));
      damping = works.because;
    }
    const cause = `Heavy rain in ${r.name} (${day.rainMm} mm)`, effects: string[] = [];
    const markets = this.world.optionalModule("markets"), populations = this.world.optionalModule("populations");
    if (markets) {
      const here = this.marketsIn(r.id);
      for (const id of here) {
        const m = markets.market(id);
        markets.disrupt({ id: `flood-${++this.counter}`, target: { place: m.placeId, kind: "farm" }, factor, until: now + days * TIME.DAY, cause: `${cause} flooded farmland` });
        effects.push(`Farmland at ${m.name} at ${Math.round(factor * 100)}% for ${days} day${days === 1 ? "" : "s"}.`);
      }
      for (const route of markets.routeEnds().filter(x => here.includes(x.a) || here.includes(x.b))) {
        markets.disrupt({ id: `flood-${++this.counter}`, target: { route: route.id }, factor: 0, until: now + roadDays * TIME.DAY, cause: `${cause} washed out the road` });
        effects.push(`${route.name} closed for ${roadDays} day${roadDays === 1 ? "" : "s"}.`);
      }
    }
    if (populations) for (const site of populations.watched().filter(s => this.regionOf(s)?.id === r.id)) {
      populations.disturb(site, { from: now, until: now + days * TIME.DAY, kind: `flooding after heavy rain in ${r.name}` });
      effects.push(`${this.world.entities.get(site)?.name ?? site} flooded for ${days} day${days === 1 ? "" : "s"}.`);
    }
    if (damping) effects.push(`Softened by ${damping}.`);
    this.floodLog.push({ at: now, regionId: r.id, date: day.date, rainMm: day.rainMm, days, cause, effects });
  }

  private marketsIn(regionId: string): string[] {
    const markets = this.world.optionalModule("markets");
    return markets ? markets.marketIds().filter(id => this.regionOf(markets.market(id).placeId)?.id === regionId) : [];
  }
  private checkCadence(c: Cadence): Cadence {
    if (!(HOURS as readonly number[]).includes(c.weatherHours)) throw new Error("Weather readings come every 1, 2, 3, 4, 6, 8, 12 or 24 hours.");
    for (const d of [c.ecologyDays, c.marketsDays, c.institutionsDays]) if (!Number.isSafeInteger(d) || d < 1 || d > 28) throw new Error("A cadence is 1 to 28 days.");
    return { weatherHours: c.weatherHours, ecologyDays: c.ecologyDays, marketsDays: c.marketsDays, institutionsDays: c.institutionsDays };
  }
  private region(id: string): Region { const r = this.regions.get(id); if (!r) throw new Error("Unknown region."); return r; }
  private schedule(): void {
    if (this.world.events.getPending().some(x => x.type === TICK)) return;
    const d = this.world.getCurrentDate(), into = d.getUTCMinutes() * TIME.MINUTE + d.getUTCSeconds();
    this.world.events.schedule({ type: TICK, kind: "recurring", dueAt: this.world.getTime() + TIME.HOUR - into, repeatEvery: TIME.HOUR, priority: 2, entityIds: [] });
  }
}
