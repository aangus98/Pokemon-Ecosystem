/** Phase II.7.6 — tactical encounters.
 *
 * Encounters are fought on a grid of terrain, by bodies (II.7.2) with the
 * abilities and locomotion their biology gives them (II.7.1):
 *
 * - **Position, distance and movement.** Each round a participant can move up
 *   to a fixed budget. Entering a cell costs the terrain's cost for the best
 *   way the animal moves there, scaled by how good it is at that movement, so
 *   a swimmer is quick in water and slow on land, and rock is closed to
 *   anything that cannot climb or fly.
 * - **Cover and line of sight.** Terrain gives cover that lowers the chance of
 *   being hit; full cover puts a target out of reach, and rock blocks sight.
 * - **Abilities, without a cap.** A participant may use every combat-relevant
 *   ability its body has, plus a basic strike. Using an ability builds
 *   proficiency in it, which improves accuracy and force. Some abilities need
 *   water or a terrain.
 * - **Injury matters.** Hits become injuries in the body. A hurt attacker hits
 *   less often and less hard, and a badly hurt one retreats or goes down.
 * - **Type interactions** resolve only from verified, uncontested official
 *   claims in a foundation register (II.4.1); otherwise they are neutral and
 *   reported as unresolved.
 * - **No forced involvement.** A companion enters and acts only through a
 *   welfare request (II.7.5), so it can decline; a wild Pokémon joins only if
 *   its temperament and body allow; any participant can retreat off the edge
 *   of the field, and tired ones may refuse to act.
 *
 * Rounds are resolved deterministically from the world seed, the encounter
 * and the round, so the same orders always produce the same result. Tuning in
 * `data/tactics.json` is original design. */
import tacticsData from "../data/tactics.json" with { type: "json" };
import registerData from "../data/canon-source-register.json" with { type: "json" };
import { validateFoundationRegister } from "../engine/foundation-sources.js";
import type { FoundationRegister } from "../engine/foundation-sources.js";
import { EntityType } from "../engine/types.js";
import type { EntityId } from "../engine/types.js";
import type { WorldState } from "../saves/worldstate.js";
import type { Movement as Mode } from "./biology.js";

type TerrainKind = "open" | "shallows" | "water" | "mud" | "reeds" | "rock";
interface TerrainSpec { readonly cost: Partial<Record<Mode, number>>; readonly cover: number; readonly water: boolean; readonly blocksSight: boolean }
interface AbilitySpec { readonly use: "attack" | "screen"; readonly range?: number; readonly power?: number; readonly accuracy?: number; readonly cover?: number; readonly needsWater?: boolean; readonly needsTerrain?: TerrainKind; readonly description: string }
const DATA = tacticsData as unknown as { terrain: Record<TerrainKind, TerrainSpec>; movementPerRound: number; retreatHealth: number; abilities: Record<string, AbilitySpec> };
const LETTERS: Record<string, TerrainKind> = { ".": "open", s: "shallows", w: "water", m: "mud", r: "reeds", "#": "rock" };
const DOWN_HEALTH = 20, MAX_ROUNDS = 100;

export type Risk = "low" | "high";
export type Order =
  | { readonly kind: "move"; readonly x: number; readonly y: number }
  | { readonly kind: "ability"; readonly abilityId: string; readonly targetId: EntityId }
  | { readonly kind: "retreat" }
  | { readonly kind: "hold" };
export interface Participant {
  readonly pokemonId: EntityId;
  readonly side: string;
  readonly handlerId: EntityId | null;
  readonly x: number;
  readonly y: number;
  readonly status: "active" | "declined" | "retreated" | "down";
  /** Extra cover from a screening ability, until its next turn. */
  readonly screen: number;
  readonly reasons: readonly string[];
}
export interface LogEntry {
  readonly round: number;
  readonly actorId: EntityId;
  readonly action: "move" | "ability" | "retreat" | "hold" | "refused" | "down";
  readonly detail: string;
  readonly by: "order" | "own";
  readonly targetId?: EntityId;
  readonly abilityId?: string;
  readonly chance?: number;
  readonly hit?: boolean;
  readonly severity?: number;
  readonly types?: "official" | "unresolved";
  readonly to?: readonly [number, number];
}
export interface Encounter {
  readonly id: string;
  readonly risk: Risk;
  readonly terrain: readonly string[];
  readonly round: number;
  readonly status: "active" | "ended";
  readonly winner: string | null;
  readonly participants: readonly Participant[];
  readonly log: readonly LogEntry[];
}
export interface TacticsSnapshot { readonly register: FoundationRegister | null; readonly encounters: readonly Encounter[]; readonly uses: Readonly<Record<string, number>> }

type TacticsWorld = Pick<WorldState, "entities" | "getTime" | "optionalModule" | "random">;
const object = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
const cheb = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

export class TacticsSystem {
  private encounters = new Map<string, Encounter>();
  private uses = new Map<string, number>();
  private register: FoundationRegister | null = null;

  constructor(private readonly world: TacticsWorld) {}

  // ---------------------------------------------------------------- setting up

  /** Set up an encounter. Each Pokémon decides whether to take part; nobody is forced in. */
  begin(o: { id: string; terrain: readonly string[]; risk: Risk; participants: readonly { pokemonId: EntityId; side: string; x: number; y: number; handlerId?: EntityId }[] }): Encounter {
    if (typeof o.id !== "string" || !o.id.trim() || this.encounters.has(o.id) || !["low", "high"].includes(o.risk) || !this.validTerrain(o.terrain) || !Array.isArray(o.participants))
      throw new Error("Invalid encounter.");
    const physiology = this.physiology(), seen = new Set<string>(), participants: Participant[] = [];
    for (const p of o.participants) {
      const cell = `${p.x},${p.y}`;
      if (this.world.entities.get(p?.pokemonId)?.type !== EntityType.POKEMON || !physiology.hasBody(p.pokemonId) || participants.some(q => q.pokemonId === p.pokemonId) ||
        typeof p.side !== "string" || !p.side.trim() || !this.inside(o.terrain, p.x, p.y) || seen.has(cell) || this.stepCost(p.pokemonId, this.kind(o.terrain, p.x, p.y)) === Infinity)
        throw new Error("Each participant needs a body and its own cell it can stand in.");
      seen.add(cell);
      const reasons = this.consent(p.pokemonId, p.handlerId ?? null, o.risk);
      participants.push({ pokemonId: p.pokemonId, side: p.side, handlerId: p.handlerId ?? null, x: p.x, y: p.y, status: reasons.length ? "declined" : "active", screen: 0, reasons });
    }
    const e: Encounter = { id: o.id, risk: o.risk, terrain: [...o.terrain], round: 0, status: "active", winner: null, participants, log: [] };
    this.encounters.set(o.id, this.settle(e));
    return structuredClone(this.encounters.get(o.id)!);
  }

  /** Use a foundation register for type interactions. Only verified official claims count. */
  useRegister(register: FoundationRegister): void {
    this.register = structuredClone(validateFoundationRegister(register));
  }

  // ---------------------------------------------------------------- fighting

  /** Resolve one round. Ordered participants try their orders; the rest act for themselves. */
  round(encounterId: string, orders: Readonly<Record<EntityId, Order>> = {}): LogEntry[] {
    let e = this.require(encounterId);
    if (e.status !== "active") throw new Error("The encounter is over.");
    const round = e.round + 1, out: LogEntry[] = [];
    if (Object.keys(orders).some(k => e.participants.find(p => p.pokemonId === k)?.status !== "active")) throw new Error("Orders for a Pokémon not in the fight.");
    const index = (p: Participant) => e.participants.findIndex(q => q.pokemonId === p.pokemonId);
    const order = e.participants.filter(p => p.status === "active").sort((a, b) => this.initiative(e, b) - this.initiative(e, a) || a.side.localeCompare(b.side) || index(a) - index(b));
    for (const { pokemonId } of order) {
      e = this.encounters.get(encounterId)!;
      const me = e.participants.find(p => p.pokemonId === pokemonId)!;
      if (me.status !== "active" || e.status !== "active") continue;
      this.update(encounterId, pokemonId, { screen: 0 });
      const given = orders[pokemonId];
      const entry = given ? this.obey(encounterId, me, given, round) : this.decide(encounterId, me, round);
      out.push(entry);
      this.encounters.set(encounterId, this.settle({ ...this.encounters.get(encounterId)!, log: [...this.encounters.get(encounterId)!.log, entry] }));
    }
    const after = this.encounters.get(encounterId)!;
    this.encounters.set(encounterId, this.settle({ ...after, round, ...(round >= MAX_ROUNDS && after.status === "active" ? { status: "ended" as const, winner: null } : {}) }));
    return structuredClone(out);
  }

  /** End it now, as a referee or the parties may; nobody wins by it. */
  stop(encounterId: string): Encounter {
    const e = this.require(encounterId);
    if (e.status === "active") this.encounters.set(encounterId, { ...e, status: "ended", winner: null });
    return this.encounter(encounterId)!;
  }

  /** Run rounds until it ends, everyone acting for themselves. */
  resolve(encounterId: string): Encounter {
    while (this.require(encounterId).status === "active") this.round(encounterId);
    return this.encounter(encounterId)!;
  }

  // ---------------------------------------------------------------- reading

  encounter(encounterId: string): Encounter | undefined {
    return structuredClone(this.encounters.get(encounterId));
  }

  /** Practice in an ability, 0–100. */
  proficiency(pokemonId: EntityId, abilityId: string): number {
    return Math.min(100, 2 * (this.uses.get(`${pokemonId}|${abilityId}`) ?? 0));
  }

  /** Every combat ability its body allows. There is no fixed number. */
  abilitiesOf(pokemonId: EntityId): string[] {
    const species = this.physiology().state(pokemonId).speciesId, biology = this.biology();
    return Object.keys(DATA.abilities).filter(id => id === "strike" || biology.canUse(species, id));
  }

  /** How effective an ability is against a species, from verified claims only. */
  typeMultiplier(abilityId: string, targetSpeciesId: string): { multiplier: number; status: "official" | "unresolved" } {
    const register = this.register ?? (registerData as unknown as FoundationRegister);
    const claims = validateFoundationRegister(register).claims;
    const single = (subject: string, predicate: string) => {
      const c = claims.filter(x => x.subject === subject && x.predicate === predicate);
      const values = new Set(c.map(x => x.value.trim()));
      return c.length && c.every(x => x.category === "official") && values.size === 1 ? [...values][0]! : null;
    };
    const element = single(`ability:${abilityId}`, "combat.element")?.toLowerCase();
    const target = this.biology().elementsOf(targetSpeciesId, register);
    if (!element || target.status !== "official") return { multiplier: 1, status: "unresolved" };
    let multiplier = 1;
    for (const t of target.types) {
      const v = single(`element:${element}`, `combat.effectiveness:${t.toLowerCase()}`);
      if (v === null || !Number.isFinite(Number(v)) || Number(v) < 0) return { multiplier: 1, status: "unresolved" };
      multiplier *= Number(v);
    }
    return { multiplier, status: "official" };
  }

  // ---------------------------------------------------------------- persistence

  isEmpty(): boolean {
    return !this.encounters.size && !this.uses.size && this.register === null;
  }

  exportSnapshot(): TacticsSnapshot {
    return structuredClone({ register: this.register, encounters: [...this.encounters.values()], uses: Object.fromEntries(this.uses) });
  }

  restore(s: unknown): void {
    if (!object(s) || !Array.isArray(s.encounters) || !object(s.uses)) throw new Error("Invalid saved tactics.");
    const encounters = new Map<string, Encounter>();
    for (const e of s.encounters as Encounter[]) {
      if (!object(e) || encounters.has(e.id) || !this.validTerrain(e.terrain) || !Array.isArray(e.participants) || !Array.isArray(e.log) || !["active", "ended"].includes(e.status) ||
        e.participants.some(p => this.world.entities.get(p.pokemonId)?.type !== EntityType.POKEMON))
        throw new Error("Invalid saved encounter.");
      encounters.set(e.id, structuredClone(e));
    }
    if (Object.values(s.uses).some(n => !Number.isSafeInteger(n) || (n as number) < 0)) throw new Error("Invalid saved proficiency.");
    this.register = s.register ? structuredClone(validateFoundationRegister(s.register as FoundationRegister)) : null;
    this.encounters = encounters;
    this.uses = new Map(Object.entries(s.uses as Record<string, number>));
  }

  // ---------------------------------------------------------------- choosing and acting

  private consent(pokemonId: EntityId, handlerId: EntityId | null, risk: Risk): string[] {
    if (handlerId) {
      const welfare = this.world.optionalModule("welfare");
      if (!welfare) return ["No way to ask it."];
      const d = welfare.request(pokemonId, { handlerId, task: "Enter an encounter", intensity: 1, durationMinutes: 1, risk });
      return d.decision === "cooperate" ? [] : [...d.reasons];
    }
    const blockers = this.physiology().exertionBlockers(pokemonId, { intensity: 1, durationMinutes: 1 });
    if (blockers.length) return blockers;
    const mind = this.world.optionalModule("cognition")?.getMind(pokemonId);
    if (mind && mind.traits.aggression + mind.traits.boldness < 100) return ["Avoids the fight."];
    return [];
  }

  private obey(id: string, me: Participant, o: Order, round: number): LogEntry {
    const base = { round, actorId: me.pokemonId, by: "order" as const };
    if (o.kind === "hold") return { ...base, action: "hold", detail: "Holds its position." };
    if (o.kind === "retreat") return this.retreat(id, me, round, "order");
    // A handler's order is a request; it may be declined.
    const asked = this.ask(me, o.kind === "ability" ? `Use ${o.abilityId}` : "Move", o.kind === "ability" ? 2 : 1, o.kind === "ability" && o.abilityId !== "strike" ? o.abilityId : undefined, this.require(id).risk);
    if (asked.length) return { ...base, action: "refused", detail: asked.join(" ") };
    if (o.kind === "move") return this.move(id, me, o, round, "order");
    const target = this.require(id).participants.find(p => p.pokemonId === o.targetId);
    if (!target || target.status !== "active" || target.side === me.side) return { ...base, action: "hold", detail: "No such opponent." };
    return this.attack(id, me, target, o.abilityId, round, "order");
  }

  private decide(id: string, me: Participant, round: number): LogEntry {
    const s = this.physiology().state(me.pokemonId), e = this.require(id);
    if (s.health < DATA.retreatHealth || s.conditions.some(c => c.kind === "injury" && c.severity >= 50)) return this.retreat(id, me, round, "own");
    const enemies = e.participants.filter(p => p.status === "active" && p.side !== me.side).sort((a, b) => cheb(me, a) - cheb(me, b) || this.slot(e, a) - this.slot(e, b));
    const target = enemies[0];
    if (!target) return { round, actorId: me.pokemonId, by: "own", action: "hold", detail: "No opponent." };
    const best = this.abilitiesOf(me.pokemonId).filter(a => DATA.abilities[a]!.use === "attack")
      .map(a => ({ a, t: enemies.find(t => this.chance(e, me, t, a) > 0), v: 0 }))
      .map(x => ({ ...x, v: x.t ? this.chance(e, me, x.t, x.a) * DATA.abilities[x.a]!.power! * this.typeMultiplier(x.a, this.physiology().state(x.t.pokemonId).speciesId).multiplier : 0 }))
      .filter(x => x.v > 0).sort((x, y) => y.v - x.v || x.a.localeCompare(y.a))[0];
    // Its own body has the last word: spent, it falls back rather than fight on.
    const effort = this.physiology().exert(me.pokemonId, { intensity: best ? 2 : 1, durationMinutes: 1, ...(best && best.a !== "strike" && { abilityId: best.a }) });
    if (effort.status === "refused") return this.retreat(id, me, round, "own");
    return best ? this.attack(id, me, best.t!, best.a, round, "own") : this.move(id, me, target, round, "own");
  }

  private ask(me: Participant, task: string, intensity: 1 | 2, abilityId: string | undefined, risk: Risk): string[] {
    if (!me.handlerId) {
      const r = this.physiology().exert(me.pokemonId, { intensity, durationMinutes: 1, ...(abilityId && { abilityId }) });
      return r.status === "refused" ? [...r.reasons] : [];
    }
    const d = this.world.optionalModule("welfare")!.request(me.pokemonId, { handlerId: me.handlerId, task, intensity, durationMinutes: 1, ...(abilityId && { abilityId }), risk });
    return d.decision === "cooperate" ? [] : [...d.reasons];
  }

  private attack(id: string, me: Participant, target: Participant, abilityId: string, round: number, by: "order" | "own"): LogEntry {
    const e = this.require(id), spec = DATA.abilities[abilityId], base = { round, actorId: me.pokemonId, by, abilityId, targetId: target.pokemonId };
    if (!spec || !this.abilitiesOf(me.pokemonId).includes(abilityId)) return { ...base, action: "hold", detail: "Its body cannot do that." };
    if (spec.use === "screen") {
      if (spec.needsTerrain && this.kind(e.terrain, me.x, me.y) !== spec.needsTerrain) return { ...base, action: "hold", detail: `Needs ${spec.needsTerrain}.` };
      this.practise(me.pokemonId, abilityId);
      this.update(id, me.pokemonId, { screen: spec.cover! });
      return { ...base, action: "ability", detail: spec.description };
    }
    const chance = this.chance(e, me, target, abilityId);
    if (chance <= 0) return { ...base, action: "hold", detail: "Out of reach." };
    this.practise(me.pokemonId, abilityId);
    const seed = this.world.random.getSeed(), hit = hash(`${seed}:${id}:${round}:${this.slot(e, me)}:${this.slot(e, target)}:${abilityId}`) % 100 < chance;
    const types = this.typeMultiplier(abilityId, this.physiology().state(target.pokemonId).speciesId);
    if (!hit) return { ...base, action: "ability", detail: "Missed.", chance, hit, types: types.status };
    const health = this.physiology().state(me.pokemonId).health;
    const severity = Math.max(1, Math.min(100, Math.round(spec.power! * (1 + this.proficiency(me.pokemonId, abilityId) / 200) * health / 100 * types.multiplier)));
    if (types.multiplier > 0) this.physiology().injure(target.pokemonId, { name: "Wound", severity, cause: `encounter:${id}` });
    if (this.physiology().state(target.pokemonId).health < DOWN_HEALTH) this.update(id, target.pokemonId, { status: "down" });
    return { ...base, action: "ability", detail: "Hit.", chance, hit, severity: types.multiplier > 0 ? severity : 0, types: types.status };
  }

  private move(id: string, me: Participant, goal: { x: number; y: number }, round: number, by: "order" | "own"): LogEntry {
    const e = this.require(id), reach = this.reach(e, me), within = [...reach.entries()].filter(([, c]) => c <= DATA.movementPerRound);
    const [best] = within.map(([k]) => k.split(",").map(Number) as [number, number])
      .sort((a, b) => cheb({ x: a[0], y: a[1] }, goal) - cheb({ x: b[0], y: b[1] }, goal) || reach.get(a.join(","))! - reach.get(b.join(","))! || a[1] - b[1] || a[0] - b[0]);
    if (!best || (best[0] === me.x && best[1] === me.y)) return { round, actorId: me.pokemonId, by, action: "hold", detail: "Cannot get closer." };
    this.update(id, me.pokemonId, { x: best[0], y: best[1] });
    return { round, actorId: me.pokemonId, by, action: "move", detail: `Moves through ${this.kind(e.terrain, best[0], best[1])}.`, to: best };
  }

  /** Make for the nearest edge; leaving the field takes no effort it cannot give. */
  private retreat(id: string, me: Participant, round: number, by: "order" | "own"): LogEntry {
    const e = this.require(id), w = e.terrain[0]!.length, h = e.terrain.length;
    const edge = (x: number, y: number) => Math.min(x, y, w - 1 - x, h - 1 - y);
    if (edge(me.x, me.y) > 0) {
      const reach = this.reach(e, me), within = [...reach.entries()].filter(([, c]) => c <= DATA.movementPerRound).map(([k]) => k.split(",").map(Number) as [number, number]);
      const [best] = within.sort((a, b) => edge(a[0], a[1]) - edge(b[0], b[1]) || reach.get(a.join(","))! - reach.get(b.join(","))! || a[1] - b[1] || a[0] - b[0]);
      if (best) this.update(id, me.pokemonId, { x: best[0], y: best[1] });
    }
    const now = this.require(id).participants.find(p => p.pokemonId === me.pokemonId)!;
    const out = edge(now.x, now.y) === 0;
    if (out) this.update(id, me.pokemonId, { status: "retreated" });
    return { round, actorId: me.pokemonId, by, action: "retreat", detail: out ? "Leaves the field." : "Falls back.", to: [now.x, now.y] };
  }

  // ---------------------------------------------------------------- the field

  private chance(e: Encounter, me: Participant, target: Participant, abilityId: string): number {
    const spec = DATA.abilities[abilityId]!, d = cheb(me, target);
    if (spec.use !== "attack" || d > spec.range! || (spec.needsWater && !DATA.terrain[this.kind(e.terrain, me.x, me.y)].water) || !this.sight(e, me, target)) return 0;
    const cover = Math.max(DATA.terrain[this.kind(e.terrain, target.x, target.y)].cover, target.screen);
    if (cover >= 100) return 0;
    const health = this.physiology().state(me.pokemonId).health;
    return Math.max(5, Math.min(95, spec.accuracy! + Math.floor(this.proficiency(me.pokemonId, abilityId) / 5) - cover - (d > Math.ceil(spec.range! / 2) ? 10 : 0) - Math.floor((100 - health) / 4)));
  }

  private sight(e: Encounter, a: { x: number; y: number }, b: { x: number; y: number }): boolean {
    const steps = cheb(a, b);
    for (let i = 1; i < steps; i++) {
      const x = Math.round(a.x + (b.x - a.x) * i / steps), y = Math.round(a.y + (b.y - a.y) * i / steps);
      if (DATA.terrain[this.kind(e.terrain, x, y)].blocksSight) return false;
    }
    return true;
  }

  /** Cheapest cost to every cell it can reach, avoiding cells others hold. */
  private reach(e: Encounter, me: Participant): Map<string, number> {
    const held = new Set(e.participants.filter(p => p.status === "active" && p.pokemonId !== me.pokemonId).map(p => `${p.x},${p.y}`));
    const best = new Map<string, number>([[`${me.x},${me.y}`, 0]]), queue: [number, number, number][] = [[0, me.x, me.y]];
    while (queue.length) {
      queue.sort((a, b) => a[0] - b[0] || a[2] - b[2] || a[1] - b[1]);
      const [c, x, y] = queue.shift()!;
      if (c > (best.get(`${x},${y}`) ?? Infinity) || c > DATA.movementPerRound) continue;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy, k = `${nx},${ny}`;
        if ((!dx && !dy) || !this.inside(e.terrain, nx, ny) || held.has(k)) continue;
        const n = c + this.stepCost(me.pokemonId, this.kind(e.terrain, nx, ny));
        if (n < (best.get(k) ?? Infinity)) { best.set(k, n); queue.push([n, nx, ny]); }
      }
    }
    return best;
  }

  private stepCost(pokemonId: EntityId, kind: TerrainKind): number {
    const species = this.physiology().state(pokemonId).speciesId, biology = this.biology();
    let best = Infinity;
    for (const [mode, cost] of Object.entries(DATA.terrain[kind].cost) as [Mode, number][]) {
      const skill = biology.movement(species, mode);
      if (skill > 0) best = Math.min(best, cost * 50 / skill);
    }
    return Math.round(best * 100) / 100;
  }

  private initiative(e: Encounter, p: Participant): number {
    const species = this.physiology().state(p.pokemonId).speciesId, kind = this.kind(e.terrain, p.x, p.y);
    return Math.max(0, ...(Object.keys(DATA.terrain[kind].cost) as Mode[]).map(m => this.biology().movement(species, m)));
  }

  /** Its place in the line-up: stable across saves and worlds, unlike entity ids. */
  private slot(e: Encounter, p: Participant): number {
    return e.participants.findIndex(q => q.pokemonId === p.pokemonId);
  }

  private practise(pokemonId: EntityId, abilityId: string): void {
    const k = `${pokemonId}|${abilityId}`;
    this.uses.set(k, (this.uses.get(k) ?? 0) + 1);
  }

  private settle(e: Encounter): Encounter {
    if (e.status !== "active") return e;
    const sides = new Set(e.participants.filter(p => p.status === "active").map(p => p.side));
    return sides.size <= 1 ? { ...e, status: "ended", winner: sides.size ? [...sides][0]! : null } : e;
  }

  private update(id: string, pokemonId: EntityId, change: Partial<Participant>): void {
    const e = this.require(id);
    this.encounters.set(id, { ...e, participants: e.participants.map(p => p.pokemonId === pokemonId ? { ...p, ...change } : p) });
  }

  private kind(terrain: readonly string[], x: number, y: number): TerrainKind {
    return LETTERS[terrain[y]![x]!]!;
  }

  private inside(terrain: readonly string[], x: number, y: number): boolean {
    return Number.isInteger(x) && Number.isInteger(y) && y >= 0 && y < terrain.length && x >= 0 && x < terrain[0]!.length;
  }

  private validTerrain(t: unknown): t is string[] {
    return Array.isArray(t) && t.length >= 2 && t.length <= 40 && t.every(r => typeof r === "string" && r.length === (t[0] as string).length && r.length >= 2 && r.length <= 40 && [...r].every(c => c in LETTERS));
  }

  private require(id: string): Encounter {
    const e = this.encounters.get(id);
    if (!e) throw new Error("No such encounter.");
    return e;
  }

  private biology() {
    const b = this.world.optionalModule("biology");
    if (!b) throw new Error("Tactics need the biology module.");
    return b;
  }

  private physiology() {
    const p = this.world.optionalModule("physiology");
    if (!p) throw new Error("Tactics need the physiology module.");
    return p;
  }
}
