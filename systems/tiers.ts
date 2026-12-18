/** Phase II.6.2 — responsibility-based simulation tiers.
 *
 * Every person and Pokémon has a level of simulation detail:
 *   ACTIVE (1)   with the player;
 *   LOCAL (2)    in the same settlement or nearby place;
 *   REGIONAL (3) somewhere in the same region;
 *   GLOBAL (4)   elsewhere, or nowhere known.
 *
 * Detail follows the player, but responsibility sets a floor: an official whose
 * office needs local detail keeps it however far away the player is, and keeps
 * doing the job. Story-critical people can also be pinned.
 *
 * Changing tier never deletes anything. Memories, promises, routines and
 * pending matters stay as they were; every promotion and demotion is logged
 * with its reason. Only work that needs a given detail waits until it is back.
 *
 * Duties: an office receives matters (applications, proposals, requests). In
 * its sessions the official, at their post and at working detail, considers each
 * in character (II.6.1) and approves, declines or defers it, and remembers it. */
import { TIME } from "../engine/clock.js";
import type { JsonValue, WorldEvent } from "../engine/events.js";
import { EntityStatus, EntityType, SimulationTier } from "../engine/types.js";
import type { EntityId, LocationId, SimulationTime } from "../engine/types.js";
import { canReachTime } from "../engine/validation.js";
import type { WorldState } from "../saves/worldstate.js";
import type { NeedId, Reason, ValueId } from "./psychology.js";

const SESSION = "tiers.duty-session";
const MAX_DEFERRALS = 2;

export interface Responsibility {
  readonly id: string;
  readonly holderId: EntityId;
  readonly title: string;
  /** The place the responsibility covers, such as a region or town. */
  readonly jurisdictionId: LocationId;
  /** Where the work is done. */
  readonly postId: LocationId;
  /** The least detail the holder may drop to while holding it. */
  readonly minimumTier: SimulationTier;
  /** Matters are handled only at this detail or better. */
  readonly workingTier: SimulationTier;
  /** Seconds after midnight, UTC, of each daily session. */
  readonly sessions: readonly number[];
  readonly since: SimulationTime;
}
export interface Matter {
  readonly id: string;
  readonly responsibilityId: string;
  readonly submittedBy: EntityId;
  readonly description: string;
  readonly serves: readonly ValueId[];
  readonly offends: readonly ValueId[];
  readonly premise: { readonly topic: string; readonly text: string } | null;
  readonly costs: NeedId | null;
  readonly submittedAt: SimulationTime;
  readonly status: "pending" | "approved" | "declined";
  readonly deferrals: number;
  readonly decidedAt: SimulationTime | null;
  readonly reasons: readonly Reason[];
}
export interface TierTransition {
  readonly entityId: EntityId;
  readonly from: SimulationTier;
  readonly to: SimulationTier;
  readonly at: SimulationTime;
  readonly reason: "player" | "proximity" | "responsibility" | "pinned" | "distance";
}
export interface TierSnapshot {
  readonly responsibilities: readonly Responsibility[];
  readonly matters: readonly Matter[];
  readonly pins: readonly { readonly entityId: EntityId; readonly tier: SimulationTier; readonly reason: string }[];
  readonly transitions: readonly TierTransition[];
}

type TierWorld = Pick<WorldState, "entities" | "events" | "getTime" | "getCurrentDate" | "getPlayerId" | "optionalModule">;
const object = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
const id = (x: unknown): x is string => typeof x === "string" && /^[a-z0-9][a-z0-9._:-]{0,127}$/.test(x);
const words = (x: unknown, max = 400): x is string => typeof x === "string" && x.trim() === x && x.length > 0 && x.length <= max && !x.includes("\0");
const tier = (x: unknown): x is SimulationTier => Number.isInteger(x) && (x as number) >= SimulationTier.ACTIVE && (x as number) <= SimulationTier.GLOBAL;

export class TierSystem {
  private responsibilities = new Map<string, Responsibility>();
  private matters = new Map<string, Matter>();
  private pins = new Map<EntityId, { tier: SimulationTier; reason: string }>();
  private transitions: TierTransition[] = [];
  private listeners: ((changed: readonly TierTransition[]) => void)[] = [];

  constructor(private readonly world: TierWorld) {
    world.events.registerHandler(SESSION, { execute: (event, report) => report(this.holdSession(event)) });
  }

  // ---------------------------------------------------------------- responsibility

  assign(r: Omit<Responsibility, "since">): Responsibility {
    const holder = this.world.entities.get(r.holderId);
    if (!holder || holder.type !== EntityType.HUMAN || holder.status !== EntityStatus.ACTIVE || r.holderId === this.world.getPlayerId())
      throw new Error("A responsibility needs an active, non-player human.");
    if (!id(r.id) || this.responsibilities.has(r.id) || !words(r.title, 200) || !this.isPlace(r.jurisdictionId) || !this.isPlace(r.postId) ||
      !tier(r.minimumTier) || !tier(r.workingTier) ||
      !Array.isArray(r.sessions) || r.sessions.length > 8 || new Set(r.sessions).size !== r.sessions.length ||
      r.sessions.some(s => !Number.isSafeInteger(s) || s < 0 || s >= TIME.DAY)) throw new Error("Invalid responsibility.");
    const assigned: Responsibility = { ...structuredClone(r), sessions: [...r.sessions].sort((a, b) => a - b), since: this.world.getTime() };
    this.responsibilities.set(r.id, assigned);
    const now = this.world.getCurrentDate();
    const today = now.getUTCHours() * TIME.HOUR + now.getUTCMinutes() * TIME.MINUTE + now.getUTCSeconds();
    for (const s of assigned.sessions) {
      const dueAt = this.world.getTime() + ((s - today + TIME.DAY) % TIME.DAY || TIME.DAY);
      if (!canReachTime(this.world, dueAt)) continue;
      this.world.events.schedule({ type: SESSION, kind: "recurring", dueAt, repeatEvery: TIME.DAY, entityIds: [r.holderId, r.postId], payload: r.id });
    }
    this.reassess();
    return structuredClone(assigned);
  }

  getResponsibilities(holderId?: EntityId): Responsibility[] {
    return structuredClone([...this.responsibilities.values()].filter(r => holderId === undefined || r.holderId === holderId));
  }

  /** Keep someone at no less than this detail, for a stated reason. */
  pin(entityId: EntityId, t: SimulationTier, reason: string): void {
    if (!this.world.entities.has(entityId) || !tier(t) || !words(reason)) throw new Error("Invalid pin.");
    this.pins.set(entityId, { tier: t, reason });
    this.reassess();
  }

  unpin(entityId: EntityId): void {
    this.pins.delete(entityId);
    this.reassess();
  }

  submitMatter(m: { id: string; responsibilityId: string; submittedBy: EntityId; description: string; serves?: readonly ValueId[];
    offends?: readonly ValueId[]; premise?: { topic: string; text: string }; costs?: NeedId }): Matter {
    const r = this.responsibilities.get(m.responsibilityId);
    if (!r || !id(m.id) || this.matters.has(m.id) || !words(m.description) || !this.world.entities.has(m.submittedBy) || m.submittedBy === r.holderId)
      throw new Error("Invalid matter.");
    const matter: Matter = { id: m.id, responsibilityId: r.id, submittedBy: m.submittedBy, description: m.description,
      serves: [...(m.serves ?? [])], offends: [...(m.offends ?? [])], premise: m.premise ? { ...m.premise } : null, costs: m.costs ?? null,
      submittedAt: this.world.getTime(), status: "pending", deferrals: 0, decidedAt: null, reasons: [] };
    this.matters.set(matter.id, matter);
    return structuredClone(matter);
  }

  getMatter(matterId: string): Matter | undefined {
    return structuredClone(this.matters.get(matterId));
  }

  getMatters(filter: { responsibilityId?: string; submittedBy?: EntityId } = {}): Matter[] {
    return structuredClone([...this.matters.values()].filter(m =>
      (filter.responsibilityId === undefined || m.responsibilityId === filter.responsibilityId) && (filter.submittedBy === undefined || m.submittedBy === filter.submittedBy)));
  }

  // ---------------------------------------------------------------- detail

  /** The detail someone needs now, and why. */
  required(entityId: EntityId): { tier: SimulationTier; reason: TierTransition["reason"] } {
    const e = this.world.entities.get(entityId), playerId = this.world.getPlayerId();
    if (entityId === playerId) return { tier: SimulationTier.ACTIVE, reason: "player" };
    const player = playerId ? this.world.entities.get(playerId) : undefined;
    let best: { tier: SimulationTier; reason: TierTransition["reason"] } = { tier: SimulationTier.GLOBAL, reason: "distance" };
    const consider = (t: SimulationTier, reason: TierTransition["reason"]) => { if (t < best.tier) best = { tier: t, reason }; };
    // Companions are where their location says; a held entity follows its place chain.
    if (e?.locationId && player?.locationId) {
      if (e.locationId === player.locationId) consider(SimulationTier.ACTIVE, "proximity");
      else {
        const mine = this.chain(e.locationId), theirs = this.chain(player.locationId);
        const shared = mine.filter(p => theirs.includes(p));
        if (shared.some(p => this.world.entities.get(p)?.locationId !== null)) consider(SimulationTier.LOCAL, "proximity");
        else if (shared.length) consider(SimulationTier.REGIONAL, "proximity");
      }
    }
    if (e?.status === EntityStatus.ACTIVE)
      for (const r of this.responsibilities.values()) if (r.holderId === entityId) consider(r.minimumTier, "responsibility");
    const pin = this.pins.get(entityId);
    if (pin) consider(pin.tier, "pinned");
    return best;
  }

  /** An entity appeared, moved or changed status at `time`. A player move affects everyone. */
  noteChange(entityId: EntityId, time: SimulationTime): void {
    this.reassess(entityId === this.world.getPlayerId() ? undefined : [entityId], time);
  }

  /** Bring detail up to date, for everyone or for the given entities. Nothing is lost by either direction. */
  reassess(only?: readonly EntityId[], time: SimulationTime = this.world.getTime()): TierTransition[] {
    const changed: TierTransition[] = [], now = time;
    const targets = only ? only.flatMap(x => this.world.entities.get(x) ?? []) : this.world.entities.getAll();
    for (const e of targets) {
      if (e.type !== EntityType.HUMAN && e.type !== EntityType.POKEMON) continue;
      const { tier: to, reason } = this.required(e.id);
      if (to === e.simulationTier) continue;
      this.world.entities.retier(e.id, to);
      const t: TierTransition = { entityId: e.id, from: e.simulationTier, to, at: now, reason };
      this.transitions.push(t); changed.push(t);
    }
    if (changed.length) for (const l of this.listeners) l(structuredClone(changed));
    return structuredClone(changed);
  }

  /** Be told of every batch of tier changes as it happens. Not saved: owners re-register on construction. */
  onTransition(listener: (changed: readonly TierTransition[]) => void): void {
    this.listeners.push(listener);
  }

  history(entityId?: EntityId): TierTransition[] {
    return structuredClone(this.transitions.filter(t => entityId === undefined || t.entityId === entityId));
  }

  // ---------------------------------------------------------------- duty

  private holdSession(event: WorldEvent): JsonValue {
    const r = typeof event.payload === "string" ? this.responsibilities.get(event.payload) : undefined;
    if (!r) return { status: "no_responsibility" };
    this.reassess();
    const holder = this.world.entities.get(r.holderId);
    if (!holder || holder.status !== EntityStatus.ACTIVE) return { status: "holder_unavailable" };
    if (holder.simulationTier > r.workingTier) return { status: "out_of_detail", tier: holder.simulationTier };
    if (holder.locationId !== r.postId) return { status: "not_at_post" };
    const mind = this.world.optionalModule("psychology");
    if (!mind) return { status: "no_mind" };
    const decided: JsonValue[] = [];
    for (const m of [...this.matters.values()].filter(x => x.responsibilityId === r.id && x.status === "pending").sort((a, b) => a.submittedAt - b.submittedAt || a.id.localeCompare(b.id))) {
      if (!this.world.entities.has(m.submittedBy)) continue;
      const reaction = mind.consider(r.holderId, { requesterId: m.submittedBy, description: m.description, serves: m.serves, offends: m.offends,
        ...(m.premise && { premise: m.premise }), ...(m.costs && { costs: m.costs }) });
      const now = this.world.getTime();
      const outcome = reaction.response === "agree" ? "approved" : reaction.response === "refuse" || m.deferrals >= MAX_DEFERRALS ? "declined" : "pending";
      const next: Matter = { ...m, status: outcome, deferrals: outcome === "pending" ? m.deferrals + 1 : m.deferrals,
        decidedAt: outcome === "pending" ? null : now, reasons: reaction.reasons };
      this.matters.set(m.id, next);
      mind.recordDecision(r.holderId, { sourceRef: `matter:${m.id}:${outcome === "pending" ? `deferred-${next.deferrals}` : outcome}`,
        summary: `${outcome === "pending" ? "Put off deciding" : outcome === "approved" ? "Approved" : "Declined"} as ${r.title}: ${m.description}`,
        participantIds: [m.submittedBy], locationId: r.postId });
      decided.push({ matterId: m.id, status: outcome, score: reaction.score });
    }
    return { status: "held", responsibilityId: r.id, decided };
  }

  // ---------------------------------------------------------------- persistence

  exportSnapshot(): TierSnapshot {
    return structuredClone({ responsibilities: [...this.responsibilities.values()], matters: [...this.matters.values()],
      pins: [...this.pins].map(([entityId, p]) => ({ entityId, ...p })), transitions: this.transitions });
  }

  restore(s: unknown): void {
    if (!object(s) || !Array.isArray(s.responsibilities) || !Array.isArray(s.matters) || !Array.isArray(s.pins) || !Array.isArray(s.transitions))
      throw new Error("Invalid saved tiers.");
    const responsibilities = new Map<string, Responsibility>(), matters = new Map<string, Matter>(), pins = new Map<EntityId, { tier: SimulationTier; reason: string }>();
    const now = this.world.getTime();
    for (const r of s.responsibilities as Responsibility[]) {
      if (!object(r) || !id(r.id) || responsibilities.has(r.id) || this.world.entities.get(r.holderId)?.type !== EntityType.HUMAN || !words(r.title, 200) ||
        !this.isPlace(r.jurisdictionId) || !this.isPlace(r.postId) || !tier(r.minimumTier) || !tier(r.workingTier) || !Array.isArray(r.sessions) ||
        !Number.isSafeInteger(r.since) || r.since > now) throw new Error("Invalid saved responsibility.");
      responsibilities.set(r.id, structuredClone(r));
    }
    for (const m of s.matters as Matter[]) {
      if (!object(m) || !id(m.id) || matters.has(m.id) || !responsibilities.has(m.responsibilityId) || !this.world.entities.has(m.submittedBy) ||
        !words(m.description) || !["pending", "approved", "declined"].includes(m.status) || !Number.isSafeInteger(m.submittedAt) || m.submittedAt > now ||
        (m.status === "pending") !== (m.decidedAt === null) || !Number.isInteger(m.deferrals) || m.deferrals < 0 || !Array.isArray(m.reasons))
        throw new Error("Invalid saved matter.");
      matters.set(m.id, structuredClone(m));
    }
    for (const p of s.pins as { entityId: string; tier: SimulationTier; reason: string }[]) {
      if (!object(p) || !this.world.entities.has(p.entityId) || pins.has(p.entityId) || !tier(p.tier) || !words(p.reason)) throw new Error("Invalid saved pin.");
      pins.set(p.entityId, { tier: p.tier, reason: p.reason });
    }
    for (const t of s.transitions as TierTransition[]) {
      // An entity may since have left the world; its transitions remain history.
      if (!object(t) || typeof t.entityId !== "string" || !t.entityId || !tier(t.from) || !tier(t.to) || t.from === t.to || !Number.isSafeInteger(t.at) || t.at < 0)
        throw new Error("Invalid saved tier transition.");
    }
    this.responsibilities = responsibilities; this.matters = matters; this.pins = pins;
    this.transitions = structuredClone(s.transitions as TierTransition[]);
  }

  private chain(placeId: LocationId): LocationId[] {
    const out: LocationId[] = [];
    for (let p: LocationId | null = placeId; p && out.length < 64 && !out.includes(p); p = this.world.entities.get(p)?.locationId ?? null) out.push(p);
    return out;
  }

  private isPlace(x: unknown): x is LocationId {
    const t = typeof x === "string" ? this.world.entities.get(x)?.type : undefined;
    return t === EntityType.LOCATION || t === EntityType.HABITAT;
  }
}
