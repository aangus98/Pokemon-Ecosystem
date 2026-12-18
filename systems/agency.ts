/** Phase II.6.3 — independent choices.
 *
 * People have agendas they keep, say no, and bargain:
 *
 * - **Agenda.** A person's time is taken by commitments: obligations authored
 *   for them, agreements they made, steps of their own plans, and (derived)
 *   the duty sessions of any office they hold. While a commitment runs, their
 *   routine and activity choices yield to it, and they go where it is.
 * - **Negotiation.** A request is made face to face. The person weighs it in
 *   character (II.6.1) and against their agenda, then agrees, refuses with
 *   their reasons, or counters: another time if they are busy, or a price — help
 *   with one of their own goals — if they are unpersuaded. Counters can be
 *   accepted, countered again or withdrawn; after a few rounds they stop.
 *   Help promised in return is a real promise, kept or missed (II.6.1 appraises it).
 * - **Pursuits.** A person works toward their own goals with no prompting: each
 *   day they fit the next step of a plan into their free waking hours, go and do
 *   it, and may ask someone else for something on the way — who may refuse.
 *
 * Every agreement, refusal, counter and step is remembered by the person. */
import { TIME } from "../engine/clock.js";
import type { JsonValue, WorldEvent } from "../engine/events.js";
import { EntityStatus, EntityType } from "../engine/types.js";
import type { EntityId, LocationId, SimulationTime } from "../engine/types.js";
import { canReachTime } from "../engine/validation.js";
import type { WorldState } from "../saves/worldstate.js";
import type { NeedId, Reason, ValueId } from "./psychology.js";

const PLAN = "agency.plan";
const START = "agency.commitment-start";
const END = "agency.commitment-end";
/** Requests from one person in one negotiation before the other stops listening. */
const MAX_ROUNDS = 3;
/** Attempts at a step before the plan is given up. */
const MAX_ATTEMPTS = 2;
const WAKING = { from: 8 * TIME.HOUR, to: 20 * TIME.HOUR } as const;
const DUTY_LENGTH = TIME.HOUR;
const LONGEST = 7 * TIME.DAY;
/** How far ahead someone looks for another time. */
const HORIZON = 7 * TIME.DAY;
const PLAN_AT = 6 * TIME.HOUR;

export interface Terms {
  readonly description: string;
  readonly serves?: readonly ValueId[];
  readonly offends?: readonly ValueId[];
  readonly advancesGoalIds?: readonly string[];
  readonly hindersGoalIds?: readonly string[];
  readonly premise?: { readonly topic: string; readonly text: string };
  readonly costs?: NeedId;
  readonly locationId: LocationId;
  readonly start: SimulationTime;
  readonly durationSeconds: number;
  /** What the asker gives in return, which they promise. */
  readonly offer?: { readonly description: string; readonly serves?: readonly ValueId[]; readonly advancesGoalIds?: readonly string[] };
}
export interface Commitment {
  readonly id: string;
  readonly npcId: EntityId;
  readonly start: SimulationTime;
  readonly end: SimulationTime;
  readonly locationId: LocationId;
  readonly activity: string;
  readonly source: "obligation" | "agreement" | "pursuit" | "duty";
  /** The negotiation, pursuit or responsibility behind it. */
  readonly ref: string | null;
  readonly status: "upcoming" | "underway" | "done" | "missed";
}
export interface Round {
  readonly by: EntityId;
  readonly at: SimulationTime;
  readonly move: "ask" | "counter_time" | "counter_terms" | "accept" | "refuse" | "withdraw";
  readonly terms: Terms | null;
  readonly reasons: readonly Reason[];
  readonly note: string;
}
export interface Negotiation {
  readonly id: string;
  /** The person asked. */
  readonly npcId: EntityId;
  readonly requesterId: EntityId;
  readonly status: "open" | "agreed" | "refused" | "withdrawn";
  readonly rounds: readonly Round[];
  /** The asked person's counter on the table, if any. */
  readonly onTable: Terms | null;
  readonly commitmentId: string | null;
  /** The asker's promise of what they offered in return. */
  readonly promiseId: string | null;
}
export type Step =
  | { readonly kind: "work"; readonly activity: string; readonly locationId: LocationId; readonly durationSeconds: number; readonly satisfies?: NeedId }
  | { readonly kind: "ask"; readonly targetId: EntityId; readonly terms: Terms };
export interface Pursuit {
  readonly id: string;
  readonly npcId: EntityId;
  readonly goalId: string;
  readonly steps: readonly Step[];
  readonly next: number;
  readonly attempts: number;
  readonly status: "active" | "achieved" | "failed";
  readonly commitmentId: string | null;
  readonly log: readonly { readonly at: SimulationTime; readonly step: number; readonly outcome: string }[];
}
export interface AgencySnapshot {
  readonly nextId: number;
  readonly commitments: readonly Commitment[];
  readonly negotiations: readonly Negotiation[];
  readonly pursuits: readonly Pursuit[];
}

type AgencyWorld = Pick<WorldState, "entities" | "events" | "getTime" | "getCurrentDate" | "getPlayerId" | "optionalModule">;
type Block = { start: SimulationTime; end: SimulationTime; activity: string; source: Commitment["source"]; ref: string | null };
const object = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
const id = (x: unknown): x is string => typeof x === "string" && /^[a-z0-9][a-z0-9._:-]{0,127}$/.test(x);
const words = (x: unknown, max = 400): x is string => typeof x === "string" && x.trim() === x && x.length > 0 && x.length <= max && !x.includes("\0");
const duration = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) > 0 && (x as number) <= LONGEST;

export class AgencySystem {
  private nextId = 1;
  private commitments = new Map<string, Commitment>();
  private negotiations = new Map<string, Negotiation>();
  private pursuits = new Map<string, Pursuit>();

  constructor(private readonly world: AgencyWorld) {
    world.events.registerHandler(PLAN, { execute: (_e, report) => report(this.planDay()) });
    world.events.registerHandler(START, { execute: (e, report) => report(this.begin(e)) });
    world.events.registerHandler(END, { execute: (e, report) => report(this.finish(e)) });
  }

  // ---------------------------------------------------------------- agenda

  /** Something a person must do, authored by a scenario. */
  oblige(npcId: EntityId, o: { activity: string; locationId: LocationId; start: SimulationTime; durationSeconds: number }): Commitment {
    this.requireNpc(npcId);
    if (!words(o.activity, 200) || !this.isOpen(o.locationId) || !duration(o.durationSeconds) || !Number.isSafeInteger(o.start) || o.start < this.world.getTime())
      throw new Error("Invalid obligation.");
    const clash = this.conflicts(npcId, o.start, o.start + o.durationSeconds)[0];
    if (clash) throw new Error(`That time is taken: ${clash.activity}.`);
    return this.commit(npcId, o.start, o.durationSeconds, o.locationId, o.activity, "obligation", null);
  }

  /** Everything taking the person's time in [from, to), soonest first, duty sessions included. */
  agenda(npcId: EntityId, from: SimulationTime, to: SimulationTime): Commitment[] {
    const own = [...this.commitments.values()].filter(c => c.npcId === npcId && c.start < to && c.end > from && c.status !== "missed");
    const duties: Commitment[] = this.duties(npcId, from, to).map(b => ({ id: `duty:${b.ref}:${b.start}`, npcId, start: b.start, end: b.end,
      locationId: this.world.optionalModule("tiers")!.getResponsibilities(npcId).find(r => r.id === b.ref)!.postId, activity: b.activity,
      source: "duty", ref: b.ref, status: b.end <= this.world.getTime() ? "done" : "upcoming" }));
    return structuredClone([...own, ...duties].sort((a, b) => a.start - b.start || a.id.localeCompare(b.id)));
  }

  /** What the person is committed to right now, if anything. */
  engagedIn(npcId: EntityId, at: SimulationTime = this.world.getTime()): Commitment | undefined {
    return [...this.commitments.values()].find(c => c.npcId === npcId && c.status === "underway" && c.start <= at && at < c.end);
  }

  /** The first waking time from `from` when the person is free for `seconds`, within `until`. */
  nextFree(npcId: EntityId, from: SimulationTime, seconds: number, until: SimulationTime = from + HORIZON): SimulationTime | null {
    let t = this.waking(from, seconds);
    for (let i = 0; i < 500 && t !== null && t + seconds <= until; i++) {
      const clash = this.conflicts(npcId, t, t + seconds);
      if (!clash.length) return t;
      t = this.waking(Math.max(...clash.map(c => c.end)), seconds);
    }
    return null;
  }

  /** IDs of the person's own commitments, of any status. */
  commitmentIds(npcId: EntityId): string[] {
    return [...this.commitments.values()].filter(c => c.npcId === npcId).map(c => c.id);
  }

  getCommitment(commitmentId: string): Commitment | undefined {
    return structuredClone(this.commitments.get(commitmentId));
  }

  // ---------------------------------------------------------------- negotiation

  /** Ask someone, face to face, to do something. They answer at once. */
  propose(npcId: EntityId, requesterId: EntityId, terms: Terms): Negotiation {
    this.requireNpc(npcId);
    this.requireTogether(npcId, requesterId);
    this.checkTerms(terms);
    const n: Negotiation = { id: this.newId("n"), npcId, requesterId, status: "open", rounds: [], onTable: null, commitmentId: null, promiseId: null };
    this.negotiations.set(n.id, n);
    return this.answer(n.id, terms);
  }

  /** The asker takes the counter on the table. */
  accept(negotiationId: string): Negotiation {
    const n = this.open(negotiationId);
    if (!n.onTable) throw new Error("There is no counteroffer to accept.");
    this.requireTogether(n.npcId, n.requesterId);
    const terms = n.onTable;
    this.round(n.id, { by: n.requesterId, move: "accept", terms, reasons: [], note: "Accepted the counteroffer." });
    // Their own offer binds them unless the time has since been taken.
    if (this.conflicts(n.npcId, terms.start, terms.start + terms.durationSeconds).length) return this.answer(n.id, terms, false);
    return this.agree(n.id, terms, []);
  }

  /** The asker puts different terms. */
  counter(negotiationId: string, terms: Terms): Negotiation {
    const n = this.open(negotiationId);
    this.requireTogether(n.npcId, n.requesterId);
    this.checkTerms(terms);
    return this.answer(n.id, terms);
  }

  withdraw(negotiationId: string): Negotiation {
    const n = this.open(negotiationId);
    this.round(n.id, { by: n.requesterId, move: "withdraw", terms: null, reasons: [], note: "Withdrew the request." });
    this.negotiations.set(n.id, { ...this.negotiations.get(n.id)!, status: "withdrawn", onTable: null });
    return this.getNegotiation(n.id)!;
  }

  getNegotiation(negotiationId: string): Negotiation | undefined {
    return structuredClone(this.negotiations.get(negotiationId));
  }

  getNegotiations(filter: { npcId?: EntityId; requesterId?: EntityId } = {}): Negotiation[] {
    return structuredClone([...this.negotiations.values()].filter(n =>
      (filter.npcId === undefined || n.npcId === filter.npcId) && (filter.requesterId === undefined || n.requesterId === filter.requesterId)));
  }

  // ---------------------------------------------------------------- pursuits

  /** A plan the person follows on their own toward one of their active goals. */
  pursue(npcId: EntityId, p: { id: string; goalId: string; steps: readonly Step[] }): Pursuit {
    this.requireNpc(npcId);
    const mind = this.world.optionalModule("psychology")!;
    if (!id(p.id) || this.pursuits.has(p.id) || !mind.goals(npcId).some(g => g.id === p.goalId && g.status === "active") ||
      !Array.isArray(p.steps) || !p.steps.length || p.steps.length > 32) throw new Error("Invalid pursuit.");
    for (const s of p.steps) this.checkStep(npcId, s);
    const pursuit: Pursuit = { id: p.id, npcId, goalId: p.goalId, steps: structuredClone(p.steps), next: 0, attempts: 0, status: "active", commitmentId: null, log: [] };
    this.pursuits.set(p.id, pursuit);
    if (!this.world.events.getPending().some(e => e.type === PLAN)) {
      const now = this.world.getCurrentDate();
      const today = now.getUTCHours() * TIME.HOUR + now.getUTCMinutes() * TIME.MINUTE + now.getUTCSeconds();
      const dueAt = this.world.getTime() + ((PLAN_AT - today + TIME.DAY) % TIME.DAY || TIME.DAY);
      if (canReachTime(this.world, dueAt)) this.world.events.schedule({ type: PLAN, kind: "recurring", dueAt, repeatEvery: TIME.DAY, entityIds: [] });
    }
    this.plan(p.id);
    return this.getPursuit(p.id)!;
  }

  getPursuit(pursuitId: string): Pursuit | undefined {
    return structuredClone(this.pursuits.get(pursuitId));
  }

  getPursuits(npcId?: EntityId): Pursuit[] {
    return structuredClone([...this.pursuits.values()].filter(p => npcId === undefined || p.npcId === npcId));
  }

  // ---------------------------------------------------------------- persistence

  exportSnapshot(): AgencySnapshot {
    return structuredClone({ nextId: this.nextId, commitments: [...this.commitments.values()], negotiations: [...this.negotiations.values()], pursuits: [...this.pursuits.values()] });
  }

  isEmpty(): boolean {
    return !this.commitments.size && !this.negotiations.size && !this.pursuits.size;
  }

  restore(s: unknown): void {
    if (!object(s) || !Number.isSafeInteger(s.nextId) || (s.nextId as number) < 1 || !Array.isArray(s.commitments) || !Array.isArray(s.negotiations) || !Array.isArray(s.pursuits))
      throw new Error("Invalid saved agency.");
    const commitments = new Map<string, Commitment>(), negotiations = new Map<string, Negotiation>(), pursuits = new Map<string, Pursuit>();
    for (const c of s.commitments as Commitment[]) {
      if (!object(c) || !id(c.id) || commitments.has(c.id) || this.world.entities.get(c.npcId)?.type !== EntityType.HUMAN || !Number.isSafeInteger(c.start) ||
        !Number.isSafeInteger(c.end) || c.end <= c.start || !this.isPlace(c.locationId) || !words(c.activity, 600) ||
        !["obligation", "agreement", "pursuit"].includes(c.source) || !["upcoming", "underway", "done", "missed"].includes(c.status) || (c.ref !== null && typeof c.ref !== "string"))
        throw new Error("Invalid saved commitment.");
      commitments.set(c.id, structuredClone(c));
    }
    for (const n of s.negotiations as Negotiation[]) {
      if (!object(n) || !id(n.id) || negotiations.has(n.id) || !this.world.entities.has(n.npcId) || !this.world.entities.has(n.requesterId) ||
        !["open", "agreed", "refused", "withdrawn"].includes(n.status) || !Array.isArray(n.rounds) || !n.rounds.length ||
        (n.commitmentId !== null && !commitments.has(n.commitmentId)) || (n.promiseId !== null && typeof n.promiseId !== "string") ||
        (n.onTable !== null && (!object(n.onTable) || n.status !== "open")) ||
        n.rounds.some((r: Round) => !object(r) || !["ask", "counter_time", "counter_terms", "accept", "refuse", "withdraw"].includes(r.move) || !Number.isSafeInteger(r.at)))
        throw new Error("Invalid saved negotiation.");
      negotiations.set(n.id, structuredClone(n));
    }
    for (const p of s.pursuits as Pursuit[]) {
      if (!object(p) || !id(p.id) || pursuits.has(p.id) || !this.world.entities.has(p.npcId) || typeof p.goalId !== "string" || !Array.isArray(p.steps) ||
        !p.steps.length || !Number.isInteger(p.next) || p.next < 0 || p.next > p.steps.length || !Number.isInteger(p.attempts) || p.attempts < 0 ||
        !["active", "achieved", "failed"].includes(p.status) || (p.commitmentId !== null && !commitments.has(p.commitmentId)) || !Array.isArray(p.log))
        throw new Error("Invalid saved pursuit.");
      pursuits.set(p.id, structuredClone(p));
    }
    this.nextId = s.nextId as number; this.commitments = commitments; this.negotiations = negotiations; this.pursuits = pursuits;
  }

  // ---------------------------------------------------------------- negotiation internals

  /** The asked person's answer to terms put to them. `fresh` is false when re-answering their own counter. */
  private answer(negotiationId: string, terms: Terms, fresh = true): Negotiation {
    const n = this.negotiations.get(negotiationId)!;
    if (fresh) this.round(n.id, { by: n.requesterId, move: "ask", terms, reasons: [], note: terms.description });
    const asks = this.negotiations.get(n.id)!.rounds.filter(r => r.by === n.requesterId && r.move === "ask").length;
    const mind = this.world.optionalModule("psychology")!;
    const reaction = mind.consider(n.npcId, { requesterId: n.requesterId, description: terms.description,
      serves: [...(terms.serves ?? []), ...(terms.offer?.serves ?? [])], offends: terms.offends ?? [],
      advancesGoalIds: [...(terms.advancesGoalIds ?? []), ...(terms.offer?.advancesGoalIds ?? [])], hindersGoalIds: terms.hindersGoalIds ?? [],
      ...(terms.premise && { premise: terms.premise }), ...(terms.costs && { costs: terms.costs }) });
    if (reaction.response === "refuse") return this.refuse(n.id, reaction.reasons, "Refused.");
    if (asks > MAX_ROUNDS) return this.refuse(n.id, reaction.reasons, "Would not keep going round on it.");

    // Unpersuaded: name a price — help with their most important goal not yet offered.
    let counter: Terms | null = null, move: Round["move"] = "counter_terms", note = "";
    if (reaction.response === "hesitate") {
      const offered = new Set([...(terms.advancesGoalIds ?? []), ...(terms.offer?.advancesGoalIds ?? [])]);
      const goal = mind.goals(n.npcId).filter(g => g.status === "active" && !offered.has(g.id)).sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id))[0];
      if (!goal) return this.refuse(n.id, reaction.reasons, "Not persuaded, and wanted nothing in return.");
      counter = { ...terms, offer: { description: `Help with: ${goal.description}`, serves: [...(terms.offer?.serves ?? [])],
        advancesGoalIds: [...(terms.offer?.advancesGoalIds ?? []), goal.id] } };
      note = `Would do it in return for help with: ${goal.description}`;
    }
    // Busy then: name the next free time.
    const proposed = counter ?? terms;
    const clash = this.conflicts(n.npcId, proposed.start, proposed.start + proposed.durationSeconds)[0];
    if (clash) {
      const free = this.nextFree(n.npcId, Math.max(proposed.start, this.world.getTime()), proposed.durationSeconds, proposed.start + HORIZON);
      if (free === null) return this.refuse(n.id, reaction.reasons, `No time for it: ${clash.activity}.`);
      counter = { ...proposed, start: free };
      if (!note) move = "counter_time";
      note = `${note ? `${note} ` : ""}Busy then (${clash.activity}); offered another time.`;
    }
    if (!counter) return this.agree(n.id, terms, reaction.reasons);
    this.round(n.id, { by: n.npcId, move, terms: counter, reasons: reaction.reasons, note });
    this.negotiations.set(n.id, { ...this.negotiations.get(n.id)!, onTable: counter });
    this.remember(n.id, "countered", `Countered ${this.name(n.requesterId)}'s request (${terms.description}): ${note}`);
    return this.getNegotiation(n.id)!;
  }

  private agree(negotiationId: string, terms: Terms, reasons: readonly Reason[]): Negotiation {
    const n = this.negotiations.get(negotiationId)!;
    const c = this.commit(n.npcId, terms.start, terms.durationSeconds, terms.locationId, `${terms.description} (with ${this.name(n.requesterId)})`, "agreement", n.id);
    let promiseId: string | null = null;
    if (terms.offer) {
      const relationships = this.world.optionalModule("relationships");
      const deadline = terms.start + terms.durationSeconds + HORIZON;
      if (relationships && canReachTime(this.world, deadline + 1)) promiseId = relationships.makePromise(n.requesterId, n.npcId,
        { scope: "agreement", description: terms.offer.description, locationId: terms.locationId, deadline }).id;
    }
    this.round(n.id, { by: n.npcId, move: "accept", terms, reasons, note: "Agreed." });
    this.negotiations.set(n.id, { ...this.negotiations.get(n.id)!, status: "agreed", onTable: null, commitmentId: c.id, promiseId });
    this.remember(n.id, "agreed", `Agreed to ${this.name(n.requesterId)}'s request: ${terms.description}`);
    return this.getNegotiation(n.id)!;
  }

  private refuse(negotiationId: string, reasons: readonly Reason[], note: string): Negotiation {
    const n = this.negotiations.get(negotiationId)!;
    this.round(n.id, { by: n.npcId, move: "refuse", terms: null, reasons, note });
    this.negotiations.set(n.id, { ...this.negotiations.get(n.id)!, status: "refused", onTable: null });
    this.remember(n.id, "refused", `Refused ${this.name(n.requesterId)}'s request (${n.rounds[0]?.note ?? "a request"}): ${note}`);
    return this.getNegotiation(n.id)!;
  }

  private round(negotiationId: string, r: Omit<Round, "at">): void {
    const n = this.negotiations.get(negotiationId)!;
    this.negotiations.set(n.id, { ...n, rounds: [...n.rounds, structuredClone({ ...r, at: this.world.getTime() })] });
  }

  private remember(negotiationId: string, what: string, summary: string): void {
    const n = this.negotiations.get(negotiationId)!;
    this.world.optionalModule("psychology")!.recordDecision(n.npcId, { sourceRef: `negotiation:${n.id}:${n.rounds.length}:${what}`, summary,
      participantIds: [n.requesterId], locationId: this.world.entities.get(n.npcId)?.locationId ?? null });
  }

  private open(negotiationId: string): Negotiation {
    const n = this.negotiations.get(negotiationId);
    if (!n || n.status !== "open") throw new Error("That negotiation is not open.");
    return n;
  }

  // ---------------------------------------------------------------- pursuit internals

  private planDay(): JsonValue {
    const planned: string[] = [];
    for (const p of this.pursuits.values()) if (p.status === "active" && p.commitmentId === null && this.plan(p.id)) planned.push(p.id);
    return { status: "planned", pursuits: planned };
  }

  /** Fit the next step into today's free waking hours. */
  private plan(pursuitId: string): boolean {
    const p = this.pursuits.get(pursuitId)!;
    if (p.status !== "active" || p.commitmentId !== null || !this.isActiveNpc(p.npcId)) return false;
    const step = p.steps[p.next]!, seconds = step.kind === "work" ? step.durationSeconds : step.terms.durationSeconds;
    const now = this.world.getTime(), endOfDay = now - this.secondsIntoDay(now) + WAKING.to;
    const at = this.nextFree(p.npcId, now, seconds, endOfDay);
    if (at === null || !canReachTime(this.world, at + seconds)) return false;
    const c = step.kind === "work"
      ? this.commit(p.npcId, at, seconds, step.locationId, step.activity, "pursuit", p.id)
      : this.commit(p.npcId, at, seconds, step.terms.locationId, `Ask ${this.name(step.targetId)}: ${step.terms.description}`, "pursuit", p.id);
    this.pursuits.set(p.id, { ...p, commitmentId: c.id });
    return true;
  }

  private stepDone(pursuitId: string, outcome: string, advance: boolean, failed = false): void {
    const p = this.pursuits.get(pursuitId)!, now = this.world.getTime(), mind = this.world.optionalModule("psychology")!;
    const attempts = advance ? 0 : p.attempts + 1;
    const next = advance ? p.next + 1 : p.next;
    const status: Pursuit["status"] = next >= p.steps.length ? "achieved" : failed || attempts >= MAX_ATTEMPTS ? "failed" : "active";
    this.pursuits.set(p.id, { ...p, next, attempts, status, commitmentId: null, log: [...p.log, { at: now, step: p.next, outcome }] });
    const goal = mind.goals(p.npcId).find(g => g.id === p.goalId);
    mind.recordDecision(p.npcId, { sourceRef: `pursuit:${p.id}:${p.log.length}`, summary: `${outcome}${goal ? ` (toward: ${goal.description})` : ""}`,
      participantIds: [], locationId: this.world.entities.get(p.npcId)?.locationId ?? null });
    if (status === "achieved" && goal?.status === "active") mind.setGoalStatus(p.npcId, p.goalId, "achieved");
    if (status === "active") this.plan(p.id);
  }

  /** The person asks someone else, in their own right; the answer is the other's. */
  private ask(pursuitId: string, step: Extract<Step, { kind: "ask" }>): void {
    const p = this.pursuits.get(pursuitId)!;
    const target = this.world.entities.get(step.targetId), here = this.world.entities.get(p.npcId)?.locationId;
    if (!target || target.status !== EntityStatus.ACTIVE || !here || target.locationId !== here || !this.isActiveNpc(step.targetId) && step.targetId !== this.world.getPlayerId())
      return this.stepDone(p.id, `Could not find ${this.name(step.targetId)} to ask: ${step.terms.description}`, false);
    if (step.targetId === this.world.getPlayerId())
      return this.stepDone(p.id, `Found ${this.name(step.targetId)} but the player answers for themselves: ${step.terms.description}`, false, true);
    const start = Math.max(step.terms.start, this.world.getTime());
    let n = this.propose(step.targetId, p.npcId, { ...step.terms, start });
    // The asker takes another time readily; a price only if they would agree to pay it.
    if (n.status === "open" && n.onTable) {
      const price = n.onTable.offer;
      const pay = !price || this.world.optionalModule("psychology")!.consider(p.npcId, { requesterId: step.targetId, description: price.description,
        serves: price.serves ?? [] }).response !== "refuse";
      n = pay ? this.accept(n.id) : this.withdraw(n.id);
    }
    if (n.status === "agreed") return this.stepDone(p.id, `${this.name(step.targetId)} agreed: ${step.terms.description}`, true);
    return this.stepDone(p.id, `${this.name(step.targetId)} ${n.status === "withdrawn" ? "asked too much" : "refused"}: ${step.terms.description}`, false, true);
  }

  // ---------------------------------------------------------------- commitments

  private commit(npcId: EntityId, start: SimulationTime, seconds: number, locationId: LocationId, activity: string, source: Commitment["source"], ref: string | null): Commitment {
    if (!canReachTime(this.world, start) || !canReachTime(this.world, start + seconds)) throw new Error("That time is outside the world calendar.");
    const c: Commitment = { id: this.newId("c"), npcId, start, end: start + seconds, locationId, activity: activity.slice(0, 600), source, ref, status: "upcoming" };
    this.commitments.set(c.id, c);
    // Commitments come before routines and activity choices due at the same moment.
    this.world.events.schedule({ type: START, kind: "scheduled", dueAt: start, priority: 3, entityIds: [npcId, locationId], payload: c.id });
    this.world.events.schedule({ type: END, kind: "scheduled", dueAt: c.end, priority: 3, entityIds: [npcId, locationId], payload: c.id });
    return structuredClone(c);
  }

  private begin(e: WorldEvent): JsonValue {
    const c = typeof e.payload === "string" ? this.commitments.get(e.payload) : undefined;
    if (!c || c.status !== "upcoming") return { status: "no_commitment" };
    if (!this.isActiveNpc(c.npcId) || !this.isOpen(c.locationId)) {
      this.commitments.set(c.id, { ...c, status: "missed" });
      const p = c.source === "pursuit" && c.ref ? this.pursuits.get(c.ref) : undefined;
      if (p?.commitmentId === c.id) this.stepDone(p.id, `Could not go: ${c.activity}`, false);
      return { status: "missed", commitmentId: c.id };
    }
    if (this.world.entities.get(c.npcId)!.locationId !== c.locationId) this.world.entities.move(c.npcId, c.locationId, this.world.getTime());
    this.commitments.set(c.id, { ...c, status: "underway" });
    const p = c.source === "pursuit" && c.ref ? this.pursuits.get(c.ref) : undefined;
    const step = p && p.commitmentId === c.id ? p.steps[p.next] : undefined;
    if (p && step?.kind === "ask") this.ask(p.id, step);
    return { status: "underway", commitmentId: c.id };
  }

  private finish(e: WorldEvent): JsonValue {
    const c = typeof e.payload === "string" ? this.commitments.get(e.payload) : undefined;
    if (!c || c.status !== "underway") return { status: "no_commitment" };
    this.commitments.set(c.id, { ...c, status: "done" });
    const p = c.source === "pursuit" && c.ref ? this.pursuits.get(c.ref) : undefined;
    const step = p && p.commitmentId === c.id ? p.steps[p.next] : undefined;
    if (p && step?.kind === "work") {
      if (step.satisfies) this.world.optionalModule("psychology")!.satisfy(c.npcId, step.satisfies);
      this.stepDone(p.id, `Did: ${step.activity}`, true);
    }
    return { status: "done", commitmentId: c.id };
  }

  private conflicts(npcId: EntityId, start: SimulationTime, end: SimulationTime): Block[] {
    const own: Block[] = [...this.commitments.values()]
      .filter(c => c.npcId === npcId && c.status !== "missed" && c.status !== "done" && c.start < end && c.end > start)
      .map(c => ({ start: c.start, end: c.end, activity: c.activity, source: c.source, ref: c.ref }));
    return [...own, ...this.duties(npcId, start, end)].sort((a, b) => a.start - b.start);
  }

  /** Daily sessions of offices the person holds, as blocks overlapping [from, to). */
  private duties(npcId: EntityId, from: SimulationTime, to: SimulationTime): Block[] {
    const tiers = this.world.optionalModule("tiers");
    if (!tiers) return [];
    const out: Block[] = [];
    for (const r of tiers.getResponsibilities(npcId)) for (const s of r.sessions) {
      for (let day = from - this.secondsIntoDay(from) - TIME.DAY; day < to; day += TIME.DAY) {
        const start = day + s;
        if (start < to && start + DUTY_LENGTH > from && start + DUTY_LENGTH > r.since) out.push({ start, end: start + DUTY_LENGTH, activity: r.title, source: "duty", ref: r.id });
      }
    }
    return out;
  }

  /** Move `t` into waking hours so `seconds` fits before the day ends. */
  private waking(t: SimulationTime, seconds: number): SimulationTime | null {
    if (seconds > WAKING.to - WAKING.from) return t;
    const into = this.secondsIntoDay(t), dayStart = t - into;
    if (into < WAKING.from) return dayStart + WAKING.from;
    if (into + seconds > WAKING.to) return dayStart + TIME.DAY + WAKING.from;
    return t;
  }

  private secondsIntoDay(t: SimulationTime): number {
    const d = new Date(this.world.getCurrentDate().getTime() + (t - this.world.getTime()) * 1000);
    return d.getUTCHours() * TIME.HOUR + d.getUTCMinutes() * TIME.MINUTE + d.getUTCSeconds();
  }

  // ---------------------------------------------------------------- checks

  private checkTerms(t: Terms): void {
    if (!object(t) || !words(t.description) || !this.isOpen(t.locationId) || !Number.isSafeInteger(t.start) || t.start < this.world.getTime() ||
      !duration(t.durationSeconds) || !canReachTime(this.world, t.start + t.durationSeconds + HORIZON + 1) || (t.offer !== undefined && (!object(t.offer) || !words(t.offer.description))))
      throw new Error("Invalid terms.");
  }

  private checkStep(npcId: EntityId, s: Step): void {
    if (!object(s)) throw new Error("Invalid pursuit step.");
    if (s.kind === "work") {
      if (!words(s.activity, 200) || !this.isOpen(s.locationId) || !duration(s.durationSeconds)) throw new Error("Invalid pursuit step.");
    } else if (s.kind === "ask") {
      if (!this.world.entities.has(s.targetId) || s.targetId === npcId || !object(s.terms) || !words(s.terms.description) || !this.isOpen(s.terms.locationId) ||
        !Number.isSafeInteger(s.terms.start) || !duration(s.terms.durationSeconds)) throw new Error("Invalid pursuit step.");
    } else throw new Error("Invalid pursuit step.");
  }

  private requireNpc(npcId: EntityId): void {
    if (!this.isActiveNpc(npcId) || !this.world.optionalModule("psychology")) throw new Error("Only an active, non-player human with a mind can do that.");
  }

  private requireTogether(a: EntityId, b: EntityId): void {
    const x = this.world.entities.get(a), y = this.world.entities.get(b);
    if (a === b || x?.status !== EntityStatus.ACTIVE || y?.status !== EntityStatus.ACTIVE || y.type !== EntityType.HUMAN || !x.locationId || x.locationId !== y.locationId)
      throw new Error("Negotiation happens face to face.");
  }

  private isActiveNpc(npcId: EntityId): boolean {
    const e = this.world.entities.get(npcId);
    return e?.type === EntityType.HUMAN && e.status === EntityStatus.ACTIVE && npcId !== this.world.getPlayerId();
  }

  private isOpen(x: unknown): x is LocationId {
    const e = typeof x === "string" ? this.world.entities.get(x) : undefined;
    return e?.status === EntityStatus.ACTIVE && (e.type === EntityType.LOCATION || e.type === EntityType.HABITAT);
  }

  private isPlace(x: unknown): x is LocationId {
    const t = typeof x === "string" ? this.world.entities.get(x)?.type : undefined;
    return t === EntityType.LOCATION || t === EntityType.HABITAT;
  }

  private name(entityId: EntityId): string {
    return this.world.entities.get(entityId)?.name ?? "someone";
  }

  private newId(prefix: string): string {
    return `${prefix}-${String(this.nextId++).padStart(6, "0")}`;
  }
}
