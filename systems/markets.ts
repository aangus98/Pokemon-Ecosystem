/** Phase II.9.3 — market simulation.
 *
 * Local economies respond to causes and shortages. Everything is
 * deterministic and every change can be traced to a cause.
 *
 * - **Goods** (`data/goods.json`, original design) have a base price, a
 *   spoilage rate, demand per resident and a price elasticity.
 * - **Markets** sit at a settlement, with residents and a labour force. Each
 *   holds stock of each good, owned in lots by producers and merchants.
 * - **Producers** (farms, fisheries, forests, workshops) make one good each day.
 *   How much depends on four things:
 *   - their capacity;
 *   - how fully staffed they are;
 *   - any active disruption (with its cause);
 *   - for workshops, the inputs they can buy from the market.
 *   A producer at a watched habitat (II.7.4) loses half a day's output in a
 *   storm.
 * - **Demand** is residents × daily need × (price / base)^(−elasticity). Sales
 *   are the smaller of demand and stock, taken from each lot in proportion to
 *   its size, and each owner is paid for what sold. Perishable stock spoils.
 * - **Prices** rise when there is a shortage (unmet demand) and fall when stock
 *   piles up beyond two days of demand. With enough on hand, competition pulls
 *   the price toward the cheaper of its normal level and what it would cost to
 *   bring the good in over an open route. A price moves at most −15%/+20% a day
 *   and stays within ¼× to 6× of the base price.
 * - **Trade.** Routes join markets, with transit days, a daily capacity and a
 *   cost per unit. Merchants buy where a good is cheap and ship it where it is
 *   dear when the price gap covers the cost. They ship enough to cover demand
 *   while goods are on the road plus two days, counting what is already in
 *   stock and in transit. The origin keeps a day's demand in reserve. Goods are in transit for the route's days. A disrupted route
 *   carries less, or nothing.
 * - **Employment and wages.**
 *   - Producers pay the market wage each day from their own cash.
 *   - A disruption limits what a crew can do. Producers stand down the
 *     workers it leaves idle and take people back on once it ends.
 *   - A producer that cannot pay lays workers off. One whose takings cover
 *     another wage takes on a worker, if anyone is out of work.
 *   - The market wage rises when unemployment is under 5% and falls when it
 *     is over 15%, but never below half its starting level.
 * - **Causes.** Each day's record for a market and good lists production,
 *   imports, exports, demand, sales, shortage, spoilage and the price change.
 *   It also lists the causes behind them: disruptions, storms, staffing, missing
 *   inputs and blocked routes. `explain` returns that chain.
 * - **Accounts.** Each day's money moves as one balanced transaction in the
 *   II.9.2 books, when accounting is on:
 *   - residents pay owners for what they buy;
 *   - producers pay wages to the local labour force;
 *   - merchants pay origin owners and the transport cost;
 *   - workshops pay for their inputs. */

import goodsData from "../data/goods.json" with { type: "json" };
import { TIME } from "../engine/clock.js";
import type { JsonValue } from "../engine/events.js";
import { EntityType } from "../engine/types.js";
import type { EntityId, LocationId, SimulationTime } from "../engine/types.js";
import type { WorldState } from "../saves/worldstate.js";

const TICK = "markets.day";
export interface Good { readonly id: string; readonly name: string; readonly unit: string; readonly basePrice: number; readonly spoilagePerDay: number; readonly demandPerResidentPerDay: number; readonly elasticity: number }
const GOODS: readonly Good[] = (goodsData as unknown as { goods: Good[] }).goods;
const GOOD = new Map(GOODS.map(g => [g.id, g]));

export type ProducerKind = "farm" | "fishery" | "forest" | "workshop";
export interface Lot { readonly owner: string; readonly quantity: number }
export interface Market {
  readonly id: string; readonly placeId: LocationId; readonly name: string; readonly residents: number; readonly labourForce: number;
  readonly wage: number; readonly baseWage: number; readonly prices: Readonly<Record<string, number>>; readonly stock: Readonly<Record<string, readonly Lot[]>>;
}
export interface Producer {
  readonly id: string; readonly marketId: string; readonly name: string; readonly kind: ProducerKind; readonly good: string;
  readonly capacityPerDay: number; readonly workersNeeded: number; readonly workers: number; readonly cash: number;
  readonly inputs: Readonly<Record<string, number>>; readonly siteId: EntityId | null; readonly lastTakings: number;
  /** When the enterprise closed (II.10.3); a closed producer makes and employs nothing. */
  readonly closedAt?: SimulationTime;
}
export interface Route { readonly id: string; readonly name: string; readonly a: string; readonly b: string; readonly days: number; readonly capacityPerDay: number; readonly costPerUnit: number }
export interface Disruption {
  readonly id: string; readonly target: { readonly producer?: string; readonly route?: string; readonly place?: LocationId; readonly kind?: ProducerKind };
  readonly factor: number; readonly from: SimulationTime; readonly until: SimulationTime; readonly cause: string;
}
export interface Shipment { readonly routeId: string; readonly from: string; readonly to: string; readonly good: string; readonly quantity: number; readonly departedAt: SimulationTime; readonly arrivesAt: SimulationTime; readonly owner: string }
export interface DayRecord {
  readonly at: SimulationTime; readonly marketId: string; readonly good: string;
  readonly produced: number; readonly imported: number; readonly exported: number; readonly demand: number; readonly sold: number; readonly shortage: number; readonly spoiled: number;
  readonly stock: number; readonly price: number; readonly previousPrice: number; readonly causes: readonly string[];
}
export interface LabourRecord { readonly at: SimulationTime; readonly marketId: string; readonly labourForce: number; readonly employed: number; readonly unemployed: number; readonly wage: number; readonly changes: readonly string[] }
export interface MarketsSnapshot {
  readonly markets: Market[]; readonly producers: Producer[]; readonly routes: Route[]; readonly disruptions: Disruption[];
  readonly shipments: Shipment[]; readonly records: DayRecord[]; readonly labour: LabourRecord[];
  /** The midnight each market was last simulated to (II.9.6). */
  readonly stepped?: Readonly<Record<string, SimulationTime>>;
}

type MarketsWorld = Pick<WorldState, "entities" | "events" | "getTime" | "getCurrentDate" | "optionalModule">;

const slug = (v: unknown): v is string => typeof v === "string" && /^[a-z][a-z0-9-]{1,63}$/.test(v);
const r2 = (x: number) => Math.round(x * 100) / 100;
const total = (lots: readonly Lot[] = []) => lots.reduce((s, l) => s + l.quantity, 0);
const KEEP_DAYS = 120;

export class MarketsSystem {
  private markets = new Map<string, Market>();
  private producers = new Map<string, Producer>();
  private routes = new Map<string, Route>();
  private disruptions: Disruption[] = [];
  private shipments: Shipment[] = [];
  private records: DayRecord[] = [];
  private labour: LabourRecord[] = [];

  private stepped = new Map<string, SimulationTime>();

  constructor(private readonly world: MarketsWorld) {
    world.events.registerHandler(TICK, { routine: true, execute: (_e, report) => report(this.day()) });
  }

  goods(): Good[] { return structuredClone([...GOODS]); }

  openMarket(o: { id: string; placeId: LocationId; residents: number; labourForce: number; wage: number; stock?: Readonly<Record<string, number>> }): Market {
    if (!slug(o.id) || this.markets.has(o.id)) throw new Error("A market needs a new lowercase ID.");
    const place = this.world.entities.get(o.placeId);
    if (place?.type !== EntityType.LOCATION) throw new Error("A market sits at a place.");
    for (const n of [o.residents, o.labourForce, o.wage]) if (!Number.isSafeInteger(n) || n < 0) throw new Error("Residents, labour force and wage are whole, non-negative numbers.");
    const stock: Record<string, Lot[]> = {};
    for (const [g, q] of Object.entries(o.stock ?? {})) { this.good(g); if (q > 0) stock[g] = [{ owner: `world:stores:${o.id}`, quantity: q }]; }
    const m: Market = { id: o.id, placeId: o.placeId, name: place.name, residents: o.residents, labourForce: o.labourForce, wage: o.wage, baseWage: o.wage,
      prices: Object.fromEntries(GOODS.map(g => [g.id, g.basePrice])), stock };
    this.markets.set(o.id, m);
    this.stepped.set(o.id, this.lastMidnight());
    this.schedule();
    return structuredClone(m);
  }

  addProducer(o: { id: string; marketId: string; name: string; kind: ProducerKind; good: string; capacityPerDay: number; workersNeeded: number; workers?: number; capital: number; inputs?: Readonly<Record<string, number>>; siteId?: EntityId }): Producer {
    const m = this.market(o.marketId);
    if (!slug(o.id) || this.producers.has(o.id)) throw new Error("A producer needs a new lowercase ID.");
    this.good(o.good);
    for (const g of Object.keys(o.inputs ?? {})) this.good(g);
    if (o.kind !== "workshop" && Object.keys(o.inputs ?? {}).length) throw new Error("Only a workshop uses inputs.");
    if (!(o.capacityPerDay > 0) || !Number.isSafeInteger(o.workersNeeded) || o.workersNeeded < 1 || !Number.isSafeInteger(o.capital) || o.capital < 0) throw new Error("A producer needs capacity, a crew size and capital.");
    const workers = Math.min(o.workers ?? o.workersNeeded, o.workersNeeded);
    if (this.employed(m.id) + workers > m.labourForce) throw new Error("Not enough people in the labour force.");
    const p: Producer = { id: o.id, marketId: o.marketId, name: o.name, kind: o.kind, good: o.good, capacityPerDay: o.capacityPerDay, workersNeeded: o.workersNeeded,
      workers, cash: o.capital, inputs: { ...(o.inputs ?? {}) }, siteId: o.siteId ?? null, lastTakings: 0 };
    this.producers.set(p.id, p);
    if (o.capital > 0) this.post([[`business:${p.id}`, o.capital], ["world:issuance", -o.capital]], `Opening capital: ${o.name}`);
    return structuredClone(p);
  }

  connect(o: { id: string; name: string; a: string; b: string; days: number; capacityPerDay: number; costPerUnit: number }): Route {
    this.market(o.a); this.market(o.b);
    if (!slug(o.id) || this.routes.has(o.id) || o.a === o.b) throw new Error("A route needs a new lowercase ID and two different markets.");
    if (!Number.isSafeInteger(o.days) || o.days < 1 || !(o.capacityPerDay > 0) || !(o.costPerUnit >= 0)) throw new Error("A route needs transit days, a capacity and a cost.");
    const r: Route = { ...o };
    this.routes.set(r.id, r);
    return { ...r };
  }

  /** Damage or close something for a while, with its cause. */
  disrupt(o: { id: string; target: Disruption["target"]; factor: number; from?: SimulationTime; until: SimulationTime; cause: string }): Disruption {
    if (!slug(o.id) || this.disruptions.some(d => d.id === o.id)) throw new Error("A disruption needs a new lowercase ID.");
    if (!(o.factor >= 0 && o.factor < 1) || !o.cause.trim()) throw new Error("A disruption reduces something (factor 0 to below 1) and has a cause.");
    const t = o.target;
    if (!t.producer && !t.route && !t.place) throw new Error("A disruption targets a producer, a route or a place.");
    if (t.producer) this.producer(t.producer);
    if (t.route && !this.routes.has(t.route)) throw new Error("Unknown route.");
    const d: Disruption = { ...o, from: o.from ?? this.world.getTime() };
    if (d.until <= d.from) throw new Error("A disruption ends after it starts.");
    this.disruptions.push(d);
    return structuredClone(d);
  }

  setResidents(marketId: string, residents: number): Market {
    if (!Number.isSafeInteger(residents) || residents < 0) throw new Error("Residents is a whole number.");
    return this.setMarket(marketId, { residents });
  }

  /** Low level, for systems that post their own balanced entry (II.9.4 finance). */
  adjustCash(producerId: string, delta: number): void {
    const p = this.producers.get(producerId);
    if (!p) throw new Error("Unknown producer.");
    if (!Number.isSafeInteger(delta) || p.cash + delta < 0) throw new Error(`${p.name} does not have the cash.`);
    this.producers.set(p.id, { ...p, cash: p.cash + delta });
  }

  // ------------------------------------------------------------------- reads
  market(id: string): Market { const m = this.markets.get(id); if (!m) throw new Error("Unknown market."); return structuredClone(m); }
  producer(id: string): Producer { const p = this.producers.get(id); if (!p) throw new Error("Unknown producer."); return structuredClone(p); }
  price(marketId: string, good: string): number { return this.market(marketId).prices[this.good(good).id]!; }
  stockOf(marketId: string, good: string): number { return total(this.market(marketId).stock[good]); }
  inTransit(): Shipment[] { return structuredClone(this.shipments); }
  history(marketId: string, good: string): DayRecord[] { return structuredClone(this.records.filter(r => r.marketId === marketId && r.good === good)); }
  employment(marketId: string): LabourRecord | undefined { return structuredClone(this.labour.filter(l => l.marketId === marketId).at(-1)); }
  employmentHistory(marketId: string): LabourRecord[] { return structuredClone(this.labour.filter(l => l.marketId === marketId)); }
  /** The latest record for a good in a market, with the causes behind it. */
  explain(marketId: string, good: string): DayRecord | undefined { return this.history(marketId, good).at(-1); }

  isEmpty(): boolean { return this.markets.size === 0; }
  exportSnapshot(): MarketsSnapshot {
    return structuredClone({ markets: [...this.markets.values()], producers: [...this.producers.values()], routes: [...this.routes.values()],
      disruptions: this.disruptions, shipments: this.shipments, records: this.records, labour: this.labour, stepped: Object.fromEntries(this.stepped) });
  }
  restore(snapshot: unknown): void {
    const s = snapshot as MarketsSnapshot;
    const keys = ["markets", "producers", "routes", "disruptions", "shipments", "records", "labour"] as const;
    if (!s || keys.some(k => !Array.isArray(s[k]))) throw new Error("Invalid markets snapshot.");
    const c = structuredClone(s);
    this.markets = new Map(c.markets.map(x => [x.id, x]));
    this.producers = new Map(c.producers.map(x => [x.id, x]));
    this.routes = new Map(c.routes.map(x => [x.id, x]));
    this.disruptions = c.disruptions; this.shipments = c.shipments; this.records = c.records; this.labour = c.labour;
    this.stepped = new Map(Object.entries(c.stepped ?? {}));
  }

  // ---------------------------------------------------------------- cadence (II.9.6)
  /** Markets joined by routes form a trading bloc, simulated together. A bloc
   *  steps on the finest cadence of the regions it touches; one that is not due
   *  waits and later catches up day by day, with each day dated as it was. */
  private day(): JsonValue {
    return { steps: this.catchUp(this.world.getTime(), false) };
  }

  /** Bring the blocs holding these markets (all, if none named) up to the last midnight. Returns days stepped. */
  sync(marketIds?: readonly string[]): number {
    return this.catchUp(this.lastMidnight(), true, marketIds ? new Set(marketIds) : undefined);
  }

  // ---------------------------------------------------------------- development (II.10.3)
  /** A settlement's population changed: residents and labour force follow. Crews larger than the labour force are cut, largest first. Returns the cuts. */
  setPopulation(marketId: string, residents: number, labourForce: number): string[] {
    const m = this.market(marketId);
    if (![residents, labourForce].every(n => Number.isSafeInteger(n) && n >= 0) || labourForce > residents) throw new Error("Residents and labour force are whole numbers, the labour force no larger.");
    this.setMarket(m.id, { residents, labourForce });
    const cuts: string[] = [];
    let over = this.employed(m.id) - labourForce;
    for (const p of this.sortedProducers().filter(x => x.marketId === m.id && x.workers > 0).sort((a, b) => b.workers - a.workers || a.id.localeCompare(b.id))) {
      if (over <= 0) break;
      const n = Math.min(over, p.workers);
      this.setProducer(p.id, { workers: p.workers - n });
      cuts.push(`${p.name} lost ${n} worker${n === 1 ? "" : "s"}: the town has fewer people.`);
      over -= n;
    }
    return cuts;
  }
  /** An enterprise grows: more capacity and a larger crew, paid for from its own cash. */
  expandProducer(producerId: string, o: { capacity: number; workers: number; cost: number; reason: string }): Producer {
    const p = this.producer(producerId);
    if (p.closedAt !== undefined) throw new Error(`${p.name} has closed.`);
    if (!(o.capacity > 0) || !Number.isSafeInteger(o.workers) || o.workers < 0 || !Number.isSafeInteger(o.cost) || o.cost < 0 || o.cost > p.cash || !o.reason.trim()) throw new Error("Invalid expansion.");
    const next = this.setProducer(p.id, { capacityPerDay: Math.round((p.capacityPerDay + o.capacity) * 100) / 100, workersNeeded: p.workersNeeded + o.workers, cash: p.cash - o.cost });
    if (o.cost > 0) this.post([[`business:${p.id}`, -o.cost], ["world:construction", o.cost]], `Expansion of ${p.name}: ${o.reason}`);
    return structuredClone(next);
  }
  closeProducer(producerId: string, reason: string): Producer {
    const p = this.producer(producerId);
    if (p.closedAt !== undefined) throw new Error(`${p.name} has already closed.`);
    if (!reason.trim()) throw new Error("Give a reason.");
    return structuredClone(this.setProducer(p.id, { closedAt: this.world.getTime(), workers: 0 }));
  }
  producerIds(): string[] { return [...this.producers.keys()].sort(); }

  /** Every market, by ID. */
  marketIds(): string[] { return [...this.markets.keys()].sort(); }
  /** Every route, by ID, with its ends. */
  routeEnds(): { id: string; a: string; b: string; name: string }[] { return [...this.routes.values()].sort((x, y) => x.id.localeCompare(y.id)).map(r => ({ id: r.id, a: r.a, b: r.b, name: r.name })); }

  /** The midnight a market was last simulated to. */
  steppedTo(marketId: string): SimulationTime { this.market(marketId); return this.stepped.get(marketId) ?? this.lastMidnight(); }

  private catchUp(until: SimulationTime, force: boolean, only?: Set<string>): number {
    const regions = this.world.optionalModule("regions"), plan = new Map<SimulationTime, Set<string>>();
    const last = (id: string) => this.stepped.get(id) ?? until - TIME.DAY;
    for (const bloc of this.blocs()) {
      if (only && !bloc.some(id => only.has(id))) continue;
      const every = force ? 1 : Math.min(...bloc.map(id => regions?.cadence("markets", this.markets.get(id)!.placeId) ?? 1));
      const from = Math.min(...bloc.map(last));
      if (until - from < every * TIME.DAY) continue;
      for (let t = from + TIME.DAY; t <= until; t += TIME.DAY) for (const id of bloc) if (last(id) < t) { if (!plan.has(t)) plan.set(t, new Set()); plan.get(t)!.add(id); }
    }
    const times = [...plan.keys()].sort((a, b) => a - b);
    for (const t of times) this.step(t, plan.get(t)!);
    return times.length;
  }

  private blocs(): string[][] {
    const parent = new Map([...this.markets.keys()].map(id => [id, id]));
    const find = (x: string): string => { while (parent.get(x) !== x) x = parent.get(x)!; return x; };
    for (const r of this.routes.values()) parent.set(find(r.a), find(r.b));
    const groups = new Map<string, string[]>();
    for (const id of [...this.markets.keys()].sort()) { const k = find(id); if (!groups.has(k)) groups.set(k, []); groups.get(k)!.push(id); }
    return [...groups.values()];
  }

  private lastMidnight(): SimulationTime {
    const d = this.world.getCurrentDate();
    return this.world.getTime() - (d.getUTCHours() * TIME.HOUR + d.getUTCMinutes() * TIME.MINUTE + d.getUTCSeconds());
  }
  private dateAt(t: SimulationTime): Date { return new Date(this.world.getCurrentDate().getTime() + (t - this.world.getTime()) * 1000); }

  // ---------------------------------------------------------------- one market day
  private step(now: SimulationTime, scope: ReadonlySet<string>): void {
    const money = new Map<string, number>();
    const pay = (from: string, to: string, value: number) => {
      const v = Math.round(value);
      if (v <= 0 || from === to) return;
      money.set(from, (money.get(from) ?? 0) - v); money.set(to, (money.get(to) ?? 0) + v);
      if (from.startsWith("business:")) this.addCash(from.slice(9), -v);
      if (to.startsWith("business:")) this.addCash(to.slice(9), v);
    };
    const tally = new Map<string, { produced: number; imported: number; exported: number; causes: string[] }>();
    const t = (m: string, g: string) => { const k = `${m}|${g}`; if (!tally.has(k)) tally.set(k, { produced: 0, imported: 0, exported: 0, causes: [] }); return tally.get(k)!; };
    const takings = new Map<string, number>(), workable = new Map<string, { factor: number; cause: string }>();

    // 1. Arrivals.
    this.shipments = this.shipments.filter(s => {
      if (s.arrivesAt > now || !scope.has(s.to)) return true;
      this.addLot(s.to, s.good, { owner: s.owner, quantity: s.quantity });
      t(s.to, s.good).imported += s.quantity;
      return false;
    });

    // 2. Production.
    for (const p of this.sortedProducers().filter(x => scope.has(x.marketId) && x.closedAt === undefined)) {
      const m = this.markets.get(p.marketId)!, row = t(m.id, p.good);
      let factor = 1;
      for (const d of this.activeFor(p, now)) { factor *= d.factor; row.causes.push(`${d.cause}: ${p.name} at ${Math.round(d.factor * 100)}%.`); }
      const storm = this.storm(p, now);
      if (storm) { factor *= 0.5; row.causes.push(`Storm at ${this.world.entities.get(p.siteId!)?.name}: ${p.name} at 50%.`); }
      const trouble = this.habitatTrouble(p, now);
      if (trouble) { factor *= 0.5; row.causes.push(`${this.world.entities.get(p.siteId!)?.name} disturbed (${trouble}): ${p.name} at 50%.`); }
      const staffing = p.workers / p.workersNeeded;
      if (staffing < factor) row.causes.push(`${p.name} short-staffed: ${p.workers} of ${p.workersNeeded} workers.`);
      if (factor < 1) workable.set(p.id, { factor, cause: this.activeFor(p, now)[0]?.cause ?? trouble ?? "Storm" });
      // A disruption limits what the crew can do; staff beyond that are idle.
      let units = p.capacityPerDay * Math.min(staffing, factor);
      const tech = this.technology(p, m.placeId);
      if (tech && units > 0) { units *= tech.factor; row.causes.push(`${tech.because}: ${p.name} at ${Math.round(tech.factor * 100)}%.`); }
      for (const [g, per] of Object.entries(p.inputs)) {
        const available = total(m.stock[g]);
        if (available < units * per) { units = available / per; row.causes.push(`${p.name} short of ${GOOD.get(g)!.name.toLowerCase()}: ${Math.floor(available)} available.`); }
      }
      const unitCost = Object.entries(p.inputs).reduce((s, [g, per]) => s + per * m.prices[g]!, 0);
      if (unitCost > 0 && units * unitCost > this.producers.get(p.id)!.cash) {
        units = Math.max(0, this.producers.get(p.id)!.cash / unitCost);
        row.causes.push(`${p.name} could not afford its inputs.`);
      }
      units = Math.floor(units);
      for (const [g, per] of Object.entries(p.inputs)) {
        const sold = this.take(m.id, g, units * per);
        for (const [owner, q] of sold) pay(`business:${p.id}`, owner, q * m.prices[g]!);
      }
      if (units > 0) { this.addLot(m.id, p.good, { owner: `business:${p.id}`, quantity: units }); row.produced += units; }
    }

    // 3. Trade, from what was on hand this morning.
    for (const r of [...this.routes.values()].filter(x => scope.has(x.a) && scope.has(x.b)).sort((a, b) => a.id.localeCompare(b.id))) {
      let factor = 1;
      const blocked: string[] = [];
      for (const d of this.disruptions) if (d.target.route === r.id && d.from <= now && now < d.until) { factor *= d.factor; blocked.push(`${d.cause}: ${r.name} ${d.factor === 0 ? "closed" : `at ${Math.round(d.factor * 100)}%`}.`); }
      let capacity = Math.floor(r.capacityPerDay * factor);
      for (const g of GOODS) for (const [from, to] of [[r.a, r.b], [r.b, r.a]] as const) {
        const A = this.markets.get(from)!, B = this.markets.get(to)!, gap = B.prices[g.id]! - A.prices[g.id]!;
        if (gap <= r.costPerUnit) continue;
        const ban = this.rule(A.placeId, "export-ban", g.id);
        if (ban) { const why = `Export ban on ${g.name.toLowerCase()} from ${A.name} (${ban}).`; for (const k of [from, to]) if (!t(k, g.id).causes.includes(why)) t(k, g.id).causes.push(why); continue; }
        if (blocked.length) { for (const why of blocked) if (!t(to, g.id).causes.includes(why)) t(to, g.id).causes.push(why); }
        const reserve = Math.ceil(this.demand(A, g)), surplus = Math.floor(total(A.stock[g.id]) - reserve);
        const coming = this.shipments.filter(s => s.to === to && s.good === g.id).reduce((s, x) => s + x.quantity, 0);
        // Enough to cover demand while goods are on the road, plus two days in hand.
        const want = Math.max(0, Math.ceil((r.days + 2) * this.demand(B, g) - total(B.stock[g.id]) - coming));
        const q = Math.max(0, Math.min(capacity, surplus, want));
        if (q <= 0) continue;
        capacity -= q;
        const owner = `business:route-${r.id}`;
        for (const [o, n] of this.take(from, g.id, q)) pay(owner, o, n * A.prices[g.id]!);
        pay(owner, "world:transport", q * r.costPerUnit);
        this.shipments.push({ routeId: r.id, from, to, good: g.id, quantity: q, departedAt: now, arrivesAt: now + r.days * TIME.DAY, owner });
        t(from, g.id).exported += q;
      }
    }

    // 4. Sales, spoilage and prices.
    const inScope = [...this.markets.values()].filter(x => scope.has(x.id)).sort((a, b) => a.id.localeCompare(b.id));
    for (const m of inScope) {
      const prices: Record<string, number> = { ...m.prices };
      for (const g of GOODS) {
        const row = t(m.id, g.id), market = this.markets.get(m.id)!;
        const demand = Math.round(this.demand(market, g)), onHand = total(market.stock[g.id]), sold = Math.min(demand, Math.floor(onHand));
        for (const [owner, q] of this.take(m.id, g.id, sold)) {
          pay(`world:residents:${m.id}`, owner, q * prices[g.id]!);
          if (owner.startsWith("business:")) takings.set(owner, (takings.get(owner) ?? 0) + q * prices[g.id]!);
        }
        const spoiled = Math.floor(total(this.markets.get(m.id)!.stock[g.id]) * g.spoilagePerDay * (this.world.optionalModule("development")?.modifier("spoilage", m.placeId).factor ?? 1));
        this.take(m.id, g.id, spoiled);
        const left = total(this.markets.get(m.id)!.stock[g.id]), shortage = demand - sold, before = prices[g.id]!;
        const target = 2 * demand;
        let pressure = demand > 0 && shortage > 0 ? shortage / demand : target > 0 && left > target ? -Math.min(1, (left - target) / target) * 0.75 : 0;
        if (demand === 0 && left > 0) pressure = -0.75;
        let next = before * Math.min(1.2, Math.max(0.85, 1 + 0.2 * pressure));
        // With enough on hand, competition pulls the price toward the cheaper of normal and landed cost.
        const reference = Math.min(g.basePrice, this.landed(m.id, g.id, now) ?? Infinity);
        if (shortage === 0 && next > reference) next = Math.max(reference, next - 0.1 * (next - reference));
        prices[g.id] = r2(Math.min(6 * g.basePrice, Math.max(0.25 * g.basePrice, next)));
        const cap = this.cap(m.placeId, g.id);
        if (cap && prices[g.id]! > cap.max) { prices[g.id] = cap.max; row.causes.push(`Price cap of ${cap.max} (${cap.by}).`); }
        if (shortage > 0) row.causes.push(`Shortage: ${shortage} of ${demand} ${g.unit}s wanted went unmet.`);
        else if (pressure < 0) row.causes.push(`Glut: ${left} in stock against ${demand} wanted a day.`);
        if (row.produced || row.imported || row.exported || demand || sold || spoiled || left)
          this.records.push({ at: now, marketId: m.id, good: g.id, produced: row.produced, imported: row.imported, exported: row.exported, demand, sold, shortage, spoiled, stock: left, price: prices[g.id]!, previousPrice: before, causes: row.causes });
      }
      this.setMarket(m.id, { prices });
    }

    // 5. Labour: wages, lay-offs, hiring, and the market wage.
    for (const m of inScope.map(x => this.markets.get(x.id)!)) {
      const changes: string[] = [];
      for (const p of this.sortedProducers().filter(x => x.marketId === m.id && x.closedAt === undefined)) {
        const take = takings.get(`business:${p.id}`) ?? 0;
        let cur = this.producers.get(p.id)!;
        const affordable = m.wage > 0 ? Math.floor(cur.cash / m.wage) : cur.workers;
        if (affordable < cur.workers) { changes.push(`${p.name} laid off ${cur.workers - affordable}: it could not pay wages.`); cur = this.setProducer(p.id, { workers: affordable }); }
        pay(`business:${p.id}`, `world:labour:${m.id}`, cur.workers * m.wage);
        cur = this.producers.get(p.id)!;
        const unemployed = m.labourForce - this.employed(m.id), limit = workable.get(p.id);
        if (limit && limit.factor < 0.9 && cur.workers > Math.ceil(cur.workersNeeded * limit.factor)) {
          const keep = Math.ceil(cur.workersNeeded * limit.factor);
          changes.push(`${p.name} stood down ${cur.workers - keep} workers: ${limit.cause}.`); cur = this.setProducer(p.id, { workers: keep });
        } else if (!limit && cur.workers < cur.workersNeeded && unemployed > 0 && cur.cash >= 5 * cur.workersNeeded * m.wage) {
          const n = Math.min(cur.workersNeeded - cur.workers, unemployed, Math.max(1, Math.ceil(cur.workersNeeded / 4)));
          changes.push(`${p.name} took on ${n} worker${n === 1 ? "" : "s"}.`); cur = this.setProducer(p.id, { workers: cur.workers + n });
        } else if (!limit && cur.workers < cur.workersNeeded && unemployed > 0 && take - cur.workers * m.wage >= m.wage && cur.cash >= 2 * m.wage) {
          changes.push(`${p.name} took on a worker.`); cur = this.setProducer(p.id, { workers: cur.workers + 1 });
        } else if (cur.workers > 0 && take < 0.5 * cur.workers * m.wage && this.producedToday(p, tally) && this.stockOwned(p) > 3 * p.capacityPerDay) {
          changes.push(`${p.name} laid off a worker: its goods are not selling.`); cur = this.setProducer(p.id, { workers: cur.workers - 1 });
        }
        this.setProducer(p.id, { lastTakings: Math.round(take) });
      }
      const employed = this.employed(m.id), unemployed = m.labourForce - employed, rate = m.labourForce ? unemployed / m.labourForce : 0;
      let wage = m.wage;
      // Wages follow what employers can pay (II.10.5). They are bid up only by employers whose
      // takings would pay a full staff at the going wage and who still have jobs to fill. They
      // ease when most of those in work are employed at a loss, and fall when many are out of work.
      const open = this.sortedProducers().filter(x => x.marketId === m.id && x.closedAt === undefined);
      const vacancies = open.filter(x => (x.lastTakings ?? 0) >= x.workersNeeded * m.wage).reduce((n, x) => n + Math.max(0, x.workersNeeded - x.workers), 0);
      const atLoss = open.filter(x => x.workers > 0 && (x.lastTakings ?? 0) < x.workers * m.wage).reduce((n, x) => n + x.workers, 0);
      const floor = Math.ceil(m.baseWage / 2);
      if (rate < 0.05 && m.labourForce && vacancies > 0) { wage = Math.round(m.wage * 101) / 100; changes.push(`Few out of work (${Math.round(rate * 100)}%) and ${vacancies} jobs open: wages rise.`); }
      else if (rate > 0.15) { wage = Math.max(floor, Math.round(m.wage * 99) / 100); changes.push(`${Math.round(rate * 100)}% out of work: wages fall.`); }
      else if (employed > 0 && atLoss > employed / 2 && m.wage > floor) { wage = Math.max(floor, Math.round(m.wage * 99) / 100); changes.push(`Most employers cannot cover their wages: wages ease.`); }
      this.setMarket(m.id, { wage });
      this.labour.push({ at: now, marketId: m.id, labourForce: m.labourForce, employed, unemployed, wage, changes });
    }

    // Keep a rolling window of history.
    const cutoff = now - KEEP_DAYS * TIME.DAY;
    this.records = this.records.filter(r => r.at >= cutoff);
    this.labour = this.labour.filter(r => r.at >= cutoff);
    this.disruptions = this.disruptions.filter(d => d.until > cutoff);
    const lines = [...money].filter(([, v]) => v !== 0).sort(([a], [b]) => a.localeCompare(b));
    if (lines.length >= 2) this.post(lines, `Market day ${this.dateAt(now).toISOString().slice(0, 10)}`);
    for (const id of scope) this.stepped.set(id, now);
  }

  // ---------------------------------------------------------------- internals
  /** The authority behind a rule on a good at a place (II.9.5), or null. */
  private rule(placeId: LocationId, kind: string, good: string): string | null {
    const p = this.world.optionalModule("organizations")?.policiesAt(placeId).find(x => x.kind === kind && (x.value as { good?: string }).good === good);
    return p ? this.world.optionalModule("organizations")!.get(p.organizationId)!.name : null;
  }
  private cap(placeId: LocationId, good: string): { max: number; by: string } | null {
    const orgs = this.world.optionalModule("organizations");
    const caps = orgs?.policiesAt(placeId).filter(x => x.kind === "price-cap" && (x.value as { good?: string }).good === good) ?? [];
    if (!caps.length) return null;
    const tightest = caps.reduce((a, b) => Number((b.value as { max: number }).max) < Number((a.value as { max: number }).max) ? b : a);
    return { max: Number((tightest.value as { max: number }).max), by: orgs!.get(tightest.organizationId)!.name };
  }

  /** The cheapest price at which a good could arrive here over an open route. */
  private landed(marketId: string, good: string, now: SimulationTime): number | null {
    let best: number | null = null;
    for (const r of this.routes.values()) {
      if (r.a !== marketId && r.b !== marketId) continue;
      if (this.disruptions.some(d => d.target.route === r.id && d.from <= now && now < d.until && d.factor === 0)) continue;
      const other = this.markets.get(r.a === marketId ? r.b : r.a)!, cost = other.prices[good]! + r.costPerUnit;
      if (best === null || cost < best) best = cost;
    }
    return best;
  }
  private demand(m: Market, g: Good): number {
    return m.residents * g.demandPerResidentPerDay * Math.pow(m.prices[g.id]! / g.basePrice, -g.elasticity);
  }
  /** Remove quantity from a market's stock, from each lot in proportion; returns what came from each owner. */
  private take(marketId: string, good: string, quantity: number): [string, number][] {
    const m = this.markets.get(marketId)!, lots = m.stock[good] ?? [], have = total(lots);
    if (quantity <= 0 || have <= 0) return [];
    const q = Math.min(quantity, have), out: [string, number][] = [];
    let remaining = q;
    const next = lots.map((l, i) => {
      const share = i === lots.length - 1 ? remaining : Math.min(remaining, Math.round(q * l.quantity / have * 1000) / 1000);
      remaining = r2(remaining - share);
      if (share > 0) out.push([l.owner, share]);
      return { owner: l.owner, quantity: r2(l.quantity - share) };
    }).filter(l => l.quantity > 0.0001);
    this.setMarket(marketId, { stock: { ...m.stock, [good]: next } });
    return out;
  }
  private addLot(marketId: string, good: string, lot: Lot): void {
    const m = this.markets.get(marketId)!, lots = [...(m.stock[good] ?? [])], i = lots.findIndex(l => l.owner === lot.owner);
    if (i >= 0) lots[i] = { owner: lot.owner, quantity: r2(lots[i]!.quantity + lot.quantity) }; else lots.push(lot);
    this.setMarket(marketId, { stock: { ...m.stock, [good]: lots } });
  }
  private activeFor(p: Producer, now: SimulationTime): Disruption[] {
    const place = this.markets.get(p.marketId)!.placeId;
    return this.disruptions.filter(d => d.from <= now && now < d.until && !d.target.route &&
      (d.target.producer === p.id || (!d.target.producer && (d.target.place === place || d.target.place === p.siteId) && (!d.target.kind || d.target.kind === p.kind))));
  }
  private storm(p: Producer, now: SimulationTime): boolean {
    const populations = this.world.optionalModule("populations");
    if (!p.siteId || !populations || p.kind === "workshop") return false;
    try { return populations.weather(p.siteId, this.dateAt(now)).storm; } catch { return false; }
  }
  /** Adopted technology that changes a producer's output (II.10.3). */
  private technology(p: Producer, placeId: LocationId): { factor: number; because: string } | null {
    const effect = p.kind === "farm" ? "farm-output" : p.kind === "fishery" ? "fishery-output" : null, dev = this.world.optionalModule("development");
    if (!effect || !dev) return null;
    const m = dev.modifier(effect, placeId);
    return m.factor === 1 ? null : { factor: m.factor, because: m.because };
  }
  /** What is disturbing the habitat a producer works, if anything (II.9.6). */
  private habitatTrouble(p: Producer, now: SimulationTime): string | null {
    if (!p.siteId || p.kind === "workshop") return null;
    return this.world.optionalModule("populations")?.disturbanceAt(p.siteId, now) ?? null;
  }
  private producedToday(p: Producer, tally: Map<string, { produced: number }>): boolean { return (tally.get(`${p.marketId}|${p.good}`)?.produced ?? 0) > 0; }
  private stockOwned(p: Producer): number { return (this.markets.get(p.marketId)!.stock[p.good] ?? []).filter(l => l.owner === `business:${p.id}`).reduce((s, l) => s + l.quantity, 0); }
  private employed(marketId: string): number { return [...this.producers.values()].filter(p => p.marketId === marketId).reduce((s, p) => s + p.workers, 0); }
  private sortedProducers(): Producer[] { return [...this.producers.values()].sort((a, b) => a.id.localeCompare(b.id)); }
  private addCash(producerOrRoute: string, delta: number): void {
    const p = this.producers.get(producerOrRoute);
    if (p) this.producers.set(p.id, { ...p, cash: p.cash + delta });
  }
  private setMarket(id: string, change: Partial<Market>): Market { const m = { ...this.markets.get(id)!, ...change }; this.markets.set(id, m); return m; }
  private setProducer(id: string, change: Partial<Producer>): Producer { const p = { ...this.producers.get(id)!, ...change }; this.producers.set(id, p); return p; }
  private good(id: string): Good { const g = GOOD.get(id); if (!g) throw new Error(`Unknown good: ${id}.`); return g; }
  private post(lines: [string, number][], memo: string): void {
    this.world.optionalModule("accounting")?.record({ memo, cause: "markets", postings: lines.map(([account, amount]) => ({ account, amount })) });
  }
  private schedule(): void {
    if (this.world.events.getPending().some(x => x.type === TICK)) return;
    const d = this.world.getCurrentDate(), into = d.getUTCHours() * TIME.HOUR + d.getUTCMinutes() * TIME.MINUTE + d.getUTCSeconds();
    this.world.events.schedule({ type: TICK, kind: "recurring", dueAt: this.world.getTime() + TIME.DAY - into, repeatEvery: TIME.DAY, entityIds: [] });
  }
}
