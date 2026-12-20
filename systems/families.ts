/** Phase II.10.1 — families and life cycles.
 *
 * People and Pokémon live whole lives: they are born, grow up, pair, have
 * young, grow old and die, and the family tree remembers them all.
 *
 * - **People.** Each recorded person has a birth date, an age and a life stage
 *   (child, adolescent, adult, elder). Their lifespan is fixed when they are
 *   recorded: drawn from a Gompertz mortality curve, given the age they have
 *   already reached, from the world seed and their place in the register. When
 *   the day comes they die. Their partnership ends, and they stay in the tree.
 * - **Partnerships.** Two living adults who are not close kin and not already
 *   partnered can form a partnership. It ends by separation or death. A
 *   partnership in which a partner can bear children plans a family: a size
 *   drawn once, and each birth dated in advance. Each birth happens on its date
 *   while the partnership lasts and the bearing partner is alive and of
 *   bearing age. Children can also be adopted.
 * - **Pokémon.** Every Pokémon with a body (II.7.2) follows its species'
 *   biology (II.7.1). It is young until its maturity age, an elder for the last
 *   quarter of its life, and dies at its natural lifespan, which varies by
 *   individual. Two adults of a species, in its breeding season and not close
 *   kin, can breed. The clutch hatches after the species' incubation, its size
 *   is in the species' range, and the young inherit their parents' genes.
 * - **The family tree** links every child to its parents. It names any two
 *   relatives' kinship (parent, half-sibling, second cousin once removed, and
 *   so on), and draws ancestors and descendants.
 *
 * Every date is a midnight fixed in advance, so lives come out the same however
 * the world is stepped or reloaded. The values in `data/lifecycle.json` are
 * original design. */
import lifecycleData from "../data/lifecycle.json" with { type: "json" };
import { getSeason, TIME } from "../engine/clock.js";
import type { JsonValue } from "../engine/events.js";
import { EntityStatus, EntityType } from "../engine/types.js";
import type { EntityId, SimulationTime } from "../engine/types.js";
import type { WorldState } from "../saves/worldstate.js";

const TICK = "families.day";
const DATA = lifecycleData as unknown as {
  human: { stages: { id: HumanStage; fromYears: number }[]; adultYears: number; bearingYears: [number, number]; mortality: { gompertzA: number; gompertzB: number; maxYears: number };
    familySizeWeights: number[]; firstChildDays: [number, number]; betweenChildrenDays: [number, number]; givenNames: string[] };
  pokemon: { lifespanSpread: [number, number]; elderShareOfLifespan: number };
};
const H = DATA.human;

export type HumanStage = "child" | "adolescent" | "adult" | "elder";
export type PokemonStage = "young" | "adult" | "elder";
export interface Person {
  readonly id: EntityId; readonly slot: number; readonly bornAt: SimulationTime; readonly diesAt: SimulationTime; readonly diedAt: SimulationTime | null;
  readonly canBearChildren: boolean; readonly familyName: string | null; readonly stage: HumanStage;
}
export interface Partnership {
  readonly id: string; readonly partners: readonly [EntityId, EntityId]; readonly kind: "marriage" | "partnership"; readonly familyName: string | null;
  readonly since: SimulationTime; readonly endedAt: SimulationTime | null; readonly ended: "separated" | "widowed" | null;
  readonly plannedChildren: number; readonly nextBirthAt: SimulationTime | null;
}
export interface Lifespan { readonly id: EntityId; readonly speciesId: string; readonly bornAt: SimulationTime; readonly diesAt: SimulationTime; readonly diedAt: SimulationTime | null; readonly stage: PokemonStage }
export interface Clutch { readonly id: string; readonly speciesId: string; readonly parents: readonly [EntityId, EntityId]; readonly laidAt: SimulationTime; readonly hatchesAt: SimulationTime; readonly count: number; readonly young: readonly EntityId[] }
export interface LifeEvent { readonly at: SimulationTime; readonly kind: string; readonly subjects: readonly EntityId[]; readonly text: string }
export interface TreeNode {
  readonly id: EntityId; readonly name: string; readonly born: string | null; readonly died: string | null;
  readonly partners: readonly EntityId[]; readonly parents: readonly TreeNode[]; readonly children: readonly TreeNode[];
}
export interface FamiliesSnapshot {
  readonly people: Person[]; readonly partnerships: Partnership[]; readonly parents: Record<string, EntityId[]>; readonly lifespans: Lifespan[];
  readonly clutches: Clutch[]; readonly log: LifeEvent[]; readonly counters: { person: number; partnership: number; clutch: number };
}

type FamiliesWorld = Pick<WorldState, "entities" | "events" | "getTime" | "getCurrentDate" | "optionalModule" | "random">;
function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
const unit = (text: string) => (hash(text) % 1_000_003 + 0.5) / 1_000_003;
const between = (text: string, [lo, hi]: readonly [number, number]) => lo + Math.floor(unit(text) * (hi - lo + 1));
const ordinal = (n: number) => ["", "first", "second", "third", "fourth", "fifth"][n] ?? `${n}th`;
const greats = (n: number) => "great-".repeat(Math.max(0, n));

export class FamiliesSystem {
  private people = new Map<EntityId, Person>();
  private partnerships = new Map<string, Partnership>();
  private parents = new Map<EntityId, EntityId[]>();
  private lifespans = new Map<EntityId, Lifespan>();
  private clutches: Clutch[] = [];
  private log: LifeEvent[] = [];
  private counters = { person: 0, partnership: 0, clutch: 0 };

  constructor(private readonly world: FamiliesWorld) {
    world.events.registerHandler(TICK, { routine: true, execute: (_e, report) => report(this.day()) });
  }

  // ---------------------------------------------------------------- people
  /** Record a person's birth (an ISO date), and optionally their parents. */
  recordPerson(personId: EntityId, o: { born: string; canBearChildren?: boolean; familyName?: string; parents?: readonly EntityId[] }): Person {
    const e = this.world.entities.get(personId);
    if (e?.type !== EntityType.HUMAN || this.people.has(personId)) throw new Error("Record a person once.");
    if (e.status === EntityStatus.DECEASED) throw new Error(`${e.name} has died.`);
    const bornAt = this.midnightOf(o.born);
    if (bornAt > this.world.getTime()) throw new Error("A recorded person has been born.");
    const p = this.addPerson(personId, bornAt, o.canBearChildren ?? false, o.familyName ?? this.surname(e.name));
    if (o.parents?.length) this.setParents(personId, o.parents);
    this.schedule();
    return structuredClone(p);
  }
  person(id: EntityId): Omit<Person, "diesAt"> | undefined { const p = this.people.get(id); if (!p) return undefined; const { diesAt: _, ...rest } = p; return structuredClone(rest); }
  /** Whole years of age, now or at a time. */
  ageOf(id: EntityId, at: SimulationTime = this.world.getTime()): number {
    const p = this.people.get(id), l = this.lifespans.get(id) ?? this.lifespanOf(id);
    const born = p?.bornAt ?? l?.bornAt;
    if (born === undefined) throw new Error("No birth is recorded for that individual.");
    const end = Math.min(at, p?.diedAt ?? l?.diedAt ?? Infinity), a = this.dateAt(born), b = this.dateAt(end);
    return b.getUTCFullYear() - a.getUTCFullYear() - (b.getUTCMonth() < a.getUTCMonth() || (b.getUTCMonth() === a.getUTCMonth() && b.getUTCDate() < a.getUTCDate()) ? 1 : 0);
  }
  stageOf(id: EntityId): HumanStage | PokemonStage | "deceased" {
    const p = this.people.get(id);
    if (p) return p.diedAt !== null ? "deceased" : p.stage;
    const l = this.lifespans.get(id) ?? this.lifespanOf(id);
    if (!l) throw new Error("No life is recorded for that individual.");
    return l.diedAt !== null ? "deceased" : l.stage;
  }

  // ---------------------------------------------------------------- partnerships
  partner(a: EntityId, b: EntityId, o: { kind?: "marriage" | "partnership"; familyName?: string } = {}): Partnership {
    const pa = this.living(a), pb = this.living(b);
    if (a === b) throw new Error("A partnership needs two people.");
    for (const p of [pa, pb]) if (this.ageOf(p.id) < H.adultYears) throw new Error(`${this.name(p.id)} is not yet an adult.`);
    for (const p of [pa, pb]) if (this.activePartnership(p.id)) throw new Error(`${this.name(p.id)} already has a partner.`);
    if (this.closeKin(a, b)) throw new Error(`${this.name(a)} and ${this.name(b)} are close kin (${this.relation(a, b)}).`);
    const id = `partnership-${String(++this.counters.partnership).padStart(4, "0")}`, now = this.world.getTime(), key = `${this.world.random.getSeed()}|${id}`;
    const weights = H.familySizeWeights, u = unit(`${key}|size`);
    let planned = 0;
    for (let acc = 0; planned < weights.length; planned++) { acc += weights[planned]!; if (u < acc) break; }
    const bearing = pa.canBearChildren || pb.canBearChildren;
    const p: Partnership = { id, partners: [a, b], kind: o.kind ?? "partnership", familyName: o.familyName ?? pa.familyName ?? pb.familyName, since: now, endedAt: null, ended: null,
      plannedChildren: bearing ? planned : 0, nextBirthAt: bearing && planned > 0 ? this.nextMidnight(now) + between(`${key}|child-1`, H.firstChildDays) * TIME.DAY : null };
    this.partnerships.set(id, p);
    this.note("partnered", [a, b], `${this.name(a)} and ${this.name(b)} formed a ${p.kind}.`);
    this.tie(a, b, 90);
    this.schedule();
    return structuredClone(p);
  }
  separate(partnershipId: string, reason: string): Partnership {
    const p = this.partnerships.get(partnershipId);
    if (!p || p.endedAt !== null) throw new Error("No such partnership is in force.");
    if (!reason?.trim()) throw new Error("Give a reason.");
    const next = { ...p, endedAt: this.world.getTime(), ended: "separated" as const, nextBirthAt: null };
    this.partnerships.set(p.id, next);
    this.note("separated", p.partners, `${this.name(p.partners[0])} and ${this.name(p.partners[1])} separated: ${reason}`);
    return structuredClone(next);
  }
  /** A partnership adopts a recorded child: its parents become the partners. */
  adopt(childId: EntityId, partnershipId: string): void {
    const p = this.partnerships.get(partnershipId), c = this.living(childId);
    if (!p || p.endedAt !== null) throw new Error("No such partnership is in force.");
    if (this.ageOf(c.id) >= H.adultYears) throw new Error(`${this.name(childId)} is an adult.`);
    if (p.partners.includes(childId)) throw new Error("A partner cannot be adopted by their own partnership.");
    if (p.partners.every(x => (this.parents.get(childId) ?? []).includes(x))) throw new Error(`${this.name(childId)} is already their child.`);
    this.parents.set(childId, [...p.partners]);
    this.note("adopted", [childId, ...p.partners], `${this.name(p.partners[0])} and ${this.name(p.partners[1])} adopted ${this.name(childId)}.`);
    for (const x of p.partners) { this.tie(x, childId, 85); }
  }
  partnershipsOf(id: EntityId): Partnership[] { return structuredClone([...this.partnerships.values()].filter(p => p.partners.includes(id))); }
  activePartnership(id: EntityId): Partnership | undefined { const p = [...this.partnerships.values()].find(x => x.endedAt === null && x.partners.includes(id)); return p && structuredClone(p); }

  // ---------------------------------------------------------------- Pokémon
  /** The life of a Pokémon with a body; its lifespan is set the first time it is seen. */
  lifeOf(pokemonId: EntityId): Omit<Lifespan, "diesAt"> | undefined {
    const l = this.lifespans.get(pokemonId) ?? this.lifespanOf(pokemonId);
    if (!l) return undefined;
    const { diesAt: _, ...rest } = l;
    return structuredClone(rest);
  }
  breed(a: EntityId, b: EntityId): Clutch {
    const physiology = this.physiology(), biology = this.biology();
    if (a === b) throw new Error("Breeding takes two.");
    const [la, lb] = [a, b].map(id => {
      if (!physiology.hasBody(id)) throw new Error(`${this.name(id)} has no recorded body.`);
      const l = this.track(id);
      if (l.diedAt !== null) throw new Error(`${this.name(id)} has died.`);
      if (l.stage === "young") throw new Error(`${this.name(id)} is too young to breed.`);
      return l;
    }) as [Lifespan, Lifespan];
    if (la.speciesId !== lb.speciesId) throw new Error("Only two of the same species can breed.");
    const profile = biology.getProfile(la.speciesId)!, season = getSeason(this.world.getCurrentDate().getUTCMonth() + 1);
    if (!profile.reproduction.breedingSeasons.includes(season)) throw new Error(`${la.speciesId} breed in ${profile.reproduction.breedingSeasons.join(" and ")}, not ${season}.`);
    if (this.closeKin(a, b)) throw new Error(`${this.name(a)} and ${this.name(b)} are close kin (${this.relation(a, b)}).`);
    if (this.clutches.some(c => c.young.length === 0 && (c.parents.includes(a) || c.parents.includes(b)))) throw new Error("A clutch from these parents is still incubating.");
    const id = `clutch-${String(++this.counters.clutch).padStart(4, "0")}`, now = this.world.getTime();
    const count = between(`${this.world.random.getSeed()}|${id}|count`, profile.reproduction.offspring as [number, number]);
    const c: Clutch = { id, speciesId: la.speciesId, parents: [a, b], laidAt: now, hatchesAt: this.nextMidnight(now) + Math.round(profile.reproduction.incubationDays - 1) * TIME.DAY, count, young: [] };
    this.clutches.push(c);
    this.note("clutch", [a, b], `${this.name(a)} and ${this.name(b)} produced a clutch of ${count}; it hatches in ${profile.reproduction.incubationDays} days.`);
    this.schedule();
    return structuredClone(c);
  }
  clutch(id: string): Clutch | undefined { const c = this.clutches.find(x => x.id === id); return c && structuredClone(c); }

  // ---------------------------------------------------------------- the family tree
  parentsOf(id: EntityId): EntityId[] { return [...(this.parents.get(id) ?? [])]; }
  childrenOf(id: EntityId): EntityId[] { return [...this.parents].filter(([, ps]) => ps.includes(id)).map(([c]) => c).sort((x, y) => this.bornAt(x) - this.bornAt(y) || x.localeCompare(y)); }
  siblingsOf(id: EntityId): EntityId[] {
    const mine = this.parents.get(id) ?? [];
    return [...this.parents].filter(([c, ps]) => c !== id && ps.some(p => mine.includes(p))).map(([c]) => c).sort((x, y) => this.bornAt(x) - this.bornAt(y) || x.localeCompare(y));
  }
  /** Every ancestor, nearest first. */
  ancestors(id: EntityId): EntityId[] { return [...this.generationsUp(id).keys()].filter(x => x !== id); }
  descendants(id: EntityId): EntityId[] {
    const out: EntityId[] = [], queue = [id];
    while (queue.length) for (const c of this.childrenOf(queue.shift()!)) if (!out.includes(c)) { out.push(c); queue.push(c); }
    return out;
  }
  /** What `of` is to `to`: "parent", "half-sibling", "second cousin once removed", … or null if unrelated. */
  relation(of: EntityId, to: EntityId): string | null {
    if (of === to) return "self";
    const up1 = this.generationsUp(of), up2 = this.generationsUp(to);
    let best: { d1: number; d2: number } | null = null;
    for (const [anc, d1] of up1) { const d2 = up2.get(anc); if (d2 !== undefined && (!best || d1 + d2 < best.d1 + best.d2)) best = { d1, d2 }; }
    if (!best) return [...this.partnerships.values()].some(p => p.endedAt === null && p.partners.includes(of) && p.partners.includes(to)) ? "partner" : null;
    const { d1, d2 } = best;
    if (d1 === 0) return d2 === 1 ? "parent" : `${greats(d2 - 2)}grandparent`;
    if (d2 === 0) return d1 === 1 ? "child" : `${greats(d1 - 2)}grandchild`;
    if (d1 === 1 && d2 === 1) { const a = this.parents.get(of) ?? [], b = this.parents.get(to) ?? []; return a.length === 2 && b.length === 2 && a.every(x => b.includes(x)) ? "sibling" : "half-sibling"; }
    if (d1 === 1) return `${d2 > 2 ? `${greats(d2 - 3)}grand` : ""}parent's sibling`;
    if (d2 === 1) return `sibling's ${d1 > 2 ? `${greats(d1 - 3)}grand` : ""}child`;
    const degree = Math.min(d1, d2) - 1, removed = Math.abs(d1 - d2);
    return `${ordinal(degree)} cousin${removed ? ` ${removed === 1 ? "once" : removed === 2 ? "twice" : `${removed} times`} removed` : ""}`;
  }
  /** Lineal kin, siblings, and parents' siblings or siblings' children. */
  closeKin(a: EntityId, b: EntityId): boolean {
    const up1 = this.generationsUp(a), up2 = this.generationsUp(b);
    for (const [anc, d1] of up1) { const d2 = up2.get(anc); if (d2 !== undefined && Math.min(d1, d2) <= 1) return true; }
    return false;
  }
  tree(id: EntityId, o: { up?: number; down?: number } = {}): TreeNode {
    const node = (x: EntityId, up: number, down: number): TreeNode => ({
      id: x, name: this.name(x), born: this.dateOf(this.bornAtOrNull(x)), died: this.dateOf(this.people.get(x)?.diedAt ?? this.lifespans.get(x)?.diedAt ?? null),
      partners: [...this.partnerships.values()].filter(p => p.partners.includes(x)).map(p => p.partners.find(y => y !== x)!),
      parents: up > 0 ? this.parentsOf(x).map(p => node(p, up - 1, 0)) : [],
      children: down > 0 ? this.childrenOf(x).map(c => node(c, 0, down - 1)) : []
    });
    return node(id, o.up ?? 2, o.down ?? 2);
  }
  events(id?: EntityId): LifeEvent[] { return structuredClone(this.log.filter(e => !id || e.subjects.includes(id))); }

  // ---------------------------------------------------------------- persistence
  isEmpty(): boolean { return !this.people.size && !this.partnerships.size && !this.lifespans.size && !this.clutches.length; }
  exportSnapshot(): FamiliesSnapshot {
    return structuredClone({ people: [...this.people.values()], partnerships: [...this.partnerships.values()], parents: Object.fromEntries(this.parents),
      lifespans: [...this.lifespans.values()], clutches: this.clutches, log: this.log, counters: this.counters });
  }
  restore(snapshot: unknown): void {
    const s = snapshot as FamiliesSnapshot;
    if (!s || !Array.isArray(s.people) || !Array.isArray(s.partnerships) || typeof s.parents !== "object" || !Array.isArray(s.lifespans) || !Array.isArray(s.clutches) || !Array.isArray(s.log) || !s.counters)
      throw new Error("Invalid families snapshot.");
    for (const p of s.people) if (!this.world.entities.has(p.id) || !Number.isSafeInteger(p.bornAt) || !Number.isSafeInteger(p.diesAt)) throw new Error("Invalid saved person.");
    const c = structuredClone(s);
    this.people = new Map(c.people.map(p => [p.id, p])); this.partnerships = new Map(c.partnerships.map(p => [p.id, p]));
    this.parents = new Map(Object.entries(c.parents)); this.lifespans = new Map(c.lifespans.map(l => [l.id, l]));
    this.clutches = c.clutches; this.log = c.log; this.counters = c.counters;
  }

  // ---------------------------------------------------------------- the daily round
  private day(): JsonValue {
    const now = this.world.getTime();
    let born = 0, died = 0, hatched = 0;
    // Clutches hatch.
    for (const c of this.clutches.filter(x => x.young.length === 0 && x.hatchesAt <= now)) { this.hatch(c); hatched++; }
    // Pokémon grow up, grow old and die.
    const physiology = this.world.optionalModule("physiology");
    if (physiology) for (const id of physiology.pokemonIds()) if (!this.lifespans.has(id) && this.world.entities.get(id)?.status !== EntityStatus.DECEASED) this.track(id);
    for (const l of [...this.lifespans.values()].sort((a, b) => a.id.localeCompare(b.id))) {
      if (l.diedAt !== null) continue;
      if (l.diesAt <= now) { this.die(l.id, l.diesAt); died++; continue; }
      const stage = this.pokemonStage(l, now);
      if (stage !== l.stage) {
        this.lifespans.set(l.id, { ...l, stage });
        this.note(stage === "adult" ? "matured" : "grew-old", [l.id], `${this.name(l.id)} ${stage === "adult" ? "reached adulthood" : "grew old"}.`);
      }
    }
    // People are born, come of age and die.
    for (const p of [...this.partnerships.values()].sort((a, b) => a.id.localeCompare(b.id))) if (p.endedAt === null && p.nextBirthAt !== null && p.nextBirthAt <= now) { if (this.birth(p)) born++; }
    for (const p of [...this.people.values()].sort((a, b) => a.slot - b.slot)) {
      if (p.diedAt !== null) continue;
      if (p.diesAt <= now) { this.die(p.id, p.diesAt); died++; continue; }
      const stage = this.humanStage(p.bornAt, now);
      if (stage !== p.stage) {
        this.people.set(p.id, { ...p, stage });
        this.note(stage === "adult" ? "came-of-age" : stage === "elder" ? "elder" : stage, [p.id], `${this.name(p.id)} ${stage === "adult" ? "came of age" : stage === "elder" ? "became an elder" : `became ${stage === "adolescent" ? "an adolescent" : "a child"}`} (${this.ageOf(p.id)}).`);
      }
    }
    return { born, died, hatched };
  }

  // ---------------------------------------------------------------- internals
  private addPerson(id: EntityId, bornAt: SimulationTime, canBearChildren: boolean, familyName: string | null): Person {
    const slot = ++this.counters.person, now = this.world.getTime();
    const p: Person = { id, slot, bornAt, diesAt: this.fate(slot, bornAt, now), diedAt: null, canBearChildren, familyName, stage: this.humanStage(bornAt, now) };
    this.people.set(id, p);
    return p;
  }
  /** The midnight a person dies: Gompertz mortality, given the age already reached. */
  private fate(slot: number, bornAt: SimulationTime, now: SimulationTime): SimulationTime {
    const { gompertzA: a, gompertzB: b, maxYears } = H.mortality, reached = Math.max(0, (now - bornAt) / (365.25 * TIME.DAY));
    const u = unit(`${this.world.random.getSeed()}|person-${slot}|fate`);
    const years = Math.min(maxYears, Math.max(reached + 1 / 365, Math.log(Math.exp(b * reached) - (b / a) * Math.log(u)) / b));
    return Math.max(this.nextMidnight(now), this.midnightAtOrBefore(bornAt + Math.round(years * 365.25 * TIME.DAY)));
  }
  private birth(p: Partnership): boolean {
    const now = p.nextBirthAt!, [a, b] = p.partners.map(x => this.people.get(x)!) as [Person, Person];
    const bearer = [a, b].find(x => x.canBearChildren && x.diedAt === null && this.ageOf(x.id, now) >= H.bearingYears[0] && this.ageOf(x.id, now) <= H.bearingYears[1]);
    const had = this.childrenOf(a.id).filter(c => this.parentsOf(c).includes(b.id) && this.people.get(c)?.bornAt! >= p.since).length;
    if (!bearer) { this.partnerships.set(p.id, { ...p, nextBirthAt: null }); return false; }
    const key = `${this.world.random.getSeed()}|${p.id}|child-${had + 1}`, given = H.givenNames[hash(`${key}|name`) % H.givenNames.length]!;
    const place = this.world.entities.get(bearer.id)?.locationId ?? null;
    const child = this.world.entities.create({ name: p.familyName ? `${given} ${p.familyName}` : given, type: EntityType.HUMAN, currentTime: this.world.getTime(), locationId: place }).id;
    this.addPerson(child, now, unit(`${key}|bearing`) < 0.5, p.familyName);
    this.parents.set(child, [a.id, b.id]);
    this.note("born", [child, a.id, b.id], `${this.name(child)} was born to ${this.name(a.id)} and ${this.name(b.id)}.`, now);
    for (const x of [a.id, b.id]) this.tie(x, child, 90);
    const more = had + 1 < p.plannedChildren;
    this.partnerships.set(p.id, { ...p, nextBirthAt: more ? now + between(`${this.world.random.getSeed()}|${p.id}|child-${had + 2}`, H.betweenChildrenDays) * TIME.DAY : null });
    return true;
  }
  private hatch(c: Clutch): void {
    const physiology = this.physiology(), biology = this.biology(), [pa, pb] = c.parents;
    const genes = [pa, pb].map(x => physiology.state(x).genes) as [ReturnType<typeof physiology.state>["genes"], ReturnType<typeof physiology.state>["genes"]];
    const place = this.world.entities.get(pa)?.locationId ?? this.world.entities.get(pb)?.locationId ?? null, young: EntityId[] = [];
    for (let i = 1; i <= c.count; i++) {
      const id = this.world.entities.create({ name: `${this.name(pa)}'s young ${i}`, type: EntityType.POKEMON, currentTime: this.world.getTime(), locationId: place }).id;
      physiology.establish(id, c.speciesId, { ageDays: 0, genes: biology.inherit(c.speciesId, genes, `${c.id}-${i}`) });
      this.parents.set(id, [pa, pb]);
      this.track(id);
      young.push(id);
    }
    this.clutches = this.clutches.map(x => x.id === c.id ? { ...x, young } : x);
    this.note("hatched", [...young, pa, pb], `${c.count} young hatched to ${this.name(pa)} and ${this.name(pb)}.`, c.hatchesAt);
  }
  private die(id: EntityId, at: SimulationTime): void {
    const p = this.people.get(id);
    if (p) this.people.set(id, { ...p, diedAt: at });
    const l = this.lifespans.get(id);
    if (l) this.lifespans.set(id, { ...l, diedAt: at });
    if (this.world.entities.get(id)?.status !== EntityStatus.DECEASED) this.world.entities.setStatus(id, EntityStatus.DECEASED, this.world.getTime());
    const age = this.ageOf(id, at);
    this.note("died", [id], `${this.name(id)} died, aged ${age}.`, at);
    if (p) this.world.optionalModule("inheritance")?.notifyDeath(id, at);
    for (const ps of [...this.partnerships.values()].filter(x => x.endedAt === null && x.partners.includes(id))) {
      this.partnerships.set(ps.id, { ...ps, endedAt: at, ended: "widowed", nextBirthAt: null });
      const other = ps.partners.find(x => x !== id)!;
      this.note("widowed", [other, id], `${this.name(other)} was widowed.`, at);
    }
  }
  /** Start following a Pokémon's life the first time it is seen. */
  private track(id: EntityId): Lifespan {
    const known = this.lifespans.get(id);
    if (known) return known;
    const l = this.lifespanOf(id);
    if (!l) throw new Error(`${this.name(id)} has no recorded body.`);
    this.lifespans.set(id, l);
    this.schedule();
    return l;
  }
  private lifespanOf(id: EntityId): Lifespan | undefined {
    const physiology = this.world.optionalModule("physiology");
    if (!physiology?.hasBody(id)) return undefined;
    const body = physiology.state(id), profile = this.biology().getProfile(body.speciesId)!, now = this.world.getTime();
    const [lo, hi] = DATA.pokemon.lifespanSpread, f = lo + (hi - lo) * unit(`${this.world.random.getSeed()}|pokemon|${this.name(id)}|${body.bornAt}|${body.speciesId}`);
    const diesAt = Math.max(this.nextMidnight(now), this.midnightAtOrBefore(body.bornAt + Math.round(profile.reproduction.lifespanYears * f * 365.25 * TIME.DAY)));
    const l: Lifespan = { id, speciesId: body.speciesId, bornAt: body.bornAt, diesAt, diedAt: null, stage: "young" };
    return { ...l, stage: this.pokemonStage(l, now) };
  }
  private pokemonStage(l: Lifespan, at: SimulationTime): PokemonStage {
    const r = this.biology().getProfile(l.speciesId)!.reproduction;
    if (at < l.bornAt + r.maturityDays * TIME.DAY) return "young";
    return at >= l.bornAt + (l.diesAt - l.bornAt) * DATA.pokemon.elderShareOfLifespan ? "elder" : "adult";
  }
  private humanStage(bornAt: SimulationTime, at: SimulationTime): HumanStage {
    const a = this.dateAt(bornAt), b = this.dateAt(at);
    const age = b.getUTCFullYear() - a.getUTCFullYear() - (b.getUTCMonth() < a.getUTCMonth() || (b.getUTCMonth() === a.getUTCMonth() && b.getUTCDate() < a.getUTCDate()) ? 1 : 0);
    return [...H.stages].reverse().find(s => age >= s.fromYears)!.id;
  }
  private setParents(child: EntityId, parents: readonly EntityId[]): void {
    if (parents.length > 2 || new Set(parents).size !== parents.length || parents.includes(child)) throw new Error("A child has one or two parents.");
    for (const p of parents) {
      if (!this.world.entities.has(p)) throw new Error("Unknown parent.");
      if (this.descendants(child).includes(p)) throw new Error("A descendant cannot be a parent.");
      const pb = this.bornAtOrNull(p), cb = this.bornAtOrNull(child);
      if (pb !== null && cb !== null && pb >= cb) throw new Error(`${this.name(p)} was born after ${this.name(child)}.`);
    }
    this.parents.set(child, [...parents]);
  }
  private generationsUp(id: EntityId): Map<EntityId, number> {
    const out = new Map<EntityId, number>([[id, 0]]), queue: EntityId[] = [id];
    while (queue.length) {
      const x = queue.shift()!, d = out.get(x)!;
      for (const p of this.parents.get(x) ?? []) if (!out.has(p)) { out.set(p, d + 1); queue.push(p); }
    }
    return out;
  }
  private living(id: EntityId): Person {
    const p = this.people.get(id);
    if (!p) throw new Error(`No birth is recorded for ${this.name(id)}.`);
    if (p.diedAt !== null) throw new Error(`${this.name(id)} has died.`);
    return p;
  }
  private tie(a: EntityId, b: EntityId, closeness: number): void {
    const social = this.world.optionalModule("social");
    if (!social) return;
    try { social.tie(a, b, { kind: "family", closeness }); social.tie(b, a, { kind: "family", closeness }); } catch { /* not both people */ }
  }
  private bornAt(id: EntityId): number { return this.bornAtOrNull(id) ?? 0; }
  private bornAtOrNull(id: EntityId): SimulationTime | null { return this.people.get(id)?.bornAt ?? this.lifespans.get(id)?.bornAt ?? null; }
  private surname(name: string): string | null { const parts = name.trim().split(/\s+/); return parts.length > 1 ? parts.at(-1)! : null; }
  private note(kind: string, subjects: readonly EntityId[], text: string, at: SimulationTime = this.world.getTime()): void { this.log.push({ at, kind, subjects: [...subjects], text }); }
  private name(id: EntityId): string { return this.world.entities.get(id)?.name ?? id; }
  private dateAt(t: SimulationTime): Date { return new Date(this.world.getCurrentDate().getTime() + (t - this.world.getTime()) * 1000); }
  private dateOf(t: SimulationTime | null): string | null { return t === null ? null : this.dateAt(t).toISOString().slice(0, 10); }
  private timeOf(d: Date): SimulationTime { return this.world.getTime() + Math.round((d.getTime() - this.world.getCurrentDate().getTime()) / 1000); }
  private midnightOf(iso: string): SimulationTime {
    if (typeof iso !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(iso) || Number.isNaN(Date.parse(`${iso}T00:00:00Z`))) throw new Error("A birth date is YYYY-MM-DD.");
    return this.timeOf(new Date(`${iso}T00:00:00Z`));
  }
  private midnightAtOrBefore(t: SimulationTime): SimulationTime {
    const d = this.dateAt(t);
    return t - (d.getUTCHours() * TIME.HOUR + d.getUTCMinutes() * TIME.MINUTE + d.getUTCSeconds());
  }
  private nextMidnight(t: SimulationTime): SimulationTime { return this.midnightAtOrBefore(t) + TIME.DAY; }
  private physiology() { const p = this.world.optionalModule("physiology"); if (!p) throw new Error("Pokémon lives need the physiology module."); return p; }
  private biology() { const b = this.world.optionalModule("biology"); if (!b) throw new Error("Pokémon lives need the biology module."); return b; }
  private schedule(): void {
    if (this.world.events.getPending().some(x => x.type === TICK)) return;
    const now = this.world.getTime();
    this.world.events.schedule({ type: TICK, kind: "recurring", dueAt: this.nextMidnight(now), repeatEvery: TIME.DAY, entityIds: [] });
  }
}
