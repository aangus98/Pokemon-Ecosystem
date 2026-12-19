/** Phase II.7.7 — regulated competition.
 *
 * - **Rules must protect participants.** A competition is only accepted when
 *   its rules keep it safe: bouts are low-risk, stop well before serious harm
 *   and are short; every entrant needs a recent veterinary clearance (II.7.7
 *   medicine), enough health and little fatigue.
 * - **Entry is the Pokémon's choice too.** Its custodian enters it, and it is
 *   asked through a welfare request (II.7.5); it may decline.
 * - **Bouts** are tactical encounters (II.7.6) watched by a referee, who stops
 *   the bout as soon as either side is hurt past the rules' limit. A retreat
 *   concedes. Otherwise the healthier side wins on points.
 * - **Skills contests** test noncombat abilities and ways of moving, such as
 *   soaring, swimming or burrowing. Scores come from the body's skill, practice,
 *   freshness and health, with a little seeded variation. Training builds
 *   practice and is itself a request the Pokémon can decline.
 * - Results and standings are kept, so companions build a record in the
 *   wider world. */
import { EntityType } from "../engine/types.js";
import type { EntityId, SimulationTime } from "../engine/types.js";
import type { WorldState } from "../saves/worldstate.js";
import { MOVEMENT } from "./biology.js";
import type { Movement } from "./biology.js";

export interface Rules {
  /** Clearance must be no older than this many days. */
  readonly clearanceDays: number;
  readonly minHealth: number;
  readonly maxFatigue: number;
  /** Bouts: the referee stops it when a side's health falls below this. */
  readonly stopHealth?: number;
  readonly maxRounds?: number;
  /** Skills contests: each event tests a way of moving or a noncombat ability. */
  readonly events?: readonly { readonly id: string; readonly mode?: Movement; readonly abilityId?: string }[];
}
export interface Competition { readonly id: string; readonly kind: "bout" | "skills"; readonly venueId: EntityId; readonly officialId: EntityId; readonly rules: Rules }
export interface Entry { readonly pokemonId: EntityId; readonly handlerId: EntityId; readonly at: SimulationTime; readonly status: "accepted" | "rejected"; readonly reasons: readonly string[] }
export interface Result {
  readonly competitionId: string;
  readonly at: SimulationTime;
  readonly kind: "bout" | "skills";
  readonly placings: readonly { readonly pokemonId: EntityId; readonly place: number; readonly score: number; readonly note: string }[];
  readonly stoppedBy?: "referee" | "retreat" | "points" | "declined";
  readonly encounterId?: string;
}
export interface CompetitionSnapshot { readonly competitions: readonly Competition[]; readonly entries: Readonly<Record<string, readonly Entry[]>>; readonly results: readonly Result[]; readonly practice: Readonly<Record<string, number>> }

type CompetitionWorld = Pick<WorldState, "entities" | "getTime" | "optionalModule" | "random">;
const object = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
const NONCOMBAT = ["locomotor", "physiological", "foraging"];
const BOUT_FIELD = ["......", "......", "......"];

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

export class CompetitionSystem {
  private competitions = new Map<string, Competition>();
  private entries = new Map<string, Entry[]>();
  private results: Result[] = [];
  private practice = new Map<string, number>();

  constructor(private readonly world: CompetitionWorld) {}

  /** Every way the rules would leave participants unprotected. Empty means acceptable. */
  checkRules(kind: "bout" | "skills", r: Rules): string[] {
    const out: string[] = [];
    if (!object(r) || !Number.isInteger(r.clearanceDays) || r.clearanceDays < 1 || r.clearanceDays > 30) out.push("Entrants need a veterinary clearance from the last 30 days.");
    if (!Number.isInteger(r?.minHealth) || r.minHealth < 70 || r.minHealth > 100) out.push("Entrants must be at least 70 healthy.");
    if (!Number.isInteger(r?.maxFatigue) || r.maxFatigue < 0 || r.maxFatigue > 50) out.push("Entrants must be fresh (fatigue 50 or less).");
    if (kind === "bout") {
      if (!Number.isInteger(r?.stopHealth) || r.stopHealth! < 50 || r.stopHealth! >= (r?.minHealth ?? 0)) out.push("The referee must stop a bout before health falls below 50.");
      if (!Number.isInteger(r?.maxRounds) || r.maxRounds! < 1 || r.maxRounds! > 20) out.push("A bout lasts 1 to 20 rounds.");
    } else if (!Array.isArray(r?.events) || !r.events.length || r.events.some(e => !object(e) || typeof e.id !== "string" || !e.id.trim() || (e.mode === undefined) === (e.abilityId === undefined) ||
      (e.mode !== undefined && !MOVEMENT.includes(e.mode as Movement)))) out.push("A skills contest needs events, each a way of moving or an ability.");
    return out;
  }

  define(c: Competition): Competition {
    if (!object(c) || typeof c.id !== "string" || !c.id.trim() || this.competitions.has(c.id) || !["bout", "skills"].includes(c.kind) ||
      this.world.entities.get(c.officialId)?.type !== EntityType.HUMAN || !this.world.entities.get(c.venueId)) throw new Error("Invalid competition.");
    const problems = this.checkRules(c.kind, c.rules);
    if (problems.length) throw new Error(`Rules must protect participants: ${problems.join(" ")}`);
    if (c.kind === "skills") for (const e of c.rules.events!) if (e.abilityId !== undefined && !this.noncombat(e.abilityId)) throw new Error("Skills events test noncombat abilities only.");
    this.competitions.set(c.id, structuredClone(c));
    this.entries.set(c.id, []);
    return structuredClone(c);
  }

  /** Enter a Pokémon. Its custodian enters it, a vet must have cleared it, and it must agree. */
  enter(competitionId: string, o: { pokemonId: EntityId; handlerId: EntityId }): Entry {
    const c = this.require(competitionId), r = c.rules, reasons: string[] = [], now = this.world.getTime();
    const physiology = this.world.optionalModule("physiology")!, welfare = this.world.optionalModule("welfare"), medicine = this.world.optionalModule("medicine");
    if (!physiology.hasBody(o.pokemonId)) throw new Error("It has no established body.");
    if (this.entries.get(competitionId)!.some(e => e.pokemonId === o.pokemonId && e.status === "accepted")) throw new Error("Already entered.");
    if (welfare?.custody(o.pokemonId).custodianId !== o.handlerId) reasons.push("Only its custodian can enter it.");
    const cleared = medicine?.lastClearance(o.pokemonId) ?? null;
    if (cleared === null || now - cleared > r.clearanceDays * 86400) reasons.push(`Needs a veterinary clearance from the last ${r.clearanceDays} days.`);
    const s = physiology.state(o.pokemonId);
    if (s.health < r.minHealth) reasons.push(`Health ${s.health} is below ${r.minHealth}.`);
    if (s.fatigue > r.maxFatigue) reasons.push(`Too tired to compete (fatigue ${Math.round(s.fatigue)}).`);
    if (!reasons.length && welfare) {
      const d = welfare.request(o.pokemonId, { handlerId: o.handlerId, task: `Compete in ${competitionId}`, intensity: 1, durationMinutes: 1, risk: "low" });
      if (d.decision === "decline") reasons.push(...d.reasons);
    }
    const entry: Entry = { pokemonId: o.pokemonId, handlerId: o.handlerId, at: now, status: reasons.length ? "rejected" : "accepted", reasons };
    this.entries.set(competitionId, [...this.entries.get(competitionId)!, entry]);
    return structuredClone(entry);
  }

  /** A refereed bout between two accepted entrants. */
  bout(competitionId: string, a: EntityId, b: EntityId): Result {
    const c = this.require(competitionId), tactics = this.world.optionalModule("tactics"), physiology = this.world.optionalModule("physiology")!;
    if (c.kind !== "bout" || !tactics) throw new Error("Not a bout.");
    const entry = (id: EntityId) => this.entries.get(competitionId)!.find(e => e.pokemonId === id && e.status === "accepted");
    if (a === b || !entry(a) || !entry(b)) throw new Error("Both must be accepted entrants.");
    const encounterId = `${competitionId}:bout:${this.results.filter(r => r.competitionId === competitionId).length + 1}`;
    const e = tactics.begin({ id: encounterId, terrain: BOUT_FIELD, risk: "low", participants: [
      { pokemonId: a, side: "a", x: 1, y: 1, handlerId: entry(a)!.handlerId }, { pokemonId: b, side: "b", x: 4, y: 1, handlerId: entry(b)!.handlerId }] });
    const finish = (stoppedBy: Result["stoppedBy"], winner: EntityId | null, note: string) => {
      const loser = winner === a ? b : a, score = (id: EntityId) => physiology.state(id).health;
      const placings = winner ? [{ pokemonId: winner, place: 1, score: score(winner), note }, { pokemonId: loser, place: 2, score: score(loser), note: "" }]
        : [a, b].map(id => ({ pokemonId: id, place: 1, score: score(id), note }));
      if (tactics.encounter(encounterId)!.status === "active") tactics.stop(encounterId);
      return this.record({ competitionId, at: this.world.getTime(), kind: "bout", placings, stoppedBy, encounterId });
    };
    const declined = e.participants.filter(p => p.status === "declined").map(p => p.pokemonId);
    if (declined.length) return finish("declined", declined.length === 2 ? null : declined.includes(a) ? b : a, "The other declined to fight.");
    for (let round = 1; round <= c.rules.maxRounds!; round++) {
      tactics.round(encounterId);
      const now = tactics.encounter(encounterId)!, side = (id: EntityId) => now.participants.find(p => p.pokemonId === id)!;
      // The referee watches each round and stops the bout before anyone is seriously hurt.
      const hurt = [a, b].filter(id => physiology.state(id).health < c.rules.stopHealth!);
      if (hurt.length) return finish("referee", hurt.length === 2 ? null : hurt.includes(a) ? b : a, "Stopped by the referee.");
      const left = [a, b].filter(id => side(id).status === "retreated");
      if (left.length) return finish("retreat", left.length === 2 ? null : left.includes(a) ? b : a, "The other withdrew.");
    }
    const [ha, hb] = [physiology.state(a).health, physiology.state(b).health];
    return finish("points", ha === hb ? null : ha > hb ? a : b, "On points.");
  }

  /** A skills contest among all accepted entrants. */
  skills(competitionId: string): Result {
    const c = this.require(competitionId), physiology = this.world.optionalModule("physiology")!, biology = this.world.optionalModule("biology")!;
    if (c.kind !== "skills") throw new Error("Not a skills contest.");
    const entrants = this.entries.get(competitionId)!.filter(e => e.status === "accepted").map(e => e.pokemonId);
    const seed = this.world.random.getSeed(), totals = new Map<EntityId, { score: number; notes: string[] }>(entrants.map(id => [id, { score: 0, notes: [] }]));
    for (const ev of c.rules.events!) entrants.forEach((id, slot) => {
      const s = physiology.state(id), t = totals.get(id)!, skill = ev.mode ? `mode:${ev.mode}` : `ability:${ev.abilityId}`;
      const base = ev.mode ? biology.movement(s.speciesId, ev.mode) : biology.canUse(s.speciesId, ev.abilityId!) ? 50 : 0;
      if (!base) { t.notes.push(`${ev.id}: cannot.`); return; }
      const effort = physiology.exert(id, { intensity: 1, durationMinutes: 10, ...(ev.abilityId && { abilityId: ev.abilityId }) });
      if (effort.status === "refused") { t.notes.push(`${ev.id}: scratched (${effort.reasons.join(" ")})`); return; }
      const score = Math.max(0, Math.round(base + this.practised(id, skill) / 2 - s.fatigue / 4 - (100 - s.health) / 4 + (hash(`${seed}:${competitionId}:${ev.id}:${slot}`) % 11) - 5));
      t.score += score; t.notes.push(`${ev.id}: ${score}`);
    });
    const ranked = [...totals.entries()].sort((x, y) => y[1].score - x[1].score || entrants.indexOf(x[0]) - entrants.indexOf(y[0]));
    return this.record({ competitionId, at: this.world.getTime(), kind: "skills",
      placings: ranked.map(([pokemonId, t], i) => ({ pokemonId, place: i > 0 && ranked[i - 1]![1].score === t.score ? i : i + 1, score: t.score, note: t.notes.join(" ") })) });
  }

  /** Practise a noncombat ability or way of moving. The Pokémon may decline. */
  train(pokemonId: EntityId, o: { handlerId: EntityId; mode?: Movement; abilityId?: string }): { done: boolean; reasons: string[]; practice: number } {
    if ((o.mode === undefined) === (o.abilityId === undefined) || (o.mode !== undefined && !MOVEMENT.includes(o.mode)) || (o.abilityId !== undefined && !this.noncombat(o.abilityId)))
      throw new Error("Train one way of moving or one noncombat ability.");
    const welfare = this.world.optionalModule("welfare");
    if (!welfare) throw new Error("Training needs the welfare module.");
    const skill = o.mode ? `mode:${o.mode}` : `ability:${o.abilityId}`;
    const d = welfare.request(pokemonId, { handlerId: o.handlerId, task: `Practise ${o.mode ?? o.abilityId}`, intensity: 1, durationMinutes: 30, ...(o.abilityId && { abilityId: o.abilityId }), risk: "none" });
    if (d.decision === "decline") return { done: false, reasons: [...d.reasons], practice: this.practised(pokemonId, skill) };
    const k = `${pokemonId}|${skill}`;
    this.practice.set(k, (this.practice.get(k) ?? 0) + 2);
    return { done: true, reasons: [], practice: this.practised(pokemonId, skill) };
  }

  // ---------------------------------------------------------------- reading

  competition(id: string): Competition | undefined { return structuredClone(this.competitions.get(id)); }
  entriesFor(id: string): Entry[] { return structuredClone(this.entries.get(id) ?? []); }
  resultsFor(pokemonId?: EntityId): Result[] { return structuredClone(this.results.filter(r => !pokemonId || r.placings.some(p => p.pokemonId === pokemonId))); }
  practised(pokemonId: EntityId, skill: string): number { return Math.min(100, this.practice.get(`${pokemonId}|${skill}`) ?? 0); }

  // ---------------------------------------------------------------- persistence

  isEmpty(): boolean { return !this.competitions.size && !this.practice.size; }

  exportSnapshot(): CompetitionSnapshot {
    return structuredClone({ competitions: [...this.competitions.values()], entries: Object.fromEntries(this.entries), results: this.results, practice: Object.fromEntries(this.practice) });
  }

  restore(s: unknown): void {
    if (!object(s) || !Array.isArray(s.competitions) || !object(s.entries) || !Array.isArray(s.results) || !object(s.practice)) throw new Error("Invalid saved competitions.");
    const competitions = new Map<string, Competition>();
    for (const c of s.competitions as Competition[]) {
      if (!object(c) || competitions.has(c.id) || this.checkRules(c.kind, c.rules).length) throw new Error("Invalid saved competition.");
      competitions.set(c.id, structuredClone(c));
    }
    this.competitions = competitions;
    this.entries = new Map(Object.entries(structuredClone(s.entries as Record<string, Entry[]>)));
    this.results = structuredClone(s.results as Result[]);
    this.practice = new Map(Object.entries(s.practice as Record<string, number>));
  }

  private record(r: Result): Result {
    this.results.push(r);
    return structuredClone(r);
  }

  private noncombat(abilityId: string): boolean {
    const a = this.world.optionalModule("biology")!.findAbility(abilityId);
    return !!a && NONCOMBAT.includes(a.kind);
  }

  private require(id: string): Competition {
    const c = this.competitions.get(id);
    if (!c) throw new Error("No such competition.");
    return c;
  }
}
