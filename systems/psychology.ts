/** Phase II.6.1 — NPC psychology.
 *
 * Each non-player human has a mind: values, needs, goals, beliefs, emotions and
 * dated personal memories. People then react in character, according to what
 * they believe and remember.
 *
 * Memories are the foundation. They are taken, once and in order, from things
 * the simulation already records: conversations, observations and reports,
 * promises made, kept and missed, and favors. A memory keeps the date it
 * happened and a reference to its source. Authored memories can be added for
 * history that predates the simulation.
 *
 * Emotions and beliefs are not stored as running totals. They are worked out
 * from memories whenever asked:
 *   - an emotion is an appraisal recorded with its memory, fading with time;
 *   - a belief is the best-supported claim on a topic, from what the person
 *     saw, was told, or held beforehand.
 * So they cannot drift from the history that produced them.
 *
 * Words alone are neutral. A conversation is remembered verbatim, but greeting
 * someone or talking to them does not make anyone like or trust them more. */
import { TIME } from "../engine/clock.js";
import { EntityStatus, EntityType } from "../engine/types.js";
import type { EntityId, LocationId, Personality, SimulationTime } from "../engine/types.js";
import type { WorldState } from "../saves/worldstate.js";

export const VALUES = ["honesty", "loyalty", "generosity", "knowledge", "achievement", "security", "tradition", "autonomy", "nature", "fairness"] as const;
export type ValueId = typeof VALUES[number];
export const NEEDS = ["rest", "sustenance", "safety", "belonging", "purpose"] as const;
export type NeedId = typeof NEEDS[number];
export const EMOTIONS = ["joy", "gratitude", "pride", "anger", "fear", "sadness", "shame"] as const;
export type Emotion = typeof EMOTIONS[number];

export interface Appraisal {
  readonly value: ValueId;
  readonly effect: "upholds" | "violates";
  /** Who acted. The NPC themselves, or another person. */
  readonly agentId: EntityId;
  /** How much it counts, in percent: less than 100 for hearsay and things only shown. Absent means 100. */
  readonly weight?: number;
}
export interface Feeling {
  readonly emotion: Emotion;
  /** Intensity when the memory was formed, 1–100. */
  readonly intensity: number;
  readonly durationSeconds: number;
  readonly targetId: EntityId | null;
}
export type MemoryKind = "conversation" | "witnessed" | "told" | "agreement" | "kept_promise" | "broken_promise" | "favor" | "decision" | "evidence" | "authored";
export interface Memory {
  readonly id: string;
  /** When it happened, in simulation seconds. Authored history may be negative. */
  readonly at: SimulationTime;
  readonly kind: MemoryKind;
  readonly summary: string;
  readonly participantIds: readonly EntityId[];
  readonly locationId: LocationId | null;
  /** What produced it: an action, report, promise or favor ID, or "authored:<id>". */
  readonly sourceRef: string;
  /** Verbatim words, for conversations. */
  readonly quotes?: readonly { readonly speakerId: EntityId; readonly words: string }[];
  /** A claim the memory supports, and how strongly at the time. */
  readonly claim?: { readonly topic: string; readonly text: string; readonly confidence: number };
  readonly appraisals: readonly Appraisal[];
  readonly feeling: Feeling | null;
  /** Toward each other person involved: −100..100. Zero for words alone. */
  readonly regard: Readonly<Record<EntityId, number>>;
  readonly salience: number;
}
export interface Goal {
  readonly id: string;
  readonly description: string;
  readonly serves: ValueId;
  readonly priority: number;
  readonly deadline: SimulationTime | null;
  readonly status: "active" | "achieved" | "abandoned";
  readonly since: SimulationTime;
}
export interface PriorBelief {
  readonly topic: string;
  readonly text: string;
  readonly confidence: number;
}
export interface NeedState {
  /** Satisfaction, 0–100, at `since`. */
  readonly level: number;
  /** Satisfaction lost per hour. */
  readonly decayPerHour: number;
  readonly since: SimulationTime;
}
export interface MindSnapshot {
  readonly npcId: EntityId;
  readonly values: Readonly<Record<ValueId, number>>;
  readonly needs: Readonly<Record<NeedId, NeedState>>;
  readonly goals: readonly Goal[];
  readonly priorBeliefs: readonly PriorBelief[];
  readonly memories: readonly Memory[];
}
export interface MindProfile {
  readonly values?: Partial<Record<ValueId, number>>;
  readonly needs?: Partial<Record<NeedId, { level: number; decayPerHour: number }>>;
  readonly goals?: readonly Omit<Goal, "status" | "since">[];
  readonly beliefs?: readonly PriorBelief[];
}
export interface HeldBelief {
  readonly topic: string;
  readonly text: string;
  readonly confidence: number;
  readonly basis: readonly string[];
  /** Other accounts the person has encountered on the same topic, weaker or older. */
  readonly alternatives: readonly { readonly text: string; readonly confidence: number; readonly basis: readonly string[] }[];
}
export interface Disposition {
  readonly regard: number;
  readonly band: "hostile" | "wary" | "neutral" | "friendly" | "warm";
  /** Memories of this person, of any kind. Acquaintance, not liking. */
  readonly encounters: number;
  readonly basis: readonly string[];
}
export interface Request {
  readonly requesterId: EntityId;
  readonly description: string;
  /** Values the request serves or offends, as judged by trusted engine or scenario code. */
  readonly serves?: readonly ValueId[];
  readonly offends?: readonly ValueId[];
  readonly advancesGoalIds?: readonly string[];
  readonly hindersGoalIds?: readonly string[];
  /** A claim the request takes for granted. */
  readonly premise?: { readonly topic: string; readonly text: string };
  /** A need it asks the person to set aside. */
  readonly costs?: NeedId;
}
export interface Reason {
  readonly kind: "value" | "goal" | "regard" | "belief" | "emotion" | "need" | "temperament";
  readonly ref: string;
  readonly weight: number;
  readonly note: string;
}
export interface Reaction {
  readonly response: "agree" | "hesitate" | "refuse";
  readonly score: number;
  readonly reasons: readonly Reason[];
}

const NEUTRAL_VALUE = 50;
const DEFAULT_NEED: NeedState = { level: 80, decayPerHour: 0, since: 0 };
const MAX_MEMORIES = 20000;
const object = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
const score = (x: unknown): x is number => Number.isInteger(x) && (x as number) >= 0 && (x as number) <= 100;
const text = (x: unknown, max = 4000): x is string => typeof x === "string" && x.trim() === x && x.length > 0 && x.length <= max && !x.includes("\0");
const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
const fnv = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
const NEUTRAL_PERSONALITY: Personality = { openness: 50, conscientiousness: 50, extraversion: 50, agreeableness: 50, emotionalStability: 50,
  ambition: 50, courage: 50, compassion: 50, integrity: 50, patience: 50 };

type MindWorld = Pick<WorldState, "entities" | "actions" | "knowledge" | "events" | "getTime" | "getPlayerId" | "optionalModule">;

interface Mind {
  npcId: EntityId;
  values: Record<ValueId, number>;
  needs: Record<NeedId, NeedState>;
  goals: Goal[];
  priorBeliefs: PriorBelief[];
  memories: Memory[];
  sources: Set<string>;
}

export class PsychologySystem {
  private minds = new Map<EntityId, Mind>();
  /** What the records looked like at the last perception; unchanged records need no rescan. */
  private seen = "";

  constructor(private readonly world: MindWorld) {}

  // ---------------------------------------------------------------- authoring

  /** Give an NPC their values, needs, goals and prior beliefs. Once only; memories are kept. */
  establish(npcId: EntityId, profile: MindProfile): MindSnapshot {
    if (!this.isNpc(npcId)) throw new Error("A mind needs an active, non-player human.");
    const mind = this.mind(npcId);
    if (mind.goals.length || mind.priorBeliefs.length || VALUES.some(v => mind.values[v] !== NEUTRAL_VALUE))
      throw new Error("This person's mind is already established.");
    const now = this.world.getTime();
    for (const [v, w] of Object.entries(profile.values ?? {})) {
      if (!(VALUES as readonly string[]).includes(v) || !score(w)) throw new Error(`Invalid value: ${v}.`);
      mind.values[v as ValueId] = w;
    }
    for (const [n, s] of Object.entries(profile.needs ?? {})) {
      if (!(NEEDS as readonly string[]).includes(n) || !s || !score(s.level) || !Number.isInteger(s.decayPerHour) || s.decayPerHour < 0 || s.decayPerHour > 100)
        throw new Error(`Invalid need: ${n}.`);
      mind.needs[n as NeedId] = { level: s.level, decayPerHour: s.decayPerHour, since: now };
    }
    for (const g of profile.goals ?? []) this.addGoalTo(mind, g);
    for (const b of profile.beliefs ?? []) {
      if (!object(b) || !text(b.topic, 200) || !text(b.text) || !score(b.confidence)) throw new Error("Invalid prior belief.");
      mind.priorBeliefs.push({ topic: b.topic, text: b.text, confidence: b.confidence });
    }
    return this.export(mind);
  }

  addGoal(npcId: EntityId, goal: Omit<Goal, "status" | "since">): Goal {
    if (!this.isNpc(npcId)) throw new Error("Goals need an active, non-player human.");
    return this.addGoalTo(this.mind(npcId), goal);
  }

  setGoalStatus(npcId: EntityId, goalId: string, status: "achieved" | "abandoned"): Goal {
    const mind = this.minds.get(npcId);
    const i = mind?.goals.findIndex(g => g.id === goalId) ?? -1;
    if (!mind || i < 0 || mind.goals[i]!.status !== "active") throw new Error("No such active goal.");
    const goal = { ...mind.goals[i]!, status, since: this.world.getTime() };
    mind.goals[i] = goal;
    return structuredClone(goal);
  }

  /** History that predates the simulation, or that trusted code knows happened. */
  rememberAuthored(npcId: EntityId, memory: { id: string; at: SimulationTime; summary: string; participantIds?: readonly EntityId[];
    locationId?: LocationId | null; appraisals?: readonly Appraisal[]; claim?: PriorBelief; salience?: number }): Memory {
    if (!this.isNpc(npcId)) throw new Error("Memories need an active, non-player human.");
    if (!text(memory.id, 128) || !Number.isSafeInteger(memory.at) || memory.at > this.world.getTime() || !text(memory.summary))
      throw new Error("Invalid authored memory.");
    const mind = this.mind(npcId);
    const sourceRef = `authored:${memory.id}`;
    if (mind.sources.has(sourceRef)) throw new Error("That memory is already recorded.");
    const participants = [...new Set(memory.participantIds ?? [])];
    for (const p of participants) if (!this.world.entities.has(p)) throw new Error("Unknown participant.");
    for (const a of memory.appraisals ?? []) if (!(VALUES as readonly string[]).includes(a.value) || !["upholds", "violates"].includes(a.effect) || !this.world.entities.has(a.agentId))
      throw new Error("Invalid appraisal.");
    if (memory.claim && (!text(memory.claim.topic, 200) || !text(memory.claim.text) || !score(memory.claim.confidence))) throw new Error("Invalid claim.");
    return structuredClone(this.form(mind, { at: memory.at, kind: "authored", summary: memory.summary, participantIds: participants,
      locationId: memory.locationId ?? null, sourceRef, appraisals: memory.appraisals ?? [], ...(memory.claim && { claim: memory.claim }),
      salience: memory.salience ?? 60 }));
  }

  /** A decision the person made in their own role, remembered now. Neutral: deciding wins or loses no one's regard. */
  recordDecision(npcId: EntityId, d: { sourceRef: string; summary: string; participantIds: readonly EntityId[]; locationId: LocationId | null }): Memory {
    if (!this.isNpc(npcId) || !text(d.sourceRef, 300) || !text(d.summary)) throw new Error("Invalid decision memory.");
    const mind = this.mind(npcId);
    if (mind.sources.has(d.sourceRef)) throw new Error("That decision is already remembered.");
    return structuredClone(this.form(mind, { at: this.world.getTime(), kind: "decision", summary: d.summary, participantIds: [...d.participantIds],
      locationId: d.locationId, sourceRef: d.sourceRef, appraisals: [], salience: 50 }));
  }

  /** Mark a need as met, now. Trusted code calls this when an activity satisfies it. */
  /** Something the person was shown (a document, photo or specimen) and what it supports. */
  recordEvidence(npcId: EntityId, e: { sourceRef: string; summary: string; presenterId: EntityId; locationId: LocationId | null;
    claim: { topic: string; text: string }; deed?: { agentId: EntityId; value: string; effect: "upholds" | "violates" } }): Memory {
    if (!this.isNpc(npcId) || !text(e.sourceRef, 300) || !text(e.summary) || !text(e.claim.topic, 200) || !text(e.claim.text)) throw new Error("Invalid evidence.");
    this.perceive();
    const mind = this.mind(npcId);
    if (mind.sources.has(e.sourceRef)) throw new Error("Already remembered.");
    return structuredClone(this.form(mind, { at: this.world.getTime(), kind: "evidence", summary: e.summary, participantIds: [e.presenterId], locationId: e.locationId,
      sourceRef: e.sourceRef, claim: { ...e.claim, confidence: 85 }, appraisals: this.deedAppraisal(mind, e.deed, 80), salience: 60 }));
  }

  /** How many memories the person has formed, and an order-independent digest of each one's
   * creation number and source, as of now. Reads without perceiving: no side effects. */
  memoryLedger(npcId: EntityId): { count: number; digest: number; byNumber: (upTo: number) => number } {
    const memories = this.minds.get(npcId)?.memories ?? [];
    const seq = (m: Memory) => Number(m.id.slice(m.id.lastIndexOf(":m") + 2));
    const digestTo = (upTo: number) => memories.reduce((x, m) => seq(m) <= upTo ? (x ^ fnv(`${m.id}|${m.sourceRef}`)) >>> 0 : x, 0);
    return { count: memories.length, digest: digestTo(Number.MAX_SAFE_INTEGER), byNumber: digestTo };
  }

  satisfy(npcId: EntityId, need: NeedId, level = 100): void {
    if (!this.isNpc(npcId) || !(NEEDS as readonly string[]).includes(need) || !score(level)) throw new Error("Invalid need satisfaction.");
    const mind = this.mind(npcId);
    mind.needs[need] = { ...mind.needs[need], level, since: this.world.getTime() };
  }

  // ---------------------------------------------------------------- perception

  /** Take in everything the simulation has recorded since last time. Idempotent. */
  perceive(): void {
    const now = this.world.getTime(), player = this.world.getPlayerId();
    const actions = this.world.actions.exportSnapshot().history;
    const rel = this.world.optionalModule("relationships")?.exportSnapshot();
    const signature = [now, player, this.world.events.getHistory().length, actions.length, rel?.favors.length ?? 0,
      rel?.promises.length ?? 0, rel?.promises.filter(p => p.status !== "pending").length ?? 0].join("|");
    if (signature === this.seen) return;
    const pending: { at: number; order: number; npcId: EntityId; make: (mind: Mind) => void }[] = [];
    const add = (npcId: EntityId, at: number, sourceRef: string, make: (mind: Mind) => void) => {
      if (npcId === player || at > now || this.world.entities.get(npcId)?.type !== EntityType.HUMAN) return;
      if (this.minds.get(npcId)?.sources.has(sourceRef)) return;
      pending.push({ at, order: pending.length, npcId, make });
    };
    // Conversations: both parties' exact words, remembered by the NPC.
    for (const r of actions) {
      const q = r.action.request;
      if (q.kind !== "dialogue" || r.status !== "succeeded") continue;
      add(q.npcId, r.endedAt, `action:${r.action.id}`, mind => this.form(mind, { at: r.endedAt, kind: "conversation",
        summary: `Spoke with ${this.nameOf(q.actorId)}.`, participantIds: [q.actorId], locationId: r.action.originId, sourceRef: `action:${r.action.id}`,
        quotes: [{ speakerId: q.actorId, words: q.playerWords }, { speakerId: q.npcId, words: q.npcWords }], appraisals: [], salience: 40 }));
    }
    // What people saw and were told.
    for (const e of this.world.entities.getAll()) {
      if (e.type !== EntityType.HUMAN || e.id === player) continue;
      for (const r of this.world.knowledge.getReports(e.id)) {
        add(e.id, r.learnedAt, `report:${r.id}`, mind => {
          if (r.kind === "observed")
            this.form(mind, { at: r.learnedAt, kind: "witnessed", summary: r.text, participantIds: [], locationId: r.locationId, sourceRef: `report:${r.id}`,
              claim: { topic: r.topic, text: r.text, confidence: 90 }, appraisals: this.deedAppraisal(mind, r.deed, 100), salience: 50 });
          else {
            // How far a report is believed depends on what the listener remembers of the teller,
            // and on how many tellings it has been through.
            const teller = this.dispositionOf(mind, r.senderId, r.learnedAt);
            const confidence = clamp(60 + Math.trunc(teller.regard / 3) - 10 * ((r.hops ?? 1) - 1), 10, 85);
            // Hearsay about someone's deed counts for at most half of seeing it, and less if doubted.
            this.form(mind, { at: r.learnedAt, kind: "told", summary: `${this.nameOf(r.senderId)} reported: ${r.text}`, participantIds: [r.senderId], locationId: null,
              sourceRef: `report:${r.id}`, claim: { topic: r.topic, text: r.text, confidence }, appraisals: this.deedAppraisal(mind, r.deed, Math.trunc(confidence / 2)), salience: 45 });
          }
        });
      }
    }
    // Promises and favors.
    for (const p of rel?.promises ?? []) {
      for (const [self, other] of [[p.recipientId, p.makerId], [p.makerId, p.recipientId]] as const) {
        add(self, p.agreedAt, `promise:${p.id}:agreed`, mind => this.form(mind, { at: p.agreedAt, kind: "agreement",
          summary: self === p.makerId ? `Promised ${this.nameOf(other)}: ${p.description}` : `${this.nameOf(other)} promised: ${p.description}`,
          participantIds: [other], locationId: p.locationId, sourceRef: `promise:${p.id}:agreed`, appraisals: [], salience: 50 }));
        if (p.status === "pending") continue;
        const kept = p.status === "kept";
        add(self, p.resolvedAt, `promise:${p.id}:${p.status}`, mind => this.form(mind, { at: p.resolvedAt!, kind: kept ? "kept_promise" : "broken_promise",
          summary: `${self === p.makerId ? "I" : this.nameOf(p.makerId)} ${kept ? "kept" : "did not keep"} the promise: ${p.description}`,
          participantIds: [other], locationId: p.locationId, sourceRef: `promise:${p.id}:${p.status}`,
          appraisals: [{ value: "honesty", effect: kept ? "upholds" : "violates", agentId: p.makerId }], salience: kept ? 55 : 75 }));
      }
    }
    for (const f of rel?.favors ?? []) {
      const ref = `favor:${f.benefactorId}:${f.sourceId}`;
      add(f.witnessId, f.recordedAt, ref, mind => this.form(mind, { at: f.recordedAt, kind: "favor", summary: `${this.nameOf(f.benefactorId)}: ${f.description}`,
        participantIds: [f.benefactorId], locationId: null, sourceRef: ref, appraisals: [{ value: "generosity", effect: "upholds", agentId: f.benefactorId }], salience: 60 }));
    }
    pending.sort((a, b) => a.at - b.at || a.order - b.order);
    for (const p of pending) p.make(this.mind(p.npcId));
    this.seen = signature;
  }

  // ---------------------------------------------------------------- reading the mind

  recall(npcId: EntityId, filter: { aboutId?: EntityId; topic?: string; since?: SimulationTime } = {}): Memory[] {
    this.perceive();
    return structuredClone((this.minds.get(npcId)?.memories ?? []).filter(m =>
      (filter.aboutId === undefined || m.participantIds.includes(filter.aboutId) || m.appraisals.some(a => a.agentId === filter.aboutId)) &&
      (filter.topic === undefined || m.claim?.topic === filter.topic) && (filter.since === undefined || m.at >= filter.since)));
  }

  /** The emotions someone feels now, strongest first. */
  emotions(npcId: EntityId): { emotion: Emotion; intensity: number; targetId: EntityId | null; memoryId: string }[] {
    this.perceive();
    const now = this.world.getTime();
    return (this.minds.get(npcId)?.memories ?? []).flatMap(m => {
      if (!m.feeling) return [];
      const elapsed = now - m.at, d = m.feeling.durationSeconds;
      if (elapsed < 0 || elapsed >= d) return [];
      const intensity = Math.trunc(m.feeling.intensity * (d - elapsed) / d);
      return intensity > 0 ? [{ emotion: m.feeling.emotion, intensity, targetId: m.feeling.targetId, memoryId: m.id }] : [];
    }).sort((a, b) => b.intensity - a.intensity || a.memoryId.localeCompare(b.memoryId));
  }

  /** What the person believes about a topic, and the other accounts they have met. */
  belief(npcId: EntityId, topic: string): HeldBelief | undefined {
    this.perceive();
    const mind = this.minds.get(npcId);
    if (!mind) return undefined;
    const claims = new Map<string, { confidence: number; latest: number; basis: string[] }>();
    const support = (t: string, confidence: number, at: number, ref: string) => {
      const c = claims.get(t) ?? claims.set(t, { confidence: 0, latest: Number.MIN_SAFE_INTEGER, basis: [] }).get(t)!;
      c.confidence = Math.max(c.confidence, confidence); c.latest = Math.max(c.latest, at); c.basis.push(ref);
    };
    for (const b of mind.priorBeliefs) if (b.topic === topic) support(b.text, b.confidence, Number.MIN_SAFE_INTEGER, "prior");
    for (const m of mind.memories) if (m.claim?.topic === topic) support(m.claim.text, m.claim.confidence, m.at, m.id);
    const ranked = [...claims].sort((a, b) => b[1].confidence - a[1].confidence || b[1].latest - a[1].latest || a[0].localeCompare(b[0]));
    if (!ranked.length) return undefined;
    const [held, h] = ranked[0]!, rest = ranked.slice(1);
    return { topic, text: held, confidence: h.confidence, basis: h.basis,
      alternatives: rest.map(([t, c]) => ({ text: t, confidence: c.confidence, basis: c.basis })) };
  }

  /** How someone regards another person, from what they remember of them. */
  disposition(npcId: EntityId, otherId: EntityId): Disposition {
    this.perceive();
    const mind = this.minds.get(npcId);
    return mind ? this.dispositionOf(mind, otherId, this.world.getTime()) : { regard: 0, band: "neutral", encounters: 0, basis: [] };
  }

  /** A need's current satisfaction, 0–100. */
  need(npcId: EntityId, need: NeedId): number {
    const s = this.minds.get(npcId)?.needs[need] ?? DEFAULT_NEED;
    return clamp(s.level - Math.trunc(s.decayPerHour * (this.world.getTime() - s.since) / TIME.HOUR), 0, 100);
  }

  goals(npcId: EntityId): Goal[] {
    return structuredClone(this.minds.get(npcId)?.goals ?? []);
  }

  /** How the person responds to a request, in character, with the reasons. */
  consider(npcId: EntityId, request: Request): Reaction {
    if (!this.isNpc(npcId)) throw new Error("Only an active, non-player human can consider a request.");
    if (!text(request.description, 400) || !this.world.entities.has(request.requesterId)) throw new Error("Invalid request.");
    this.perceive();
    const mind = this.mind(npcId), personality = this.personality(npcId), reasons: Reason[] = [];
    const push = (r: Reason) => { if (r.weight !== 0) reasons.push(r); };
    for (const v of request.serves ?? []) push({ kind: "value", ref: v, weight: Math.trunc((mind.values[v] - 40) / 2), note: `It serves ${v}.` });
    for (const v of request.offends ?? []) push({ kind: "value", ref: v, weight: -Math.trunc(mind.values[v] * 0.8), note: `It offends ${v}.` });
    const active = new Map(mind.goals.filter(g => g.status === "active").map(g => [g.id, g]));
    for (const id of request.advancesGoalIds ?? []) { const g = active.get(id); if (g) push({ kind: "goal", ref: id, weight: Math.trunc(g.priority / 2), note: `It advances: ${g.description}` }); }
    for (const id of request.hindersGoalIds ?? []) { const g = active.get(id); if (g) push({ kind: "goal", ref: id, weight: -Math.trunc(g.priority * 0.6), note: `It hinders: ${g.description}` }); }
    const d = this.dispositionOf(mind, request.requesterId, this.world.getTime());
    push({ kind: "regard", ref: request.requesterId, weight: Math.trunc(d.regard / 2), note: `Regard for the person asking: ${d.band}.` });
    for (const e of this.emotions(npcId).filter(e => e.targetId === request.requesterId)) {
      const sign = e.emotion === "gratitude" || e.emotion === "joy" ? 1 : e.emotion === "anger" || e.emotion === "fear" ? -1 : 0;
      push({ kind: "emotion", ref: e.memoryId, weight: sign * Math.trunc(e.intensity / 3), note: `Still feels ${e.emotion} toward them.` });
    }
    if (request.premise) {
      const b = this.belief(npcId, request.premise.topic);
      if (b && b.text !== request.premise.text && b.confidence >= 50)
        push({ kind: "belief", ref: request.premise.topic, weight: -Math.trunc(b.confidence / 2), note: `Believes otherwise: ${b.text}` });
      else if (b && b.text === request.premise.text) push({ kind: "belief", ref: request.premise.topic, weight: Math.trunc(b.confidence / 5), note: "Shares the premise." });
    }
    if (request.costs) {
      const level = this.need(npcId, request.costs);
      if (level < 40) push({ kind: "need", ref: request.costs, weight: -(40 - level), note: `Short of ${request.costs}.` });
    }
    push({ kind: "temperament", ref: "agreeableness", weight: Math.trunc((personality.agreeableness - 50) / 5), note: "Temperament." });
    const total = reasons.reduce((s, r) => s + r.weight, 0);
    // Patient, agreeable people hesitate across a wider band before refusing outright.
    const band = 10 + Math.trunc(personality.patience / 10);
    return { response: total >= band ? "agree" : total <= -band ? "refuse" : "hesitate", score: total,
      reasons: reasons.sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight) || a.ref.localeCompare(b.ref)) };
  }

  /** Visible bearing: the strongest present emotion, if strong enough for anyone to notice. */
  demeanor(npcId: EntityId): Emotion | null {
    const top = this.emotions(npcId)[0];
    return top && top.intensity >= 40 ? top.emotion : null;
  }

  // ---------------------------------------------------------------- persistence

  exportSnapshot(): MindSnapshot[] {
    this.perceive();
    return [...this.minds.values()].sort((a, b) => a.npcId.localeCompare(b.npcId)).map(m => this.export(m));
  }

  restore(snapshot: unknown): void {
    if (!Array.isArray(snapshot)) throw new Error("Invalid saved minds.");
    const minds = new Map<EntityId, Mind>();
    for (const raw of snapshot) {
      const fail = (what: string): never => { throw new Error(`Invalid saved mind: ${what}.`); };
      if (!object(raw) || typeof raw.npcId !== "string" || minds.has(raw.npcId) || this.world.entities.get(raw.npcId)?.type !== EntityType.HUMAN) fail("identity");
      const r = raw as unknown as MindSnapshot;
      if (!object(r.values) || Object.keys(r.values).length !== VALUES.length || !VALUES.every(v => score(r.values[v]))) fail("values");
      if (!object(r.needs) || Object.keys(r.needs).length !== NEEDS.length || !NEEDS.every(n => {
        const s = r.needs[n]; return object(s) && score(s.level) && Number.isInteger(s.decayPerHour) && s.decayPerHour >= 0 && Number.isSafeInteger(s.since);
      })) fail("needs");
      if (!Array.isArray(r.goals) || !Array.isArray(r.priorBeliefs) || !Array.isArray(r.memories) || r.memories.length > MAX_MEMORIES) fail("lists");
      const mind: Mind = { npcId: r.npcId, values: { ...r.values }, needs: structuredClone(r.needs) as Record<NeedId, NeedState>, goals: [], priorBeliefs: [], memories: [], sources: new Set() };
      for (const g of r.goals) {
        if (!object(g) || !text(g.id, 128) || !text(g.description, 400) || !(VALUES as readonly string[]).includes(g.serves) || !score(g.priority) ||
          (g.deadline !== null && !Number.isSafeInteger(g.deadline)) || !["active", "achieved", "abandoned"].includes(g.status) || !Number.isSafeInteger(g.since) ||
          mind.goals.some(x => x.id === g.id)) fail(`goal ${String(object(g) ? g.id : g)}`);
        mind.goals.push(structuredClone(g));
      }
      for (const b of r.priorBeliefs) { if (!object(b) || !text(b.topic, 200) || !text(b.text) || !score(b.confidence)) fail("belief"); mind.priorBeliefs.push(structuredClone(b)); }
      let last = Number.MIN_SAFE_INTEGER;
      for (const m of r.memories) {
        if (!object(m) || !text(m.id, 160) || !Number.isSafeInteger(m.at) || m.at > this.world.getTime() || m.at < last || !text(m.summary, 8000) ||
          !["conversation", "witnessed", "told", "agreement", "kept_promise", "broken_promise", "favor", "decision", "evidence", "authored"].includes(m.kind) ||
          !Array.isArray(m.participantIds) || !text(m.sourceRef, 300) || mind.sources.has(m.sourceRef) || !score(m.salience) ||
          !Array.isArray(m.appraisals) || !object(m.regard) || (m.feeling !== null && (!object(m.feeling) || !(EMOTIONS as readonly string[]).includes(m.feeling.emotion) ||
          !score(m.feeling.intensity) || !Number.isSafeInteger(m.feeling.durationSeconds) || m.feeling.durationSeconds <= 0)) ||
          (m.claim !== undefined && (!object(m.claim) || !text(m.claim.topic, 200) || !text(m.claim.text, 8000) || !score(m.claim.confidence))))
          fail(`memory ${String(object(m) ? m.id : m)}`);
        last = m.at;
        mind.memories.push(structuredClone(m)); mind.sources.add(m.sourceRef);
      }
      minds.set(mind.npcId, mind);
    }
    this.minds = minds;
    this.seen = "";
  }

  // ---------------------------------------------------------------- internals

  private form(mind: Mind, m: Omit<Memory, "id" | "feeling" | "regard">): Memory {
    if (mind.memories.length >= MAX_MEMORIES) throw new Error("Memory capacity reached.");
    const personality = this.personality(mind.npcId);
    let feeling: Feeling | null = null;
    const regard: Record<EntityId, number> = {};
    for (const a of m.appraisals) {
      const weight = Math.trunc(mind.values[a.value] * (a.weight ?? 100) / 100), self = a.agentId === mind.npcId;
      const intensity = clamp(Math.trunc(
        self ? (a.effect === "upholds" ? weight / 2 : weight * personality.integrity / 100)
          : (a.effect === "upholds" ? weight * 0.8 : weight * (50 + (100 - personality.agreeableness) / 2) / 100)), 0, 100);
      const emotion: Emotion = self ? (a.effect === "upholds" ? "pride" : "shame") : (a.effect === "upholds" ? "gratitude" : "anger");
      if (!self) regard[a.agentId] = clamp((regard[a.agentId] ?? 0) + (a.effect === "upholds" ? 1 : -1) * weight, -100, 100);
      if (intensity > 0 && (!feeling || intensity > feeling.intensity))
        feeling = { emotion, intensity, targetId: self ? null : a.agentId,
          // Calm people get over things faster: one to three days.
          durationSeconds: TIME.DAY + Math.trunc(TIME.DAY * 2 * (100 - personality.emotionalStability) / 100) };
    }
    const memory: Memory = { id: `${mind.npcId}:m${String(mind.memories.length + 1).padStart(5, "0")}`, ...structuredClone(m), feeling, regard };
    if (mind.memories.length && memory.at < mind.memories.at(-1)!.at) {
      // Authored history can be added late; keep memories in the order they happened.
      const i = mind.memories.findIndex(x => x.at > memory.at);
      mind.memories.splice(i, 0, memory);
    } else mind.memories.push(memory);
    mind.sources.add(memory.sourceRef);
    return memory;
  }

  private deedAppraisal(mind: Mind, deed: { agentId: EntityId; value: string; effect: "upholds" | "violates" } | undefined, weight: number): Appraisal[] {
    // People know their own deeds; being told of them changes nothing.
    if (!deed || deed.agentId === mind.npcId || !(VALUES as readonly string[]).includes(deed.value) || weight <= 0) return [];
    return [{ value: deed.value as ValueId, effect: deed.effect, agentId: deed.agentId, ...(weight < 100 && { weight }) }];
  }

  private dispositionOf(mind: Mind, otherId: EntityId, at: number): Disposition {
    let total = 0, encounters = 0;
    const basis: string[] = [];
    for (const m of mind.memories) {
      if (m.at > at || !(m.participantIds.includes(otherId) || otherId in m.regard)) continue;
      encounters++;
      const r = m.regard[otherId] ?? 0;
      if (!r) continue;
      // Older memories count for less, but never for nothing.
      const ageDays = Math.max(0, Math.trunc((at - m.at) / TIME.DAY));
      total += Math.trunc(r * Math.max(25, 100 - Math.trunc(ageDays * 75 / 365)) / 100);
      basis.push(m.id);
    }
    const regard = clamp(total, -100, 100);
    const band = regard <= -50 ? "hostile" : regard <= -15 ? "wary" : regard < 15 ? "neutral" : regard < 50 ? "friendly" : "warm";
    return { regard, band, encounters, basis };
  }

  private addGoalTo(mind: Mind, g: Omit<Goal, "status" | "since">): Goal {
    if (!object(g) || !text(g.id, 128) || !text(g.description, 400) || !(VALUES as readonly string[]).includes(g.serves) || !score(g.priority) ||
      (g.deadline !== null && (!Number.isSafeInteger(g.deadline) || g.deadline < this.world.getTime())) || mind.goals.some(x => x.id === g.id))
      throw new Error("Invalid or duplicate goal.");
    const goal: Goal = { id: g.id, description: g.description, serves: g.serves, priority: g.priority, deadline: g.deadline, status: "active", since: this.world.getTime() };
    mind.goals.push(goal);
    return structuredClone(goal);
  }

  private mind(npcId: EntityId): Mind {
    let mind = this.minds.get(npcId);
    if (!mind) {
      mind = { npcId, values: Object.fromEntries(VALUES.map(v => [v, NEUTRAL_VALUE])) as Record<ValueId, number>,
        needs: Object.fromEntries(NEEDS.map(n => [n, { ...DEFAULT_NEED, since: this.world.getTime() }])) as Record<NeedId, NeedState>,
        goals: [], priorBeliefs: [], memories: [], sources: new Set() };
      this.minds.set(npcId, mind);
    }
    return mind;
  }

  private export(m: Mind): MindSnapshot {
    return structuredClone({ npcId: m.npcId, values: m.values, needs: m.needs, goals: m.goals, priorBeliefs: m.priorBeliefs, memories: m.memories });
  }

  private personality(npcId: EntityId): Personality {
    return this.world.entities.get(npcId)?.npcProfile?.personality ?? NEUTRAL_PERSONALITY;
  }

  private nameOf(id: EntityId): string {
    return this.world.entities.get(id)?.name ?? "someone";
  }

  private isNpc(id: EntityId): boolean {
    const e = this.world.entities.get(id);
    return e?.type === EntityType.HUMAN && e.status === EntityStatus.ACTIVE && id !== this.world.getPlayerId();
  }
}
