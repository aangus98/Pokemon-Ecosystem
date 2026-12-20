/** Phase II.9.5 — law and policy.
 *
 * Authorities act within defined powers.
 *
 * - **Charters.** An organization with a charter may make policy only of the
 *   kinds the charter lists. Its reach is its jurisdiction (II.9.1). A charter
 *   is granted by the parent government's leader, or by the organization's own
 *   leader if it has no parent. Organizations without a charter keep II.9.1's
 *   rules.
 * - **Decision-making.** A charter names how policy is made:
 *   - *executive*: an office holder with the power to set policy decides;
 *   - *vote*: a named body decides by majority of its whole membership. A
 *     proposal (adopt or repeal) is enacted when more than half vote yes and
 *     rejected when half or more vote no. Direct adoption is refused.
 * - **Annulment.** A parent government may annul a child government's policy.
 * - **Permits.** A `permit-required` policy `{ activity }` means that activity
 *   needs a permit from that government within its jurisdiction. Officials with
 *   the power to set policy grant and revoke permits. Research counts in the
 *   field (`science.sampleCensus`) need a permit where `research` is
 *   regulated.
 * - **Commerce and competition**, applied by the other modules:
 *   - `export-ban` `{ good }`: merchants may not carry the good out of a
 *     market in the jurisdiction (II.9.3);
 *   - `price-cap` `{ good, max }`: the price may not rise above the cap.
 *     Shortages then go unrelieved by price, and the record says so;
 *   - `max-market-share` `{ share }`: no holder may start a farm that would
 *     give it more than that share of a good's capacity in a market (II.9.4).
 * - **Standing orders.** An authority can decide in advance how it will
 *   respond. When a trigger holds in a market inside its jurisdiction, the
 *   daily round enacts the policy and records the reading that caused it. A
 *   trigger is a price at or above a multiple of normal, or stock below a
 *   number of days' demand. The policy is repealed once its minimum term has
 *   passed and the trigger no longer holds. Its kind must be within the charter.
 * - **Record.** Every decision, vote, permit, annulment and standing-order
 *   action is logged with its authority. */

import { TIME } from "../engine/clock.js";
import type { JsonValue } from "../engine/events.js";
import type { EntityId, LocationId, SimulationTime } from "../engine/types.js";
import type { WorldState } from "../saves/worldstate.js";

const TICK = "governance.day";
export interface Charter { readonly orgId: string; readonly competences: readonly string[]; readonly decision: "executive" | "vote"; readonly body: readonly EntityId[]; readonly grantedBy: EntityId; readonly at: SimulationTime }
export type ProposalAction = { readonly type: "adopt"; readonly policy: { readonly id: string; readonly title: string; readonly kind: string; readonly value: JsonValue } } | { readonly type: "repeal"; readonly policyId: string };
export interface Proposal {
  readonly id: string; readonly orgId: string; readonly by: EntityId; readonly action: ProposalAction; readonly reason: string;
  readonly votes: Readonly<Record<string, boolean>>; readonly status: "open" | "enacted" | "rejected"; readonly decidedAt: SimulationTime | null;
}
export interface Permit { readonly id: string; readonly orgId: string; readonly holder: string; readonly activity: string; readonly placeId: LocationId | null; readonly from: SimulationTime; readonly until: SimulationTime; readonly revoked: boolean }
export type Trigger = { readonly kind: "price-above"; readonly marketId: string; readonly good: string; readonly ratio: number } | { readonly kind: "stock-below"; readonly marketId: string; readonly good: string; readonly days: number };
export interface StandingOrder {
  readonly id: string; readonly orgId: string; readonly trigger: Trigger; readonly policy: { readonly title: string; readonly kind: string; readonly value: JsonValue };
  readonly minDays: number; readonly activePolicyId: string | null; readonly since: SimulationTime | null; readonly firings: number;
  /** When the authority last reviewed the order; reviews follow its region's institutions cadence (II.9.6). */
  readonly reviewedAt?: SimulationTime;
}
export interface LogEntry { readonly at: SimulationTime; readonly orgId: string; readonly event: string; readonly authority: string }
export interface GovernanceSnapshot { readonly charters: Charter[]; readonly proposals: Proposal[]; readonly permits: Permit[]; readonly orders: StandingOrder[]; readonly log: LogEntry[] }

type GovernanceWorld = Pick<WorldState, "entities" | "events" | "getTime" | "getCurrentDate" | "optionalModule" | "organizations">;
const slug = (v: unknown): v is string => typeof v === "string" && /^[a-z][a-z0-9-]{1,63}$/.test(v);

export class GovernanceSystem {
  private charters = new Map<string, Charter>();
  private proposals: Proposal[] = [];
  private permits: Permit[] = [];
  private orders = new Map<string, StandingOrder>();
  private log: LogEntry[] = [];

  constructor(private readonly world: GovernanceWorld) {
    world.events.registerHandler(TICK, { routine: true, execute: (_e, report) => report(this.day()) });
  }

  // ---------------------------------------------------------------- charters
  grantCharter(orgId: string, o: { competences: readonly string[]; decision: "executive" | "vote"; body?: readonly EntityId[] }, by: EntityId): Charter {
    const org = this.org(orgId);
    const grantor = org.parentId ? this.org(org.parentId) : org;
    if (this.world.organizations.leader(grantor.id).personId !== by) throw new Error(`Only the leader of ${grantor.name} can grant ${org.name} a charter.`);
    if (!o.competences.length || o.competences.some(c => !slug(c))) throw new Error("A charter lists the kinds of policy it allows.");
    if (o.decision === "vote" && (o.body ?? []).length < 3) throw new Error("A voting body needs at least three members.");
    for (const m of o.body ?? []) if (!this.world.entities.get(m)) throw new Error("Unknown body member.");
    const c: Charter = { orgId, competences: [...new Set(o.competences)].sort(), decision: o.decision, body: o.decision === "vote" ? [...new Set(o.body!)] : [], grantedBy: by, at: this.world.getTime() };
    this.charters.set(orgId, c);
    this.note(orgId, `Charter granted: ${c.competences.join(", ")}; decisions by ${c.decision}.`, `${grantor.name}`);
    return structuredClone(c);
  }
  charter(orgId: string): Charter | undefined { const c = this.charters.get(orgId); return c && structuredClone(c); }

  /** Called by organizations before a direct policy change. */
  directChangeBlocked(orgId: string, kind: string | null): string | null {
    const c = this.charters.get(orgId);
    if (!c) return null;
    const name = this.org(orgId).name;
    if (kind !== null && !c.competences.includes(kind)) return `${name} has no power over ${kind}.`;
    if (c.decision === "vote") return `${name} decides policy by vote: propose it.`;
    return null;
  }

  // ------------------------------------------------------------------ votes
  propose(o: { orgId: string; by: EntityId; action: ProposalAction; reason: string }): Proposal {
    const c = this.charters.get(o.orgId);
    if (!c || c.decision !== "vote") throw new Error("That organization does not decide by vote.");
    if (!c.body.includes(o.by)) throw new Error("Only a member of the body can propose.");
    if (o.action.type === "adopt" && !c.competences.includes(o.action.policy.kind)) throw new Error(`${this.org(o.orgId).name} has no power over ${o.action.policy.kind}.`);
    if (!o.reason.trim()) throw new Error("A proposal needs a reason.");
    const p: Proposal = { id: `proposal-${String(this.proposals.length + 1).padStart(4, "0")}`, orgId: o.orgId, by: o.by, action: structuredClone(o.action), reason: o.reason, votes: { [o.by]: true }, status: "open", decidedAt: null };
    this.proposals.push(p);
    return this.settle(p.id);
  }

  vote(proposalId: string, personId: EntityId, yes: boolean): Proposal {
    const p = this.proposal(proposalId), c = this.charters.get(p.orgId)!;
    if (p.status !== "open") throw new Error("The vote is over.");
    if (!c.body.includes(personId)) throw new Error("Only a member of the body votes.");
    if (personId in p.votes) throw new Error("Already voted.");
    this.proposals = this.proposals.map(x => x.id === proposalId ? { ...x, votes: { ...x.votes, [personId]: yes } } : x);
    return this.settle(proposalId);
  }

  /** A parent government annuls a child government's policy. */
  annul(childOrgId: string, policyId: string, by: EntityId, reason: string): void {
    const child = this.org(childOrgId);
    if (!child.parentId) throw new Error("Only a policy of a subordinate government can be annulled.");
    const parent = this.org(child.parentId);
    if (!this.world.organizations.powersOf(parent.id, by).includes("set-policy")) throw new Error(`${this.name(by)} cannot act for ${parent.name}.`);
    if (!reason.trim()) throw new Error("An annulment needs a reason.");
    this.world.organizations.repealPolicy(childOrgId, policyId, by, `annulled by ${parent.name}`);
    this.note(childOrgId, `Policy ${policyId} annulled: ${reason}`, parent.name);
  }

  // ---------------------------------------------------------------- permits
  grantPermit(o: { orgId: string; holder: string; activity: string; placeId?: LocationId; days: number }, by: EntityId): Permit {
    const org = this.org(o.orgId);
    if (!this.world.organizations.powersOf(org.id, by).includes("set-policy")) throw new Error(`${this.name(by)} cannot issue permits for ${org.name}.`);
    if (!slug(o.activity) || !Number.isSafeInteger(o.days) || o.days < 1) throw new Error("A permit needs an activity and a term in days.");
    if (o.placeId && !this.world.organizations.governmentsOver(o.placeId).some(g => g.id === org.id)) throw new Error(`That place is outside ${org.name}'s jurisdiction.`);
    const now = this.world.getTime();
    const p: Permit = { id: `permit-${String(this.permits.length + 1).padStart(4, "0")}`, orgId: org.id, holder: o.holder, activity: o.activity, placeId: o.placeId ?? null, from: now, until: now + o.days * TIME.DAY, revoked: false };
    this.permits.push(p);
    this.note(org.id, `Permit ${p.id} for ${o.activity} granted to ${this.holderName(o.holder)}.`, this.name(by));
    return { ...p };
  }
  revokePermit(permitId: string, by: EntityId, reason: string): Permit {
    const p = this.permits.find(x => x.id === permitId);
    if (!p) throw new Error("Unknown permit.");
    if (!this.world.organizations.powersOf(p.orgId, by).includes("set-policy")) throw new Error(`${this.name(by)} cannot revoke it.`);
    this.permits = this.permits.map(x => x.id === permitId ? { ...x, revoked: true } : x);
    this.note(p.orgId, `Permit ${p.id} revoked: ${reason}`, this.name(by));
    return { ...p, revoked: true };
  }

  /** Why this holder may not do this activity at this place, or null. */
  requiresPermit(holder: string, activity: string, placeId: LocationId): string | null {
    const now = this.world.getTime();
    for (const rule of this.world.organizations.policiesAt(placeId).filter(p => p.kind === "permit-required" && (p.value as { activity?: string }).activity === activity)) {
      const ok = this.permits.some(x => x.orgId === rule.organizationId && x.holder === holder && x.activity === activity && !x.revoked && x.from <= now && now < x.until &&
        (!x.placeId || this.ancestry(placeId).includes(x.placeId)));
      if (!ok) return `${this.org(rule.organizationId).name} requires a permit for ${activity} here.`;
    }
    return null;
  }

  // ---------------------------------------------------------- standing orders
  standingOrder(o: { id: string; orgId: string; trigger: Trigger; policy: { title: string; kind: string; value: JsonValue }; minDays: number }, by: EntityId): StandingOrder {
    if (!slug(o.id) || this.orders.has(o.id)) throw new Error("A standing order needs a new lowercase ID.");
    const org = this.org(o.orgId), c = this.charters.get(o.orgId);
    if (c?.decision === "vote") throw new Error(`${org.name} decides by vote; a standing order would bypass its body.`);
    if (!this.world.organizations.powersOf(org.id, by).includes("set-policy")) throw new Error(`${this.name(by)} cannot set policy for ${org.name}.`);
    if (c && !c.competences.includes(o.policy.kind)) throw new Error(`${org.name} has no power over ${o.policy.kind}.`);
    const markets = this.markets(), market = markets.market(o.trigger.marketId);
    if (!this.world.organizations.governmentsOver(market.placeId).some(g => g.id === org.id)) throw new Error(`${market.name} is outside ${org.name}'s jurisdiction.`);
    if (!Number.isSafeInteger(o.minDays) || o.minDays < 1) throw new Error("A standing order runs for at least a day.");
    const s: StandingOrder = { ...structuredClone(o), activePolicyId: null, since: null, firings: 0 };
    this.orders.set(s.id, s);
    this.note(org.id, `Standing order ${s.id}: if ${this.describe(o.trigger)}, then "${o.policy.title}".`, this.name(by));
    this.schedule();
    return structuredClone(s);
  }
  order(id: string): StandingOrder | undefined { const s = this.orders.get(id); return s && structuredClone(s); }

  // ------------------------------------------------------------------- reads
  getProposal(id: string): Proposal | undefined { return structuredClone(this.proposals.find(p => p.id === id)); }
  permitsOf(holder: string): Permit[] { return structuredClone(this.permits.filter(p => p.holder === holder)); }
  record(orgId?: string): LogEntry[] { return structuredClone(this.log.filter(l => !orgId || l.orgId === orgId)); }

  isEmpty(): boolean { return !this.charters.size && !this.proposals.length && !this.permits.length && !this.orders.size; }
  exportSnapshot(): GovernanceSnapshot {
    return structuredClone({ charters: [...this.charters.values()], proposals: this.proposals, permits: this.permits, orders: [...this.orders.values()], log: this.log });
  }
  restore(snapshot: unknown): void {
    const s = snapshot as GovernanceSnapshot;
    if (!s || !Array.isArray(s.charters) || !Array.isArray(s.proposals) || !Array.isArray(s.permits) || !Array.isArray(s.orders) || !Array.isArray(s.log)) throw new Error("Invalid governance snapshot.");
    const c = structuredClone(s);
    this.charters = new Map(c.charters.map(x => [x.orgId, x])); this.proposals = c.proposals; this.permits = c.permits;
    this.orders = new Map(c.orders.map(x => [x.id, x])); this.log = c.log;
  }

  // ---------------------------------------------------------------- the daily round
  private day(): JsonValue {
    const now = this.world.getTime();
    let enacted = 0, lifted = 0;
    for (const s of [...this.orders.values()].sort((a, b) => a.id.localeCompare(b.id))) {
      const org = this.world.organizations.get(s.orgId);
      if (!org || org.status !== "active") continue;
      const every = this.world.optionalModule("regions")?.cadence("institutions", org.jurisdictionId ?? org.seatId) ?? 1;
      if (s.reviewedAt !== undefined && now - s.reviewedAt < every * TIME.DAY) continue;
      this.orders.set(s.id, { ...s, reviewedAt: now });
      this.markets().sync([s.trigger.marketId]);
      const reading = this.reading(s.trigger), holds = reading.holds;
      if (holds && !s.activePolicyId) {
        const policyId = `${s.id}-${s.firings + 1}`;
        this.world.organizations.adoptPolicy(s.orgId, { id: policyId, title: s.policy.title, kind: s.policy.kind, value: s.policy.value }, null, `standing order ${s.id}`);
        this.orders.set(s.id, { ...s, activePolicyId: policyId, since: now, firings: s.firings + 1, reviewedAt: now });
        this.note(s.orgId, `Standing order ${s.id} enacted "${s.policy.title}": ${reading.text}.`, `standing order ${s.id}`);
        enacted++;
      } else if (!holds && s.activePolicyId && now - s.since! >= s.minDays * TIME.DAY) {
        this.world.organizations.repealPolicy(s.orgId, s.activePolicyId, null, `standing order ${s.id}`);
        this.orders.set(s.id, { ...s, activePolicyId: null, since: null, reviewedAt: now });
        this.note(s.orgId, `Standing order ${s.id} lifted "${s.policy.title}": ${reading.text}.`, `standing order ${s.id}`);
        lifted++;
      }
    }
    return { enacted, lifted };
  }

  // ---------------------------------------------------------------- internals
  private settle(proposalId: string): Proposal {
    const p = this.proposal(proposalId), c = this.charters.get(p.orgId)!, yes = Object.values(p.votes).filter(Boolean).length, no = Object.values(p.votes).length - yes;
    let status: Proposal["status"] = "open";
    if (yes * 2 > c.body.length) {
      status = "enacted";
      const authority = `vote on ${p.id} (${yes} for, ${no} against)`;
      if (p.action.type === "adopt") this.world.organizations.adoptPolicy(p.orgId, p.action.policy, null, authority);
      else this.world.organizations.repealPolicy(p.orgId, p.action.policyId, null, authority);
      this.note(p.orgId, `${p.action.type === "adopt" ? `Adopted "${p.action.policy.title}"` : `Repealed ${p.action.policyId}`} by ${authority}.`, authority);
    } else if (no * 2 >= c.body.length) {
      status = "rejected";
      this.note(p.orgId, `Proposal ${p.id} rejected (${yes} for, ${no} against).`, "vote");
    }
    if (status !== "open") this.proposals = this.proposals.map(x => x.id === proposalId ? { ...x, status, decidedAt: this.world.getTime() } : x);
    return structuredClone(this.proposal(proposalId));
  }
  private reading(t: Trigger): { holds: boolean; text: string } {
    const m = this.markets(), good = m.goods().find(g => g.id === t.good)!, market = m.market(t.marketId), price = m.price(t.marketId, t.good);
    if (t.kind === "price-above") {
      const ratio = price / good.basePrice;
      return { holds: ratio >= t.ratio, text: `${good.name} at ${market.name} costs ${price} (${Math.round(ratio * 100) / 100}× normal)` };
    }
    const rec = m.explain(t.marketId, t.good), stock = m.stockOf(t.marketId, t.good), days = rec && rec.demand > 0 ? stock / rec.demand : Infinity;
    return { holds: days < t.days, text: `${good.name} at ${market.name}: ${Math.floor(stock)} in stock, ${Number.isFinite(days) ? Math.round(days * 10) / 10 : "∞"} days of demand` };
  }
  private describe(t: Trigger): string {
    return t.kind === "price-above" ? `${t.good} at ${t.marketId} reaches ${t.ratio}× normal` : `${t.good} stock at ${t.marketId} falls below ${t.days} days of demand`;
  }
  private note(orgId: string, event: string, authority: string): void { this.log.push({ at: this.world.getTime(), orgId, event, authority }); }
  private ancestry(placeId: LocationId): LocationId[] {
    const out: LocationId[] = [];
    for (let id: LocationId | null | undefined = placeId; id && !out.includes(id); id = this.world.entities.get(id)?.locationId) out.push(id);
    return out;
  }
  private org(id: string) { const o = this.world.organizations.get(id); if (!o) throw new Error("Unknown organization."); return o; }
  private proposal(id: string): Proposal { const p = this.proposals.find(x => x.id === id); if (!p) throw new Error("Unknown proposal."); return p; }
  private markets() { const m = this.world.optionalModule("markets"); if (!m) throw new Error("Standing orders on markets need the markets module."); return m; }
  private name(id: EntityId): string { return this.world.entities.get(id)?.name ?? id; }
  private holderName(h: string): string { return h.startsWith("person:") ? this.name(h.slice(7)) : this.world.organizations.get(h.slice(13))?.name ?? h; }
  private schedule(): void {
    if (this.world.events.getPending().some(x => x.type === TICK)) return;
    const d = this.world.getCurrentDate(), into = d.getUTCHours() * TIME.HOUR + d.getUTCMinutes() * TIME.MINUTE + d.getUTCSeconds();
    this.world.events.schedule({ type: TICK, kind: "recurring", dueAt: this.world.getTime() + TIME.DAY - into, repeatEvery: TIME.DAY, entityIds: [] });
  }
}
