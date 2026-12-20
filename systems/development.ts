/** Phase II.10.3 — historical development.
 *
 * Over years and decades the world changes, and every change has a cause on
 * record. On the first of each month the development round reviews:
 *
 * - **Settlements.** A registered settlement has a population and housing.
 *   It grows by natural increase. People come when work is plentiful and leave
 *   when it is not, when food is dear or after floods. They cannot settle
 *   beyond the housing; a busy, prosperous town builds more. A settlement with
 *   a market passes its population on to it, so demand and the labour force
 *   follow. It moves through hamlet, village, town and city as it grows.
 * - **Enterprises.** A producer that is fully staffed and holds half a year's
 *   wages expands by a tenth, paid from its own cash. One that cannot cover a
 *   week's wages for three reviews running closes. A market short of a good on
 *   half the days of a month draws a new enterprise to make it.
 * - **Institutional stability.** Each organization is scored 0–100 from its
 *   leadership (held, acting or vacant), its treasury against its wage bill,
 *   and the goals it has met. One in crisis for six reviews running, with no
 *   leader and no money, collapses.
 * - **Science and technology.** Knowledge accumulates in fields
 *   (agriculture, marine, engineering):
 *   - from publications (II.8.4), credited by how well replicated they are, in
 *     the field their study is assigned to;
 *   - from research programmes that organizations fund from their treasuries.
 *
 *   A technology is discovered when its field has enough knowledge and its
 *   prerequisites are known. It is first adopted where the knowledge came
 *   from, spreads along trade routes, and grows fastest where research bodies
 *   are seated. Adopted technology changes the world: farm and fishery output,
 *   spoilage, and flood damage. Each change is shown as a cause wherever it
 *   applies.
 * - **The chronicle** keeps every dated change: growth, building, expansion,
 *   closure, founding, crisis, collapse, discovery and adoption.
 *
 * The values in `data/development.json` are original design. */
import developmentData from "../data/development.json" with { type: "json" };
import { TIME } from "../engine/clock.js";
import type { JsonValue } from "../engine/events.js";
import { EntityType } from "../engine/types.js";
import type { EntityId, LocationId, SimulationTime } from "../engine/types.js";
import type { WorldState } from "../saves/worldstate.js";

const TICK = "development.day";
interface Technology { readonly id: string; readonly name: string; readonly field: string; readonly points: number; readonly requires: readonly string[]; readonly effect: Effect; readonly factor: number }
const DATA = developmentData as unknown as {
  settlementTiers: { id: string; from: number }[];
  growth: Record<"naturalPerYear" | "personsPerHome" | "jobsPullBelowUnemployment" | "jobsPullPerMonth" | "joblessPushAboveUnemployment" | "joblessPushPerMonth" | "dearFoodRatio" | "dearFoodPushPerMonth" | "floodPushPerMonth" | "buildWhenOccupancyAbove" | "buildPerMonth", number>;
  enterprise: Record<"expandWhenCashCoversWeeks" | "expandShare" | "expandCostPerUnit" | "closeWhenCashBelowWeeks" | "closeAfterReviews" | "foundAfterShortageDays" | "foundingCapital", number>;
  stability: { crisisBelow: number; collapseAfterReviews: number };
  fields: string[]; fundingPerPoint: number; publicationPoints: Record<string, number>;
  diffusion: Record<"originSeed" | "elsewhereSeed" | "neighbourBoost" | "rate" | "researchRate" | "adoptedAt", number>;
  technologies: Technology[];
};
const TECH = new Map(DATA.technologies.map(t => [t.id, t]));

export type Effect = "farm-output" | "fishery-output" | "spoilage" | "flood-damage";
export interface SettlementRecord { readonly at: SimulationTime; readonly population: number; readonly homes: number; readonly changes: readonly string[] }
export interface Settlement {
  readonly placeId: LocationId; readonly name: string; readonly population: number; readonly homes: number; readonly marketId: string | null;
  readonly labourShare: number; readonly tier: string; readonly adoption: Readonly<Record<string, number>>; readonly history: readonly SettlementRecord[];
}
export interface Stability { readonly orgId: string; readonly at: SimulationTime; readonly score: number; readonly factors: readonly string[]; readonly crisisReviews: number }
export interface Discovery { readonly technologyId: string; readonly at: SimulationTime; readonly originId: LocationId | null; readonly basis: string }
export interface Programme { readonly id: string; readonly orgId: string; readonly field: string; readonly amount: number; readonly at: SimulationTime }
export interface ChronicleEntry { readonly at: SimulationTime; readonly placeId: LocationId | null; readonly kind: string; readonly text: string }
export interface DevelopmentSnapshot {
  readonly settlements: Settlement[]; readonly knowledge: Record<string, number>; readonly credited: string[]; readonly fieldOf: Record<string, string>;
  readonly programmes: Programme[]; readonly discoveries: Discovery[]; readonly stability: Stability[]; readonly strain: Record<string, number>;
  readonly chronicle: ChronicleEntry[]; readonly counter: number; readonly sources: Record<string, Record<string, number>>;
}

type DevelopmentWorld = Pick<WorldState, "entities" | "events" | "getTime" | "getCurrentDate" | "optionalModule">;
const r4 = (x: number) => Math.round(x * 10_000) / 10_000;

export class DevelopmentSystem {
  private settlements = new Map<LocationId, Settlement>();
  private knowledge: Record<string, number> = Object.fromEntries(DATA.fields.map(f => [f, 0]));
  /** Knowledge by field and by the place it came from, so adoption starts there. */
  private sources: Record<string, Record<string, number>> = {};
  private credited = new Set<string>();
  private fieldOf: Record<string, string> = {};
  private programmes: Programme[] = [];
  private discoveries: Discovery[] = [];
  private stabilityLog: Stability[] = [];
  /** Consecutive reviews: an enterprise short of cash, or a market short of a good. */
  private strain: Record<string, number> = {};
  private log: ChronicleEntry[] = [];
  private counter = 0;

  constructor(private readonly world: DevelopmentWorld) {
    world.events.registerHandler(TICK, { routine: true, execute: (_e, report) => report(this.day()) });
  }

  // ---------------------------------------------------------------- settlements
  settle(placeId: LocationId, o: { population: number; homes?: number; marketId?: string }): Settlement {
    const place = this.world.entities.get(placeId);
    if (place?.type !== EntityType.LOCATION || this.settlements.has(placeId)) throw new Error("A settlement is a place, registered once.");
    if (!Number.isSafeInteger(o.population) || o.population < 0) throw new Error("Population is a whole number.");
    const homes = o.homes ?? Math.ceil(o.population / DATA.growth.personsPerHome * 1.05);
    if (!Number.isSafeInteger(homes) || homes < 0) throw new Error("Homes are a whole number.");
    let labourShare = 0.11;
    if (o.marketId) {
      const m = this.markets().market(o.marketId);
      if (m.placeId !== placeId) throw new Error(`${m.name} is not at ${place.name}.`);
      labourShare = m.residents ? m.labourForce / m.residents : labourShare;
    }
    const s: Settlement = { placeId, name: place.name, population: o.population, homes, marketId: o.marketId ?? null, labourShare, tier: this.tier(o.population), adoption: {}, history: [] };
    this.settlements.set(placeId, s);
    if (s.marketId) this.markets().setPopulation(s.marketId, s.population, Math.round(s.population * labourShare));
    this.schedule();
    return structuredClone(s);
  }
  settlement(placeId: LocationId): Settlement | undefined { const s = this.settlements.get(placeId); return s && structuredClone(s); }

  // ---------------------------------------------------------------- knowledge
  /** Place a study's findings in a field, so its publications count there. */
  assignField(studyId: string, field: string): void {
    this.field(field);
    if (typeof studyId !== "string" || !studyId.trim()) throw new Error("Name the study.");
    this.fieldOf[studyId] = field;
  }
  /** An organization funds a research programme in a field from its treasury. */
  fund(o: { orgId: string; field: string; amount: number; by: EntityId }): Programme {
    this.field(o.field);
    const orgs = this.orgs(), org = orgs.get(o.orgId);
    if (!org) throw new Error("Unknown organization.");
    if (!Number.isSafeInteger(o.amount) || o.amount < DATA.fundingPerPoint) throw new Error(`A programme needs at least ${DATA.fundingPerPoint}.`);
    if (!orgs.powersOf(o.orgId, o.by).includes("spend")) throw new Error(`${this.name(o.by)} cannot spend for ${org.name}.`);
    if (org.treasury < o.amount) throw new Error(`${org.name} cannot cover ${o.amount}.`);
    const id = `programme-${String(++this.counter).padStart(4, "0")}`;
    orgs.adjustTreasury(o.orgId, -o.amount, "world:research", `Research programme ${id} (${o.field})`);
    this.world.optionalModule("accounting")?.record({ memo: `Research programme ${id} (${o.field})`, cause: "research", postings: [{ account: `organization:${o.orgId}`, amount: -o.amount }, { account: "world:research", amount: o.amount }] });
    const p: Programme = { id, orgId: o.orgId, field: o.field, amount: o.amount, at: this.world.getTime() };
    this.programmes.push(p);
    this.credit(o.field, o.amount / DATA.fundingPerPoint, org.seatId);
    this.note(org.seatId, "programme", `${org.name} funded ${id} in ${o.field} (${o.amount}).`);
    this.schedule();
    return structuredClone(p);
  }
  knowledgeIn(field: string): number { this.field(field); return r4(this.knowledge[field] ?? 0); }
  discovered(): Discovery[] { return structuredClone(this.discoveries); }
  isKnown(technologyId: string): boolean { return this.discoveries.some(d => d.technologyId === technologyId); }
  technologies(): Technology[] { return structuredClone(DATA.technologies); }

  /** How adopted technology changes an effect at a place: a factor and the reason, for causes. */
  modifier(effect: Effect, placeId: LocationId): { factor: number; because: string } {
    const s = this.settlementFor(placeId);
    if (!s) return { factor: 1, because: "" };
    let factor = 1;
    const parts: string[] = [];
    for (const t of DATA.technologies.filter(x => x.effect === effect)) {
      const a = s.adoption[t.id] ?? 0;
      if (a <= 0) continue;
      factor *= 1 + (t.factor - 1) * a;
      parts.push(`${t.name.toLowerCase()} ${Math.round(a * 100)}% adopted`);
    }
    return { factor: Math.round(factor * 1000) / 1000, because: parts.length ? `Technology (${parts.join(", ")})` : "" };
  }

  // ---------------------------------------------------------------- stability and the record
  stabilityOf(orgId: string): Stability | undefined { return structuredClone(this.stabilityLog.filter(s => s.orgId === orgId).at(-1)); }
  stabilityHistory(orgId: string): Stability[] { return structuredClone(this.stabilityLog.filter(s => s.orgId === orgId)); }
  chronicle(o: { placeId?: LocationId; kind?: string; since?: SimulationTime } = {}): ChronicleEntry[] {
    return structuredClone(this.log.filter(e => (!o.placeId || e.placeId === o.placeId) && (!o.kind || e.kind === o.kind) && (o.since === undefined || e.at >= o.since)));
  }

  // ---------------------------------------------------------------- persistence
  isEmpty(): boolean { return !this.settlements.size && !this.programmes.length && !Object.keys(this.fieldOf).length && !this.log.length; }
  exportSnapshot(): DevelopmentSnapshot {
    return structuredClone({ settlements: [...this.settlements.values()], knowledge: this.knowledge, credited: [...this.credited], fieldOf: this.fieldOf, programmes: this.programmes,
      discoveries: this.discoveries, stability: this.stabilityLog, strain: this.strain, chronicle: this.log, counter: this.counter, sources: this.sources });
  }
  restore(snapshot: unknown): void {
    const s = snapshot as DevelopmentSnapshot;
    if (!s || !Array.isArray(s.settlements) || typeof s.knowledge !== "object" || !Array.isArray(s.credited) || !Array.isArray(s.discoveries) || !Array.isArray(s.chronicle)) throw new Error("Invalid development snapshot.");
    const c = structuredClone(s);
    this.settlements = new Map(c.settlements.map(x => [x.placeId, x])); this.knowledge = c.knowledge; this.credited = new Set(c.credited); this.fieldOf = c.fieldOf;
    this.programmes = c.programmes; this.discoveries = c.discoveries; this.stabilityLog = c.stability; this.strain = c.strain; this.log = c.chronicle; this.counter = c.counter; this.sources = c.sources ?? {};
  }

  // ---------------------------------------------------------------- the monthly round
  private day(): JsonValue {
    if (this.world.getCurrentDate().getUTCDate() !== 1) return { review: false };
    this.creditPublications();
    const found = this.discover();
    this.diffuse(found);
    for (const s of [...this.settlements.values()].sort((a, b) => a.placeId.localeCompare(b.placeId))) this.grow(s.placeId);
    this.enterprises();
    this.institutions();
    return { review: true, discovered: found.length };
  }

  private creditPublications(): void {
    const inst = this.world.optionalModule("institutions");
    if (!inst) return;
    for (const p of inst.allPublications()) {
      const field = this.fieldOf[p.studyId];
      if (!field || this.credited.has(p.id)) continue;
      let level = "single study";
      try { level = inst.confidence(p.studyId).level; } catch { /* not concluded in this world */ }
      const points = DATA.publicationPoints[level] ?? 0;
      this.credited.add(p.id);
      const instId = inst.institutionOfStudy(p.studyId), seat = this.placeOfInstitution(instId);
      this.credit(field, points, seat);
      this.note(seat, "publication", `Publication ${p.id} added ${points} to ${field} (${level}).`);
    }
  }

  private discover(): Discovery[] {
    const out: Discovery[] = [];
    for (let again = true; again;) {
      again = false;
      for (const t of [...DATA.technologies].sort((a, b) => a.points - b.points || a.id.localeCompare(b.id))) {
        if (this.isKnown(t.id) || (this.knowledge[t.field] ?? 0) < t.points || !t.requires.every(r => this.isKnown(r))) continue;
        const from = Object.entries(this.sources[t.field] ?? {}).sort(([a, x], [b, y]) => y - x || a.localeCompare(b))[0]?.[0] ?? null;
        const origin = from ? this.settlementFor(from)?.placeId ?? null : null;
        const pubs = [...this.credited].length, progs = this.programmes.filter(p => p.field === t.field).length;
        const d: Discovery = { technologyId: t.id, at: this.world.getTime(), originId: origin, basis: `${t.field} knowledge reached ${Math.floor(this.knowledge[t.field]!)} of ${t.points} (${progs} funded programme${progs === 1 ? "" : "s"}, ${pubs} credited publication${pubs === 1 ? "" : "s"})` };
        this.discoveries.push(d);
        out.push(d);
        this.note(origin, "discovery", `${t.name} discovered${origin ? ` at ${this.name(origin)}` : ""}: ${d.basis}.`);
        again = true;
      }
    }
    return out;
  }

  private diffuse(fresh: readonly Discovery[]): void {
    const D = DATA.diffusion, routes = this.world.optionalModule("markets")?.routeEnds() ?? [];
    const before = new Map([...this.settlements.values()].map(s => [s.placeId, { ...s.adoption }]));
    for (const s of [...this.settlements.values()].sort((a, b) => a.placeId.localeCompare(b.placeId))) {
      const adoption: Record<string, number> = { ...s.adoption }, notes: string[] = [];
      const research = this.hasResearchBody(s.placeId);
      for (const d of this.discoveries) {
        const t = TECH.get(d.technologyId)!, was = before.get(s.placeId)![t.id] ?? 0;
        let a = was;
        if (fresh.includes(d)) a = Math.max(a, d.originId === s.placeId ? D.originSeed : D.elsewhereSeed);
        else {
          // Trade partners that have taken it up pass it on.
          const neighbours = routes.filter(r => r.a === s.marketId || r.b === s.marketId).map(r => r.a === s.marketId ? r.b : r.a);
          if (neighbours.some(n => [...this.settlements.values()].some(x => x.marketId === n && (before.get(x.placeId)![t.id] ?? 0) >= D.adoptedAt))) a += D.neighbourBoost;
          a += (research ? D.researchRate : D.rate) * a * (1 - a);
        }
        a = r4(Math.min(1, a));
        if (was < D.adoptedAt && a >= D.adoptedAt) notes.push(`${t.name} is now in common use at ${s.name}.`);
        adoption[t.id] = a;
      }
      this.settlements.set(s.placeId, { ...this.settlements.get(s.placeId)!, adoption });
      for (const n of notes) this.note(s.placeId, "adoption", n);
    }
  }

  private grow(placeId: LocationId): void {
    const G = DATA.growth, s = this.settlements.get(placeId)!, changes: string[] = [];
    const markets = this.world.optionalModule("markets"), now = this.world.getTime(), monthAgo = now - 30 * TIME.DAY;
    let rate = G.naturalPerYear / 12;
    changes.push(`Natural increase ${(rate * 100).toFixed(2)}%.`);
    if (s.marketId && markets) {
      const labour = markets.employment(s.marketId);
      if (labour && labour.labourForce > 0) {
        const jobless = labour.unemployed / labour.labourForce;
        if (jobless < G.jobsPullBelowUnemployment) { rate += G.jobsPullPerMonth; changes.push(`Work is plentiful (${Math.round(jobless * 100)}% out of work): newcomers arrive.`); }
        else if (jobless > G.joblessPushAboveUnemployment) { const push = G.joblessPushPerMonth * Math.min(3, jobless / G.joblessPushAboveUnemployment); rate -= push; changes.push(`${Math.round(jobless * 100)}% out of work: people leave.`); }
      }
      // Families eat whichever staple the market actually sells, so food is dear only
      // when even the cheapest staple on sale this month cost well above normal.
      const food = ["grain", "produce", "fish"].flatMap(g => {
        const recs = markets.history(s.marketId!, g).filter(r => r.at >= monthAgo && r.sold > 0), base = markets.goods().find(x => x.id === g)!.basePrice;
        return recs.length ? [recs.reduce((sum, r) => sum + r.price, 0) / recs.length / base] : [];
      });
      const dear = food.length ? Math.min(...food) : 1;
      if (dear >= G.dearFoodRatio) { rate -= G.dearFoodPushPerMonth; changes.push(`Food is dear (${dear.toFixed(2)}× normal): people leave.`); }
    }
    const regions = this.world.optionalModule("regions"), region = regions?.regionOf(placeId);
    const floods = region ? regions!.floods(region.id).filter(f => f.at >= monthAgo) : [];
    if (floods.length) { rate -= G.floodPushPerMonth * floods.length; changes.push(`${floods.length} flood${floods.length === 1 ? "" : "s"} this month: some families move away.`); }
    let population = Math.max(0, Math.round(s.population * (1 + rate))), homes = s.homes;
    const room = homes * G.personsPerHome;
    if (population > room && population > s.population) { population = Math.max(s.population, room); changes.push(`Housing is full (${homes} homes): growth held back.`); }
    const occupancy = room > 0 ? population / room : 1, prosperous = !changes.some(c => c.includes("people leave"));
    if (occupancy > G.buildWhenOccupancyAbove && prosperous) { const built = Math.max(1, Math.round(homes * G.buildPerMonth)); homes += built; changes.push(`${built} homes built.`); }
    const tier = this.tier(population);
    if (s.marketId && markets) for (const cut of markets.setPopulation(s.marketId, population, Math.round(population * s.labourShare))) changes.push(cut);
    this.settlements.set(placeId, { ...s, population, homes, tier, history: [...s.history, { at: now, population, homes, changes }] });
    if (tier !== s.tier) this.note(placeId, "tier", `${s.name} became a ${tier} (${population} people).`);
    if (Math.abs(population - s.population) >= Math.max(1, s.population * 0.02)) this.note(placeId, "population", `${s.name} ${population > s.population ? "grew" : "shrank"} to ${population}: ${changes.slice(1).join(" ") || "natural increase"}`);
  }

  private enterprises(): void {
    const markets = this.world.optionalModule("markets");
    if (!markets) return;
    const E = DATA.enterprise, now = this.world.getTime(), monthAgo = now - 30 * TIME.DAY;
    for (const id of markets.producerIds()) {
      const p = markets.producer(id);
      if (p.closedAt !== undefined) continue;
      const m = markets.market(p.marketId), weekly = Math.max(1, p.workersNeeded * m.wage * 7), place = m.placeId, key = `cash:${id}`;
      if (p.cash < E.closeWhenCashBelowWeeks * weekly) {
        this.strain[key] = (this.strain[key] ?? 0) + 1;
        if (this.strain[key]! >= E.closeAfterReviews) { markets.closeProducer(id, "it could not pay its way"); this.note(place, "closure", `${p.name} closed after ${this.strain[key]} months unable to cover a week's wages.`); delete this.strain[key]; }
        continue;
      }
      delete this.strain[key];
      if (p.workers >= p.workersNeeded && p.cash >= E.expandWhenCashCoversWeeks * weekly) {
        const capacity = Math.round(p.capacityPerDay * E.expandShare * 100) / 100, workers = Math.ceil(p.workersNeeded * E.expandShare), cost = Math.round(capacity * E.expandCostPerUnit * 30);
        if (cost <= p.cash) { markets.expandProducer(id, { capacity, workers, cost, reason: "sustained profits" }); this.note(place, "expansion", `${p.name} expanded to ${Math.round((p.capacityPerDay + capacity) * 100) / 100} a day, with ${workers} more jobs.`); }
      }
    }
    for (const mid of markets.marketIds()) {
      const m = markets.market(mid);
      for (const g of markets.goods()) {
        const short = markets.history(mid, g.id).filter(r => r.at >= monthAgo && r.shortage > 0);
        if (short.length < E.foundAfterShortageDays) continue;
        const existing = markets.producerIds().map(x => markets.producer(x)).filter(x => x.marketId === mid && x.good === g.id && x.closedAt === undefined);
        if (existing.some(x => x.workers < x.workersNeeded)) continue;
        // Nobody to staff it, or the same trade failed here within the year: no founding.
        const labour = markets.employment(mid);
        if (!labour || labour.unemployed < 1) continue;
        if (markets.producerIds().map(x => markets.producer(x)).some(x => x.marketId === mid && x.good === g.id && x.closedAt !== undefined && x.closedAt > now - 365 * TIME.DAY)) continue;
        const kind = g.id === "fish" ? "fishery" : g.id === "timber" ? "forest" : ["grain", "produce"].includes(g.id) ? "farm" : null;
        if (!kind) continue;
        const gap = Math.ceil(short.reduce((s, r) => s + r.shortage, 0) / short.length), n = ++this.counter;
        const id = `${mid}-${g.id}-${n}`.slice(0, 60), name = `${m.name} ${g.name} Works ${n}`;
        markets.addProducer({ id, marketId: mid, name, kind, good: g.id, capacityPerDay: gap, workersNeeded: Math.max(1, Math.ceil(gap / 20)), workers: 0, capital: E.foundingCapital });
        this.note(m.placeId, "founding", `${name} founded: ${m.name} went short of ${g.name.toLowerCase()} on ${short.length} days last month.`);
      }
    }
  }

  private institutions(): void {
    const orgs = this.world.optionalModule("organizations");
    if (!orgs) return;
    const S = DATA.stability, now = this.world.getTime();
    for (const org of orgs.list().filter(o => o.status === "active").sort((a, b) => a.id.localeCompare(b.id))) {
      const lead = orgs.leader(org.id), factors: string[] = [];
      const leadership = lead.personId ? (lead.acting ? 0.6 : 1) : 0;
      factors.push(lead.personId ? (lead.acting ? "led by an acting head" : "led") : "no leader");
      const bill = org.staff.reduce((s, x) => s + x.wagePerWeek, 0) * 4;
      const money = bill > 0 ? Math.min(1, Math.max(0, org.treasury / bill)) : org.treasury > 0 ? 1 : 0;
      factors.push(bill > 0 ? `${Math.floor(org.treasury / Math.max(1, bill / 4))} weeks of wages in hand` : org.treasury > 0 ? "funds in hand" : "no funds");
      const met = org.goals.filter(g => g.status === "met").length, missed = org.goals.filter(g => g.status === "missed").length;
      const goals = met + missed ? met / (met + missed) : 1;
      if (met + missed) factors.push(`${met} of ${met + missed} goals met`);
      const score = Math.round(40 * leadership + 30 * money + 30 * goals);
      const prev = this.stabilityOf(org.id), crisis = score < S.crisisBelow ? (prev?.crisisReviews ?? 0) + 1 : 0;
      this.stabilityLog.push({ orgId: org.id, at: now, score, factors, crisisReviews: crisis });
      if (crisis === 1) this.note(org.seatId, "crisis", `${org.name} is in crisis (stability ${score}: ${factors.join(", ")}).`);
      if (crisis === 0 && prev && prev.crisisReviews > 0) this.note(org.seatId, "recovery", `${org.name} recovered (stability ${score}).`);
      if (crisis >= S.collapseAfterReviews && !lead.personId && org.treasury === 0) {
        try { orgs.collapse(org.id, `${crisis} months in crisis with no leader and no funds`); this.note(org.seatId, "collapse", `${org.name} collapsed after ${crisis} months in crisis.`); } catch { /* member organizations still active */ }
      }
    }
  }

  // ---------------------------------------------------------------- internals
  private credit(field: string, points: number, from: LocationId | null): void {
    this.knowledge[field] = r4((this.knowledge[field] ?? 0) + points);
    if (from) { const s = (this.sources[field] ??= {}); s[from] = r4((s[from] ?? 0) + points); }
  }
  private settlementFor(placeId: LocationId): Settlement | undefined {
    const seen = new Set<string>();
    for (let id: LocationId | null | undefined = placeId; id && !seen.has(id); id = this.world.entities.get(id)?.locationId) {
      seen.add(id);
      const s = this.settlements.get(id);
      if (s) return s;
    }
    // A wider place (a region's root, say) answers for the largest settlement within it.
    const within = (id: LocationId): boolean => {
      const chain = new Set<string>();
      for (let at: LocationId | null | undefined = this.world.entities.get(id)?.locationId; at && !chain.has(at); at = this.world.entities.get(at)?.locationId) { if (at === placeId) return true; chain.add(at); }
      return false;
    };
    return [...this.settlements.values()].filter(x => within(x.placeId)).sort((a, b) => b.population - a.population || a.name.localeCompare(b.name))[0];
  }
  private hasResearchBody(placeId: LocationId): boolean {
    return (this.world.optionalModule("organizations")?.list() ?? []).some(o => o.status === "active" && (o.kind === "university" || o.kind === "research-station") && this.settlementFor(o.seatId)?.placeId === placeId);
  }
  private placeOfInstitution(id: string | null): LocationId | null {
    if (!id) return null;
    const inst = this.world.optionalModule("institutions")?.getInstitution(id);
    return inst ? this.world.entities.get(inst.directorId)?.locationId ?? null : null;
  }
  private tier(population: number): string { return [...DATA.settlementTiers].reverse().find(t => population >= t.from)!.id; }
  private field(f: string): void { if (!DATA.fields.includes(f)) throw new Error(`Unknown field: ${f}. Fields: ${DATA.fields.join(", ")}.`); }
  private note(placeId: LocationId | null, kind: string, text: string): void { this.log.push({ at: this.world.getTime(), placeId, kind, text }); }
  private name(id: string): string { return this.world.entities.get(id)?.name ?? id; }
  private markets() { const m = this.world.optionalModule("markets"); if (!m) throw new Error("This needs the markets module."); return m; }
  private orgs() { const o = this.world.optionalModule("organizations"); if (!o) throw new Error("This needs the organizations module."); return o; }
  private schedule(): void {
    if (this.world.events.getPending().some(x => x.type === TICK)) return;
    const d = this.world.getCurrentDate(), into = d.getUTCHours() * TIME.HOUR + d.getUTCMinutes() * TIME.MINUTE + d.getUTCSeconds();
    this.world.events.schedule({ type: TICK, kind: "recurring", dueAt: this.world.getTime() + TIME.DAY - into, repeatEvery: TIME.DAY, entityIds: [] });
  }
}
