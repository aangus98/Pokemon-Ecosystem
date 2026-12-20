/** Phase II.6.4 — social networks.
 *
 * Different inhabitants know and believe different things, because of whom
 * they know and what reaches them:
 *
 * - **Ties** are directional. How Elm sees the lifeguard (a friend, closeness
 *   70) need not be how the lifeguard sees Elm. Regard, from each person's own
 *   memories (II.6.1), is directional too.
 * - **Gossip.** Topics can become the talk of the town. Every hour, people who are
 *   together pass on what they believe about them, to those they are close
 *   enough to — talkative people to more, principled people only what they are
 *   fairly sure of, and nobody about someone to their face. What is passed on is
 *   the teller's own account, so accounts diverge along different paths. Each
 *   telling loses a little confidence.
 * - **Deeds** reported in a claim shape regard. Seeing it counts in full, being
 *   shown proof counts for most of it, hearsay for at most half.
 * - **Reputation** is scoped: what the people in one place think of someone,
 *   overall or on one value, from their own memories, firsthand or not.
 * - **Evidence** (a document, photo, specimen) carries its claim with it. Shown
 *   to someone, it convinces more than any telling; it can be handed on, and a
 *   holder shows it when the topic comes up.
 * - **Provenance.** Every account someone holds can be traced back, telling by
 *   telling, to who first saw it or what they held beforehand. */
import { TIME } from "../engine/clock.js";
import type { JsonValue } from "../engine/events.js";
import { EntityStatus, EntityType, SimulationTier } from "../engine/types.js";
import type { EntityId, LocationId, SimulationTime } from "../engine/types.js";
import { canReachTime } from "../engine/validation.js";
import type { WorldState } from "../saves/worldstate.js";
import type { Deed, KnowledgeReport } from "./knowledge.js";
import type { Disposition, ValueId } from "./psychology.js";
import { VALUES } from "./psychology.js";

const GOSSIP = "social.gossip";
const TIE_KINDS = ["family", "friend", "colleague", "acquaintance", "rival"] as const;
const EVIDENCE_KINDS = ["document", "photo", "specimen", "recording"] as const;
const WAKING = { from: 8 * TIME.HOUR, to: 20 * TIME.HOUR } as const;

export type TieKind = typeof TIE_KINDS[number];
export interface Tie {
  readonly fromId: EntityId;
  readonly toId: EntityId;
  readonly kind: TieKind;
  /** How close the first feels to the second, 0–100. */
  readonly closeness: number;
  readonly since: SimulationTime;
}
export interface Evidence {
  readonly id: string;
  readonly kind: typeof EVIDENCE_KINDS[number];
  readonly description: string;
  readonly claim: { readonly topic: string; readonly text: string; readonly deed?: Deed };
  readonly holderId: EntityId;
  readonly createdAt: SimulationTime;
  /** Who has been shown it, and when. */
  readonly shown: readonly { readonly to: EntityId; readonly by: EntityId; readonly at: SimulationTime }[];
}
export interface Telling {
  readonly by: EntityId;
  readonly to: EntityId;
  readonly topic: string;
  readonly text: string;
  readonly at: SimulationTime;
  readonly hops: number;
}
export interface ProvenanceStep {
  readonly kind: "told" | "witnessed" | "shown" | "prior" | "authored" | "unknown";
  readonly by: EntityId | null;
  readonly at: SimulationTime | null;
  readonly locationId: LocationId | null;
}
export interface Account {
  readonly text: string;
  readonly confidence: number;
  readonly held: boolean;
  /** One chain per source, nearest telling first, back to the origin. */
  readonly chains: readonly (readonly ProvenanceStep[])[];
}
export interface Reputation {
  readonly subjectId: EntityId;
  readonly scopeId: LocationId;
  readonly facet: ValueId | null;
  /** People in scope (excluding the subject and the player). */
  readonly members: number;
  /** Of those, how many have any memory of the subject. */
  readonly aware: number;
  /** Mean regard among the aware, −100..100. */
  readonly regard: number;
  readonly band: Disposition["band"];
}
export interface SocialSnapshot {
  readonly ties: readonly Tie[];
  readonly topics: readonly { readonly topic: string; readonly until: SimulationTime | null }[];
  readonly evidence: readonly Evidence[];
  readonly tellings: readonly Telling[];
}

type SocialWorld = Pick<WorldState, "entities" | "events" | "knowledge" | "getTime" | "getCurrentDate" | "getPlayerId" | "optionalModule">;
const object = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
const id = (x: unknown): x is string => typeof x === "string" && /^[a-z0-9][a-z0-9._:-]{0,127}$/.test(x);
const words = (x: unknown, max = 400): x is string => typeof x === "string" && x.trim() === x && x.length > 0 && x.length <= max && !x.includes("\0");
const score = (x: unknown): x is number => Number.isInteger(x) && (x as number) >= 0 && (x as number) <= 100;
const band = (r: number): Disposition["band"] => r <= -50 ? "hostile" : r <= -15 ? "wary" : r < 15 ? "neutral" : r < 50 ? "friendly" : "warm";

export class SocialSystem {
  private ties = new Map<string, Tie>();
  private topics = new Map<string, SimulationTime | null>();
  private evidence = new Map<string, Evidence>();
  private tellings: Telling[] = [];
  private told = new Set<string>();

  constructor(private readonly world: SocialWorld) {
    world.events.registerHandler(GOSSIP, { execute: (_e, report) => report(this.gossip()) });
  }

  // ---------------------------------------------------------------- ties

  /** How one person sees another. Directional: set each side separately. */
  tie(fromId: EntityId, toId: EntityId, t: { kind: TieKind; closeness: number }): Tie {
    if (fromId === toId || !this.isHuman(fromId) || !this.isHuman(toId) || !TIE_KINDS.includes(t.kind) || !score(t.closeness)) throw new Error("Invalid tie.");
    const tie: Tie = { fromId, toId, kind: t.kind, closeness: t.closeness, since: this.ties.get(`${fromId}>${toId}`)?.since ?? this.world.getTime() };
    this.ties.set(`${fromId}>${toId}`, tie);
    return structuredClone(tie);
  }

  getTie(fromId: EntityId, toId: EntityId): Tie | undefined {
    return structuredClone(this.ties.get(`${fromId}>${toId}`));
  }

  /** Everyone the person has a tie to, closest first. */
  /** Every tie, grouped by who feels it, each group ordered as network() orders it: one copy for a whole day's round. */
  networks(): Map<EntityId, Tie[]> {
    const out = new Map<EntityId, Tie[]>();
    for (const t of structuredClone([...this.ties.values()])) { const list = out.get(t.fromId); if (list) list.push(t); else out.set(t.fromId, [t]); }
    for (const list of out.values()) list.sort((a, b) => b.closeness - a.closeness || a.toId.localeCompare(b.toId));
    return out;
  }

  network(fromId: EntityId): Tie[] {
    return structuredClone([...this.ties.values()].filter(t => t.fromId === fromId).sort((a, b) => b.closeness - a.closeness || a.toId.localeCompare(b.toId)));
  }

  /** One person's view of another: the tie they feel, and the regard their memories give. */
  view(fromId: EntityId, toId: EntityId): { tie: Tie | null; disposition: Disposition } {
    const mind = this.world.optionalModule("psychology")!;
    return { tie: this.getTie(fromId, toId) ?? null, disposition: this.isNpc(fromId) ? mind.disposition(fromId, toId) : { regard: 0, band: "neutral", encounters: 0, basis: [] } };
  }

  // ---------------------------------------------------------------- rumors

  /** Make a topic the talk of the town, until a time if given. */
  newsworthy(topic: string, until: SimulationTime | null = null): void {
    if (!words(topic, 200) || (until !== null && (!Number.isSafeInteger(until) || until <= this.world.getTime()))) throw new Error("Invalid topic.");
    this.topics.set(topic, until);
    if (!this.world.events.getPending().some(e => e.type === GOSSIP)) {
      const now = this.world.getCurrentDate();
      const intoHour = now.getUTCMinutes() * TIME.MINUTE + now.getUTCSeconds();
      const dueAt = this.world.getTime() + (TIME.HOUR - intoHour);
      if (canReachTime(this.world, dueAt)) this.world.events.schedule({ type: GOSSIP, kind: "recurring", dueAt, repeatEvery: TIME.HOUR, entityIds: [] });
    }
  }

  getTellings(filter: { by?: EntityId; to?: EntityId; topic?: string } = {}): Telling[] {
    return structuredClone(this.tellings.filter(t => (filter.by === undefined || t.by === filter.by) && (filter.to === undefined || t.to === filter.to) &&
      (filter.topic === undefined || t.topic === filter.topic)));
  }

  /** Every account the person has met on a topic, which they hold, and where each came from. */
  accounts(npcId: EntityId, topic: string): Account[] {
    const mind = this.world.optionalModule("psychology")!;
    const b = this.isNpc(npcId) ? mind.belief(npcId, topic) : undefined;
    if (!b) return [];
    const memories = new Map(mind.recall(npcId, { topic }).map(m => [m.id, m]));
    const chain = (basis: string): ProvenanceStep[] => {
      if (basis === "prior") return [{ kind: "prior", by: npcId, at: null, locationId: null }];
      const m = memories.get(basis);
      if (!m) return [{ kind: "unknown", by: null, at: null, locationId: null }];
      if (m.kind === "evidence") return [{ kind: "shown", by: m.participantIds[0] ?? null, at: m.at, locationId: m.locationId }];
      if (m.kind === "authored") return [{ kind: "authored", by: npcId, at: m.at, locationId: m.locationId }];
      const reportId = m.sourceRef.startsWith("report:") ? m.sourceRef.slice(7) : null;
      return reportId ? this.trace(npcId, reportId) : [{ kind: "unknown", by: null, at: m.at, locationId: m.locationId }];
    };
    return [{ text: b.text, confidence: b.confidence, held: true, basis: b.basis }, ...b.alternatives.map(a => ({ ...a, held: false }))]
      .map(a => ({ text: a.text, confidence: a.confidence, held: a.held, chains: a.basis.map(chain) }));
  }

  // ---------------------------------------------------------------- reputation

  /** What the people in a place think of someone, overall or on one value. */
  reputation(subjectId: EntityId, scopeId: LocationId, facet: ValueId | null = null): Reputation {
    if (!this.world.entities.has(subjectId) || !this.isPlace(scopeId) || (facet !== null && !(VALUES as readonly string[]).includes(facet))) throw new Error("Invalid reputation query.");
    const mind = this.world.optionalModule("psychology")!;
    let members = 0, aware = 0, total = 0;
    for (const e of this.world.entities.getAll()) {
      if (e.id === subjectId || !this.isNpc(e.id) || !e.locationId || !this.chain(e.locationId).includes(scopeId)) continue;
      members++;
      const memories = mind.recall(e.id, { aboutId: subjectId });
      if (!memories.length) continue;
      aware++;
      total += facet === null ? mind.disposition(e.id, subjectId).regard
        : Math.max(-100, Math.min(100, memories.filter(m => m.appraisals.some(a => a.agentId === subjectId && a.value === facet)).reduce((s, m) => s + (m.regard[subjectId] ?? 0), 0)));
    }
    const regard = aware ? Math.trunc(total / aware) : 0;
    return { subjectId, scopeId, facet, members, aware, regard, band: band(regard) };
  }

  // ---------------------------------------------------------------- evidence

  createEvidence(e: { id: string; kind: Evidence["kind"]; description: string; claim: { topic: string; text: string; deed?: Deed }; holderId: EntityId }): Evidence {
    if (!id(e.id) || this.evidence.has(e.id) || !EVIDENCE_KINDS.includes(e.kind) || !words(e.description) || !object(e.claim) || !words(e.claim.topic, 200) ||
      !words(e.claim.text, 2000) || !this.isHuman(e.holderId) || (e.claim.deed !== undefined && !this.validDeed(e.claim.deed))) throw new Error("Invalid evidence.");
    const item: Evidence = { id: e.id, kind: e.kind, description: e.description, claim: structuredClone(e.claim), holderId: e.holderId, createdAt: this.world.getTime(), shown: [] };
    this.evidence.set(item.id, item);
    return structuredClone(item);
  }

  getEvidence(evidenceId: string): Evidence | undefined {
    return structuredClone(this.evidence.get(evidenceId));
  }

  /** The holder shows it to someone with them. Shown once per person. */
  present(evidenceId: string, viewerId: EntityId): Evidence {
    const item = this.evidence.get(evidenceId);
    if (!item) throw new Error("Unknown evidence.");
    this.requireTogether(item.holderId, viewerId);
    if (!this.isNpc(viewerId)) throw new Error("Only a non-player person can be shown evidence.");
    if (item.shown.some(s => s.to === viewerId)) return structuredClone(item);
    const now = this.world.getTime();
    this.world.optionalModule("psychology")!.recordEvidence(viewerId, { sourceRef: `evidence:${item.id}`,
      summary: `${this.name(item.holderId)} showed a ${item.kind}: ${item.description}`, presenterId: item.holderId,
      locationId: this.world.entities.get(viewerId)!.locationId, claim: { topic: item.claim.topic, text: item.claim.text }, ...(item.claim.deed && { deed: item.claim.deed }) });
    const shown: Evidence = { ...item, shown: [...item.shown, { to: viewerId, by: item.holderId, at: now }] };
    this.evidence.set(item.id, shown);
    return structuredClone(shown);
  }

  /** Give it to someone with them. */
  handOver(evidenceId: string, toId: EntityId): Evidence {
    const item = this.evidence.get(evidenceId);
    if (!item) throw new Error("Unknown evidence.");
    this.requireTogether(item.holderId, toId);
    const moved: Evidence = { ...item, holderId: toId };
    this.evidence.set(item.id, moved);
    return structuredClone(moved);
  }

  // ---------------------------------------------------------------- persistence

  isEmpty(): boolean {
    return !this.ties.size && !this.topics.size && !this.evidence.size && !this.tellings.length;
  }

  exportSnapshot(): SocialSnapshot {
    return structuredClone({ ties: [...this.ties.values()], topics: [...this.topics].map(([topic, until]) => ({ topic, until })),
      evidence: [...this.evidence.values()], tellings: this.tellings });
  }

  restore(s: unknown): void {
    if (!object(s) || !Array.isArray(s.ties) || !Array.isArray(s.topics) || !Array.isArray(s.evidence) || !Array.isArray(s.tellings)) throw new Error("Invalid saved social network.");
    const now = this.world.getTime(), ties = new Map<string, Tie>(), topics = new Map<string, SimulationTime | null>(), evidence = new Map<string, Evidence>();
    for (const t of s.ties as Tie[]) {
      const key = object(t) ? `${t.fromId}>${t.toId}` : "";
      if (!object(t) || ties.has(key) || t.fromId === t.toId || !this.isHuman(t.fromId) || !this.isHuman(t.toId) || !TIE_KINDS.includes(t.kind) ||
        !score(t.closeness) || !Number.isSafeInteger(t.since) || t.since > now) throw new Error("Invalid saved tie.");
      ties.set(key, structuredClone(t));
    }
    for (const t of s.topics as { topic: string; until: SimulationTime | null }[]) {
      if (!object(t) || !words(t.topic, 200) || topics.has(t.topic) || (t.until !== null && !Number.isSafeInteger(t.until))) throw new Error("Invalid saved topic.");
      topics.set(t.topic, t.until);
    }
    for (const e of s.evidence as Evidence[]) {
      if (!object(e) || !id(e.id) || evidence.has(e.id) || !EVIDENCE_KINDS.includes(e.kind) || !words(e.description) || !object(e.claim) ||
        !words(e.claim.topic, 200) || !words(e.claim.text, 2000) || !this.isHuman(e.holderId) || !Number.isSafeInteger(e.createdAt) || e.createdAt > now ||
        (e.claim.deed !== undefined && !this.validDeed(e.claim.deed)) || !Array.isArray(e.shown) ||
        e.shown.some((x: Evidence["shown"][number]) => !object(x) || typeof x.to !== "string" || typeof x.by !== "string" || !Number.isSafeInteger(x.at) || x.at > now))
        throw new Error("Invalid saved evidence.");
      evidence.set(e.id, structuredClone(e));
    }
    for (const t of s.tellings as Telling[]) {
      if (!object(t) || typeof t.by !== "string" || typeof t.to !== "string" || !words(t.topic, 200) || typeof t.text !== "string" ||
        !Number.isSafeInteger(t.at) || t.at > now || !Number.isSafeInteger(t.hops) || t.hops < 1) throw new Error("Invalid saved telling.");
    }
    this.ties = ties; this.topics = topics; this.evidence = evidence;
    this.tellings = structuredClone(s.tellings as Telling[]);
    this.told = new Set(this.tellings.map(t => this.key(t.by, t.to, t.topic, t.text)));
  }

  // ---------------------------------------------------------------- gossip

  private gossip(): JsonValue {
    const now = this.world.getTime();
    for (const [topic, until] of this.topics) if (until !== null && until <= now) this.topics.delete(topic);
    const into = this.secondsIntoDay();
    if (!this.topics.size || into < WAKING.from || into >= WAKING.to) return { status: "quiet" };
    const finalHour = into >= WAKING.to - TIME.HOUR;
    const mind = this.world.optionalModule("psychology")!;
    const byPlace = new Map<LocationId, EntityId[]>();
    for (const e of this.world.entities.getAll())
      if (this.isNpc(e.id) && e.locationId) (byPlace.get(e.locationId) ?? byPlace.set(e.locationId, []).get(e.locationId)!).push(e.id);
    let passed = 0, shown = 0;
    // Everyone speaks from what they believed at the start of the hour.
    const plans: { by: EntityId; to: EntityId; topic: string }[] = [];
    for (const people of byPlace.values()) {
      if (people.length < 2) continue;
      for (const by of people) {
        const p = this.world.entities.get(by)!.npcProfile?.personality;
        // Talkative people share with acquaintances; reserved ones only with those close to them.
        const reach = 60 - Math.trunc((p?.extraversion ?? 50) / 2);
        for (const to of people) {
          const tie = this.ties.get(`${by}>${to}`);
          if (to === by || !tie || tie.kind === "rival" || tie.closeness < reach) continue;
          // Far from the player, talk is simulated coarsely: once a day, in the last waking hour.
          if (!finalHour && (this.tierOf(by) === SimulationTier.GLOBAL || this.tierOf(to) === SimulationTier.GLOBAL)) continue;
          for (const topic of this.topics.keys()) plans.push({ by, to, topic });
        }
      }
    }
    const beliefs = new Map<string, ReturnType<typeof mind.belief>>();
    const believed = (who: EntityId, topic: string) => {
      const k = `${who}|${topic}`;
      if (!beliefs.has(k)) beliefs.set(k, mind.belief(who, topic));
      return beliefs.get(k);
    };
    for (const p of plans) believed(p.by, p.topic);
    for (const { by, to, topic } of plans) {
      const b = beliefs.get(`${by}|${topic}`);
      // Principled people pass on only what they are fairly sure of.
      const integrity = this.world.entities.get(by)!.npcProfile?.personality.integrity ?? 50;
      if (!b || b.confidence < 30 + Math.trunc(integrity / 3)) continue;
      // Proof is shown rather than told, once to each person.
      const proof = [...this.evidence.values()].find(e => e.holderId === by && e.claim.topic === topic && e.claim.text === b.text && !e.shown.some(s => s.to === to));
      const source = this.sourceOf(by, b.basis[0] ?? "prior", topic);
      if (source.deed?.agentId === to) continue; // Not to their face.
      if (proof) { this.present(proof.id, to); shown++; continue; }
      const k = this.key(by, to, topic, b.text);
      if (this.told.has(k)) continue;
      this.world.knowledge.relay(by, to, { topic, text: b.text, ...(source.deed && { deed: source.deed }) }, source.reportId, source.hops + 1);
      this.told.add(k);
      this.tellings.push({ by, to, topic, text: b.text, at: now, hops: source.hops + 1 });
      passed++;
    }
    return { status: "talked", passed, shown };
  }

  /** What the teller's account rests on, for passing it on. */
  private sourceOf(npcId: EntityId, basis: string, topic: string): { reportId: string; hops: number; deed?: Deed } {
    if (basis === "prior") return { reportId: `prior:${npcId}`, hops: 0 };
    const m = this.world.optionalModule("psychology")!.recall(npcId, { topic }).find(x => x.id === basis);
    if (m?.sourceRef.startsWith("report:")) {
      const r = this.reports(npcId).find(x => x.id === m.sourceRef.slice(7));
      if (r) return { reportId: r.id, hops: r.kind === "observed" ? 0 : r.hops ?? 1, ...(r.deed && { deed: r.deed }) };
    }
    if (m?.sourceRef.startsWith("evidence:")) {
      const e = this.evidence.get(m.sourceRef.slice(9));
      return { reportId: m.sourceRef, hops: 0, ...(e?.claim.deed && { deed: e.claim.deed }) };
    }
    return { reportId: m?.sourceRef ?? `prior:${npcId}`, hops: 0 };
  }

  private trace(npcId: EntityId, reportId: string): ProvenanceStep[] {
    const steps: ProvenanceStep[] = [];
    let who = npcId, rid = reportId;
    for (let i = 0; i < 64; i++) {
      const r = this.reports(who).find(x => x.id === rid);
      if (!r) {
        if (rid.startsWith("prior:")) steps.push({ kind: "prior", by: rid.slice(6), at: null, locationId: null });
        else if (rid.startsWith("evidence:")) steps.push({ kind: "shown", by: this.evidence.get(rid.slice(9))?.shown.find(s => s.to === who)?.by ?? null, at: null, locationId: null });
        else steps.push({ kind: "unknown", by: null, at: null, locationId: null });
        break;
      }
      if (r.kind === "observed") { steps.push({ kind: "witnessed", by: who, at: r.learnedAt, locationId: r.locationId }); break; }
      steps.push({ kind: "told", by: r.senderId, at: r.learnedAt, locationId: null });
      who = r.senderId; rid = r.sourceReportId;
    }
    return steps;
  }

  private reportCache = { at: -1, history: -1, map: new Map<EntityId, KnowledgeReport[]>() };
  private reports(npcId: EntityId): KnowledgeReport[] {
    const now = this.world.getTime(), n = this.world.events.getHistory().length;
    if (this.reportCache.at !== now || this.reportCache.history !== n) this.reportCache = { at: now, history: n, map: new Map() };
    const map = this.reportCache.map;
    if (!map.has(npcId)) map.set(npcId, this.world.knowledge.getReports(npcId));
    return map.get(npcId)!;
  }

  // ---------------------------------------------------------------- helpers

  private key(by: EntityId, to: EntityId, topic: string, text: string): string {
    return JSON.stringify([by, to, topic, text]);
  }

  private secondsIntoDay(): number {
    const d = this.world.getCurrentDate();
    return d.getUTCHours() * TIME.HOUR + d.getUTCMinutes() * TIME.MINUTE + d.getUTCSeconds();
  }

  private chain(placeId: LocationId): LocationId[] {
    const out: LocationId[] = [];
    for (let p: LocationId | null = placeId; p && out.length < 64 && !out.includes(p); p = this.world.entities.get(p)?.locationId ?? null) out.push(p);
    return out;
  }

  private validDeed(d: unknown): d is Deed {
    return object(d) && typeof d.agentId === "string" && this.world.entities.has(d.agentId) && (VALUES as readonly string[]).includes(d.value as string) &&
      (d.effect === "upholds" || d.effect === "violates");
  }

  private requireTogether(a: EntityId, b: EntityId): void {
    const x = this.world.entities.get(a), y = this.world.entities.get(b);
    if (a === b || x?.status !== EntityStatus.ACTIVE || y?.status !== EntityStatus.ACTIVE || !x.locationId || x.locationId !== y.locationId)
      throw new Error("That happens face to face.");
  }

  private tierOf(x: EntityId): SimulationTier {
    return this.world.entities.get(x)?.simulationTier ?? SimulationTier.GLOBAL;
  }

  private isHuman(x: unknown): x is EntityId {
    return typeof x === "string" && this.world.entities.get(x)?.type === EntityType.HUMAN;
  }

  private isNpc(x: EntityId): boolean {
    const e = this.world.entities.get(x);
    return e?.type === EntityType.HUMAN && e.status === EntityStatus.ACTIVE && x !== this.world.getPlayerId();
  }

  private isPlace(x: unknown): x is LocationId {
    const t = typeof x === "string" ? this.world.entities.get(x)?.type : undefined;
    return t === EntityType.LOCATION || t === EntityType.HABITAT;
  }

  private name(entityId: EntityId): string {
    return this.world.entities.get(entityId)?.name ?? "someone";
  }
}
