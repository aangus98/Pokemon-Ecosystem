/** Phase II.6.6 — social continuity.
 *
 * Changing simulation detail must never cost anyone their social history. At
 * every promotion and demotion this module takes a fingerprint of the person:
 * how many memories they had formed and a digest of them, whom they had ties
 * to, what they had committed to, and (for Pokémon) how many impressions they
 * held. Later, `verify` checks that every one of those is still there: memories
 * only ever added to, ties never dropped, commitments never vanished. A breach
 * is reported, never silently repaired.
 *
 * `recap` says what happened to someone while they were at reduced detail:
 * the memories they formed between a demotion and their return, so a promoted
 * person can be picked up where the world left them. `lastConversation` gives a
 * person's own verbatim memory of the last thing said between them and
 * someone else, and how long ago. */
import { SimulationTier } from "../engine/types.js";
import type { EntityId, SimulationTime } from "../engine/types.js";
import type { WorldState } from "../saves/worldstate.js";
import type { Memory } from "./psychology.js";
import type { TierTransition } from "./tiers.js";

export interface Fingerprint {
  readonly entityId: EntityId;
  readonly at: SimulationTime;
  readonly from: SimulationTier;
  readonly to: SimulationTier;
  readonly memories: { readonly count: number; readonly digest: number } | null;
  readonly ties: readonly EntityId[];
  readonly commitments: readonly string[];
  readonly impressions: number | null;
}
export interface Breach {
  readonly entityId: EntityId;
  readonly fingerprintAt: SimulationTime;
  readonly what: "memories" | "ties" | "commitments" | "impressions";
  readonly detail: string;
}
export interface Recap {
  readonly entityId: EntityId;
  /** Spans spent below local detail, ending at a promotion or now. */
  readonly spans: readonly { readonly from: SimulationTime; readonly to: SimulationTime; readonly tier: SimulationTier }[];
  readonly memories: readonly Memory[];
}
export interface ContinuitySnapshot {
  readonly fingerprints: readonly Fingerprint[];
}

type ContinuityWorld = Pick<WorldState, "entities" | "getTime" | "optionalModule">;
const object = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
const tier = (x: unknown): x is SimulationTier => Number.isInteger(x) && (x as number) >= SimulationTier.ACTIVE && (x as number) <= SimulationTier.GLOBAL;
const IMPRESSION_CAP = 2000;

export class ContinuitySystem {
  private fingerprints: Fingerprint[] = [];

  constructor(private readonly world: ContinuityWorld) {
    world.optionalModule("tiers")?.onTransition(changed => this.take(changed));
  }

  fingerprintsOf(entityId: EntityId): Fingerprint[] {
    return structuredClone(this.fingerprints.filter(f => f.entityId === entityId));
  }

  /** Everything recorded at a tier change that has since gone missing. Empty means continuous. */
  verify(entityId?: EntityId): Breach[] {
    const out: Breach[] = [];
    const mind = this.world.optionalModule("psychology"), social = this.world.optionalModule("social");
    const agency = this.world.optionalModule("agency"), cognition = this.world.optionalModule("cognition");
    for (const f of this.fingerprints) {
      if (entityId !== undefined && f.entityId !== entityId) continue;
      if (!this.world.entities.has(f.entityId)) continue; // Left the world; their history stays in the records.
      const breach = (what: Breach["what"], detail: string) => out.push({ entityId: f.entityId, fingerprintAt: f.at, what, detail });
      if (f.memories && mind) {
        const now = mind.memoryLedger(f.entityId);
        if (now.count < f.memories.count) breach("memories", `${f.memories.count} memories then, ${now.count} now.`);
        else if (now.byNumber(f.memories.count) !== f.memories.digest) breach("memories", "Memories formed before the change no longer match.");
      }
      if (social) {
        const now = new Set(social.network(f.entityId).map(t => t.toId));
        for (const to of f.ties) if (!now.has(to)) breach("ties", `Tie to ${to} is missing.`);
      }
      if (agency) {
        const now = new Set(agency.commitmentIds(f.entityId));
        for (const c of f.commitments) if (!now.has(c)) breach("commitments", `Commitment ${c} is missing.`);
      }
      if (f.impressions !== null && cognition) {
        const n = cognition.getMind(f.entityId)?.impressions.length ?? 0;
        if (n < f.impressions && n < IMPRESSION_CAP) breach("impressions", `${f.impressions} impressions then, ${n} now.`);
      }
    }
    return out;
  }

  /** What the person went through while at less than local detail. */
  recap(entityId: EntityId): Recap {
    const history = this.world.optionalModule("tiers")?.history(entityId) ?? [];
    const now = this.world.getTime(), spans: { from: SimulationTime; to: SimulationTime; tier: SimulationTier }[] = [];
    let open: { from: SimulationTime; tier: SimulationTier } | null = null;
    for (const t of history) {
      if (t.to > SimulationTier.LOCAL && !open) open = { from: t.at, tier: t.to };
      else if (t.to > SimulationTier.LOCAL && open) open.tier = Math.max(open.tier, t.to) as SimulationTier;
      else if (t.to <= SimulationTier.LOCAL && open) { spans.push({ from: open.from, to: t.at, tier: open.tier }); open = null; }
    }
    if (open) spans.push({ from: open.from, to: now, tier: open.tier });
    const mind = this.world.optionalModule("psychology");
    const memories = mind ? mind.recall(entityId).filter(m => spans.some(s => m.at >= s.from && m.at <= s.to)) : [];
    return { entityId, spans, memories };
  }

  /** The person's own verbatim memory of their last conversation with someone, and how long ago it was. */
  lastConversation(npcId: EntityId, withId: EntityId): { memory: Memory; ago: number } | null {
    const mind = this.world.optionalModule("psychology");
    const last = mind?.recall(npcId, { aboutId: withId }).filter(m => m.kind === "conversation").at(-1);
    return last ? { memory: last, ago: this.world.getTime() - last.at } : null;
  }

  isEmpty(): boolean {
    return !this.fingerprints.length;
  }

  exportSnapshot(): ContinuitySnapshot {
    return structuredClone({ fingerprints: this.fingerprints });
  }

  restore(s: unknown): void {
    if (!object(s) || !Array.isArray(s.fingerprints)) throw new Error("Invalid saved continuity.");
    for (const f of s.fingerprints as Fingerprint[]) {
      if (!object(f) || typeof f.entityId !== "string" || !Number.isSafeInteger(f.at) || f.at > this.world.getTime() || !tier(f.from) || !tier(f.to) ||
        (f.memories !== null && (!object(f.memories) || !Number.isSafeInteger(f.memories.count) || !Number.isSafeInteger(f.memories.digest))) ||
        !Array.isArray(f.ties) || !Array.isArray(f.commitments) || (f.impressions !== null && !Number.isSafeInteger(f.impressions)))
        throw new Error("Invalid saved fingerprint.");
    }
    this.fingerprints = structuredClone(s.fingerprints as Fingerprint[]);
  }

  private take(changed: readonly TierTransition[]): void {
    const mind = this.world.optionalModule("psychology"), social = this.world.optionalModule("social");
    const agency = this.world.optionalModule("agency"), cognition = this.world.optionalModule("cognition");
    for (const t of changed) {
      const ledger = mind?.memoryLedger(t.entityId);
      this.fingerprints.push({
        entityId: t.entityId, at: t.at, from: t.from, to: t.to,
        memories: ledger && ledger.count ? { count: ledger.count, digest: ledger.digest } : null,
        ties: social ? social.network(t.entityId).map(x => x.toId) : [],
        commitments: agency ? agency.commitmentIds(t.entityId) : [],
        impressions: cognition?.getMind(t.entityId)?.impressions.length ?? null
      });
    }
  }
}
