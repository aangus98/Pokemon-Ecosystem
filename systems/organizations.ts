/** Phase II.9.1 — organizations: governments, universities, companies and others.
 *
 * Organizations act as permanent entities. Each one is a world entity (an
 * institution, or a business for companies) that outlives the people in it.
 *
 * - **Kinds.** government, university, company, research-station, guild and
 *   charity. Each sits at a place.
 * - **Jurisdictions.** A government governs a place and everything nested in
 *   it. A government may sit under a parent government, and then its territory
 *   must lie inside the parent's. `governmentsOver(place)` lists every
 *   government whose jurisdiction covers a place, innermost first.
 * - **Leadership.** Offices carry powers: `appoint`, `hire`, `spend`,
 *   `set-policy` and `set-goals`. The leader's office holds all of them. A
 *   succession order names the offices that step up. When a leader dies or is no
 *   longer active, the daily round fills the post from that order, and the
 *   organization carries on.
 * - **Staff** are hired and released by those with the power, with a role and
 *   a weekly wage. Wages are paid weekly from the treasury, and are owed as
 *   arrears when the treasury cannot pay.
 * - **Policies** are adopted and repealed by those with the power. A
 *   government's policies apply throughout its jurisdiction, and
 *   `policiesAt(place)` collects them from every level. Other organizations'
 *   policies govern only themselves.
 * - **Goals** have a measure (treasury, staff, or a reported figure), a target
 *   and a deadline. The daily round marks each goal met or missed.
 * - **Accounts.** Each organization has a treasury with a ledger. Money comes
 *   in from people's wallets, goes out to them, or moves between organizations.
 *   Every movement is an entry, so the balance always equals the sum of the
 *   ledger (`reconcile`).
 * - **History.** Every decision and change is recorded with who made it. */

import { TIME } from "../engine/clock.js";
import type { JsonValue } from "../engine/events.js";
import { EntityStatus, EntityType } from "../engine/types.js";
import type { EntityId, LocationId, SimulationTime } from "../engine/types.js";
import type { WorldState } from "../saves/worldstate.js";

const TICK = "organizations.day";
const CARRIED = "carried-forward";
export const ORGANIZATION_KINDS = ["government", "university", "company", "research-station", "guild", "charity"] as const;
export const POWERS = ["appoint", "hire", "spend", "set-policy", "set-goals"] as const;
export type OrganizationKind = typeof ORGANIZATION_KINDS[number];
export type Power = typeof POWERS[number];

export interface Office { readonly title: string; readonly powers: readonly Power[]; readonly holderId: EntityId | null; readonly since: SimulationTime | null; readonly acting: boolean }
export interface StaffMember { readonly personId: EntityId; readonly role: string; readonly wagePerWeek: number; readonly since: SimulationTime; readonly paidThrough: SimulationTime; readonly arrears: number }
export interface Policy { readonly id: string; readonly title: string; readonly kind: string; readonly value: JsonValue; readonly adoptedAt: SimulationTime; readonly adoptedBy: EntityId | null; readonly repealedAt: SimulationTime | null }
export interface Goal {
  readonly id: string; readonly description: string; readonly measure: "treasury" | "staff" | "reported"; readonly target: number;
  readonly deadline: SimulationTime; readonly reported: number; readonly status: "open" | "met" | "missed"; readonly settledAt: SimulationTime | null;
}
export interface LedgerEntry { readonly id: string; readonly at: SimulationTime; readonly amount: number; readonly counterparty: string; readonly memo: string; readonly by: EntityId | null }
export interface HistoryEntry { readonly at: SimulationTime; readonly by: EntityId | null; readonly event: string }
export interface Organization {
  readonly id: string; readonly name: string; readonly kind: OrganizationKind; readonly entityId: EntityId; readonly seatId: LocationId;
  readonly jurisdictionId: LocationId | null; readonly parentId: string | null; readonly foundedAt: SimulationTime;
  readonly status: "active" | "dissolved"; readonly leaderTitle: string; readonly offices: readonly Office[]; readonly succession: readonly string[];
  readonly staff: readonly StaffMember[]; readonly policies: readonly Policy[]; readonly goals: readonly Goal[];
  readonly treasury: number; readonly ledger: readonly LedgerEntry[]; readonly history: readonly HistoryEntry[];
}
export interface OrganizationsSnapshot { readonly organizations: Organization[]; readonly counter: number }

type OrganizationsWorld = Pick<WorldState, "entities" | "events" | "getTime" | "getCurrentDate" | "optionalModule">;

const slug = (v: unknown): v is string => typeof v === "string" && /^[a-z][a-z0-9-]{1,63}$/.test(v);
const text = (v: unknown): v is string => typeof v === "string" && !!v.trim() && v.length <= 120;
const amount = (v: number) => Number.isSafeInteger(v) && v > 0;

export class OrganizationsSystem {
  private orgs = new Map<string, Organization>();
  private counter = 0;

  constructor(private readonly world: OrganizationsWorld) {
    world.events.registerHandler(TICK, { routine: true, execute: (_e, report) => report(this.day()) });
  }

  found(o: {
    id: string; name: string; kind: OrganizationKind; seatId: LocationId; leaderId: EntityId; leaderTitle?: string;
    jurisdictionId?: LocationId; parentId?: string; offices?: readonly { title: string; powers: readonly Power[] }[]; succession?: readonly string[];
  }): Organization {
    if (!slug(o.id) || this.orgs.has(o.id)) throw new Error("An organization needs a new lowercase ID.");
    if (!text(o.name) || !ORGANIZATION_KINDS.includes(o.kind)) throw new Error("An organization needs a name and a known kind.");
    if (!this.isPlace(o.seatId)) throw new Error("The seat must be a place.");
    this.activeHuman(o.leaderId);
    if (o.kind === "government") {
      if (!o.jurisdictionId || !this.isPlace(o.jurisdictionId)) throw new Error("A government needs a jurisdiction: a place.");
      if (!this.within(o.seatId, o.jurisdictionId)) throw new Error("A government sits within its own jurisdiction.");
    } else if (o.jurisdictionId) throw new Error("Only a government has a jurisdiction.");
    if (o.parentId !== undefined) {
      const parent = this.org(o.parentId);
      if (o.kind === "government" && (parent.kind !== "government" || !this.within(o.jurisdictionId!, parent.jurisdictionId!)))
        throw new Error("A government's territory must lie inside its parent government's.");
    }
    const leaderTitle = o.leaderTitle ?? "Leader", now = this.world.getTime();
    const extra = (o.offices ?? []).map(x => {
      if (!text(x.title) || x.title === leaderTitle || x.powers.some(p => !POWERS.includes(p))) throw new Error("Each office needs a distinct title and known powers.");
      return { title: x.title, powers: [...x.powers], holderId: null, since: null, acting: false };
    });
    const offices: Office[] = [{ title: leaderTitle, powers: [...POWERS], holderId: o.leaderId, since: now, acting: false }, ...extra];
    if (new Set(offices.map(x => x.title)).size !== offices.length) throw new Error("Office titles must be distinct.");
    for (const t of o.succession ?? []) if (!extra.some(x => x.title === t)) throw new Error(`Unknown office in the succession: ${t}.`);
    const entity = this.world.entities.create({ name: o.name, type: o.kind === "company" ? EntityType.BUSINESS : EntityType.INSTITUTION, currentTime: now, locationId: o.seatId });
    const org: Organization = {
      id: o.id, name: o.name, kind: o.kind, entityId: entity.id, seatId: o.seatId, jurisdictionId: o.jurisdictionId ?? null, parentId: o.parentId ?? null,
      foundedAt: now, status: "active", leaderTitle, offices, succession: [...(o.succession ?? [])], staff: [], policies: [], goals: [],
      treasury: 0, ledger: [], history: [{ at: now, by: o.leaderId, event: `Founded, with ${this.name(o.leaderId)} as ${leaderTitle}.` }]
    };
    this.orgs.set(o.id, org);
    this.schedule();
    return structuredClone(org);
  }

  // -------------------------------------------------------------- leadership
  appoint(orgId: string, title: string, personId: EntityId, by: EntityId): Organization {
    const org = this.active(orgId);
    this.require(org, by, "appoint");
    this.activeHuman(personId);
    const office = org.offices.find(x => x.title === title);
    if (!office) throw new Error("No such office.");
    if (title === org.leaderTitle && !this.holds(org, by, org.leaderTitle) && !this.parentAppoints(org, by)) throw new Error("Only the leader, or the parent government, can fill the leader's office.");
    const now = this.world.getTime();
    return this.set(orgId, {
      offices: org.offices.map(x => x.title === title ? { ...x, holderId: personId, since: now, acting: false } : x),
      history: [...org.history, { at: now, by, event: `${this.name(personId)} appointed ${title}.` }]
    });
  }

  vacate(orgId: string, title: string, by: EntityId): Organization {
    const org = this.active(orgId), office = org.offices.find(x => x.title === title);
    if (!office?.holderId) throw new Error("That office is not held.");
    if (office.holderId !== by) this.require(org, by, "appoint");
    const now = this.world.getTime();
    return this.set(orgId, {
      offices: org.offices.map(x => x.title === title ? { ...x, holderId: null, since: null, acting: false } : x),
      history: [...org.history, { at: now, by, event: `${this.name(office.holderId)} left the office of ${title}.` }]
    });
  }

  leader(orgId: string): { personId: EntityId | null; acting: boolean } {
    const org = this.org(orgId), l = org.offices.find(x => x.title === org.leaderTitle)!;
    return { personId: l.holderId, acting: l.acting };
  }

  powersOf(orgId: string, personId: EntityId): Power[] {
    const org = this.org(orgId);
    return [...new Set(org.offices.filter(x => x.holderId === personId).flatMap(x => x.powers))].sort();
  }

  // ------------------------------------------------------------------- staff
  hire(orgId: string, personId: EntityId, o: { role: string; wagePerWeek?: number }, by: EntityId): Organization {
    const org = this.active(orgId);
    this.require(org, by, "hire");
    this.activeHuman(personId);
    if (!text(o.role)) throw new Error("A role is needed.");
    const wage = o.wagePerWeek ?? 0;
    if (!Number.isSafeInteger(wage) || wage < 0) throw new Error("A wage is a whole, non-negative amount.");
    if (org.staff.some(s => s.personId === personId)) throw new Error("Already on the staff.");
    const now = this.world.getTime();
    return this.set(orgId, {
      staff: [...org.staff, { personId, role: o.role, wagePerWeek: wage, since: now, paidThrough: now, arrears: 0 }],
      history: [...org.history, { at: now, by, event: `${this.name(personId)} hired as ${o.role}.` }]
    });
  }

  release(orgId: string, personId: EntityId, by: EntityId, reason: string): Organization {
    const org = this.active(orgId), s = org.staff.find(x => x.personId === personId);
    if (!s) throw new Error("Not on the staff.");
    if (by !== personId) this.require(org, by, "hire");
    if (!text(reason)) throw new Error("Give a reason.");
    const due = this.owed(s, true);
    if (due > org.treasury) throw new Error(`Settle the ${due} owed in wages first.`);
    this.payWages(orgId, personId, true);
    const after = this.org(orgId), now = this.world.getTime();
    return this.set(orgId, {
      staff: after.staff.filter(x => x.personId !== personId),
      history: [...after.history, { at: now, by, event: `${this.name(personId)} left the staff: ${reason}` }]
    });
  }

  // ---------------------------------------------------------------- policies
  /** `authority` is for decisions made under II.9.5 governance (a vote, a standing order, an annulment), which check their own powers. */
  adoptPolicy(orgId: string, p: { id: string; title: string; kind: string; value: JsonValue }, by: EntityId | null, authority?: string): Policy {
    const org = this.active(orgId);
    if (!authority) {
      this.require(org, by!, "set-policy");
      const blocked = this.world.optionalModule("governance")?.directChangeBlocked(orgId, p.kind);
      if (blocked) throw new Error(blocked);
    }
    if (!slug(p.id) || org.policies.some(x => x.id === p.id && x.repealedAt === null)) throw new Error("A policy needs a new lowercase ID.");
    if (!text(p.title) || !slug(p.kind)) throw new Error("A policy needs a title and a kind.");
    const now = this.world.getTime(), policy: Policy = { ...structuredClone(p), adoptedAt: now, adoptedBy: by, repealedAt: null };
    this.set(orgId, { policies: [...org.policies, policy], history: [...org.history, { at: now, by, event: `Adopted policy "${p.title}"${authority ? ` by ${authority}` : ""}.` }] });
    return structuredClone(policy);
  }

  repealPolicy(orgId: string, policyId: string, by: EntityId | null, authority?: string): Organization {
    const org = this.active(orgId);
    if (!authority) {
      this.require(org, by!, "set-policy");
      const blocked = this.world.optionalModule("governance")?.directChangeBlocked(orgId, null);
      if (blocked) throw new Error(blocked);
    }
    const p = org.policies.find(x => x.id === policyId && x.repealedAt === null);
    if (!p) throw new Error("No such policy in force.");
    const now = this.world.getTime();
    return this.set(orgId, {
      policies: org.policies.map(x => x === p ? { ...x, repealedAt: now } : x),
      history: [...org.history, { at: now, by, event: `Repealed policy "${p.title}"${authority ? ` by ${authority}` : ""}.` }]
    });
  }

  /** Governments whose jurisdiction covers the place, innermost first. */
  governmentsOver(placeId: LocationId): Organization[] { return structuredClone(this.governments(placeId)); }

  /** Policies in force at a place, from every government over it, innermost first. Copies only
   * the policies, not the governments' growing histories: markets ask this every day (II.10.5). */
  policiesAt(placeId: LocationId): (Policy & { organizationId: string })[] {
    return structuredClone(this.governments(placeId).flatMap(g => g.policies.filter(p => p.repealedAt === null).map(p => ({ ...p, organizationId: g.id }))));
  }

  private governments(placeId: LocationId): Organization[] {
    const chain = this.ancestry(placeId);
    return [...this.orgs.values()].filter(o => o.kind === "government" && o.status === "active" && chain.includes(o.jurisdictionId!))
      .sort((a, b) => chain.indexOf(a.jurisdictionId!) - chain.indexOf(b.jurisdictionId!));
  }

  // ------------------------------------------------------------------- goals
  setGoal(orgId: string, g: { id: string; description: string; measure: Goal["measure"]; target: number; deadline: SimulationTime }, by: EntityId): Goal {
    const org = this.active(orgId);
    this.require(org, by, "set-goals");
    if (!slug(g.id) || org.goals.some(x => x.id === g.id)) throw new Error("A goal needs a new lowercase ID.");
    if (!text(g.description) || !["treasury", "staff", "reported"].includes(g.measure) || !Number.isFinite(g.target) || g.deadline <= this.world.getTime())
      throw new Error("A goal needs a description, a measure, a target and a future deadline.");
    const now = this.world.getTime(), goal: Goal = { ...g, reported: 0, status: "open", settledAt: null };
    this.set(orgId, { goals: [...org.goals, goal], history: [...org.history, { at: now, by, event: `Set goal: ${g.description}` }] });
    return { ...goal };
  }

  report(orgId: string, goalId: string, value: number, by: EntityId): Goal {
    const org = this.active(orgId);
    this.require(org, by, "set-goals");
    const g = org.goals.find(x => x.id === goalId);
    if (!g || g.measure !== "reported" || g.status !== "open") throw new Error("No open goal measured by report.");
    if (!Number.isFinite(value)) throw new Error("A figure is a number.");
    const next = { ...g, reported: value };
    this.set(orgId, { goals: org.goals.map(x => x.id === goalId ? next : x) });
    return { ...next };
  }

  progress(orgId: string, goalId: string): { value: number; target: number; status: Goal["status"] } {
    const org = this.org(orgId), g = org.goals.find(x => x.id === goalId);
    if (!g) throw new Error("No such goal.");
    return { value: this.measure(org, g), target: g.target, status: g.status };
  }

  // ---------------------------------------------------------------- accounts
  /** Money from a person's wallet into the treasury. */
  deposit(orgId: string, fromId: EntityId, value: number, memo: string): LedgerEntry {
    const org = this.active(orgId), economy = this.economy();
    if (!amount(value) || !text(memo)) throw new Error("A deposit needs a positive whole amount and a memo.");
    economy.debit(fromId, value, { counterparty: `organization:${org.id}`, memo, cause: "organizations" });
    return this.entry(org.id, value, `person:${fromId}`, memo, fromId);
  }

  /** Money from the treasury to a person's wallet. */
  pay(orgId: string, toId: EntityId, value: number, memo: string, by: EntityId): LedgerEntry {
    const org = this.active(orgId);
    this.require(org, by, "spend");
    if (!amount(value) || !text(memo)) throw new Error("A payment needs a positive whole amount and a memo.");
    if (org.treasury < value) throw new Error("The treasury cannot cover it.");
    this.economy().credit(toId, value, { counterparty: `organization:${org.id}`, memo, cause: "organizations" });
    return this.entry(org.id, -value, `person:${toId}`, memo, by);
  }

  transfer(fromOrgId: string, toOrgId: string, value: number, memo: string, by: EntityId): LedgerEntry {
    const from = this.active(fromOrgId), to = this.active(toOrgId);
    this.require(from, by, "spend");
    if (fromOrgId === toOrgId || !amount(value) || !text(memo)) throw new Error("A transfer needs another organization, a positive whole amount and a memo.");
    if (from.treasury < value) throw new Error("The treasury cannot cover it.");
    this.world.optionalModule("accounting")?.record({ memo, cause: "organizations", postings: [{ account: `organization:${fromOrgId}`, amount: -value }, { account: `organization:${toOrgId}`, amount: value }] });
    this.entry(to.id, value, `organization:${fromOrgId}`, memo, by);
    return this.entry(from.id, -value, `organization:${toOrgId}`, memo, by);
  }

  /** The balance always equals the sum of the ledger. */
  reconcile(orgId: string): { treasury: number; ledgerTotal: number; balanced: boolean } {
    const org = this.org(orgId), ledgerTotal = org.ledger.reduce((s, e) => s + e.amount, 0);
    return { treasury: org.treasury, ledgerTotal, balanced: ledgerTotal === org.treasury };
  }

  dissolve(orgId: string, by: EntityId, reason: string): Organization {
    const org = this.active(orgId);
    if (!this.holds(org, by, org.leaderTitle) && !this.parentAppoints(org, by)) throw new Error("Only the leader or the parent government can dissolve it.");
    if (!text(reason)) throw new Error("Give a reason.");
    if (org.treasury !== 0) throw new Error("Pay out or transfer the treasury first.");
    if (org.staff.some(s => s.arrears > 0)) throw new Error("Settle wages owed first.");
    if ([...this.orgs.values()].some(o => o.parentId === orgId && o.status === "active")) throw new Error("It still has active member organizations.");
    const now = this.world.getTime();
    this.world.entities.setStatus(org.entityId, EntityStatus.INACTIVE, now);
    return this.set(orgId, { status: "dissolved", history: [...org.history, { at: now, by, event: `Dissolved: ${reason}` }] });
  }

  /** An organization that has failed is wound up (II.10.3): no leader, no money, no members left to act for it. */
  collapse(orgId: string, reason: string): Organization {
    const org = this.active(orgId);
    if (org.treasury !== 0 || this.leader(orgId).personId) throw new Error("Only a leaderless organization with an empty treasury collapses.");
    if ([...this.orgs.values()].some(o => o.parentId === orgId && o.status === "active")) throw new Error("It still has active member organizations.");
    const now = this.world.getTime();
    this.world.entities.setStatus(org.entityId, EntityStatus.INACTIVE, now);
    return this.set(orgId, { status: "dissolved", staff: [], history: [...org.history, { at: now, by: null, event: `Collapsed: ${reason}` }] });
  }

  /** Used only by accounting when a transaction is reversed. */
  adjustForReversal(orgId: string, delta: number, memo: string): void { this.adjustTreasury(orgId, delta, "reversal", memo); }

  /** Low level, for systems that post their own balanced entry (II.9.4 finance): move the treasury, with a ledger line. */
  adjustTreasury(orgId: string, delta: number, counterparty: string, memo: string): void {
    const org = this.active(orgId);
    if (!Number.isSafeInteger(delta) || org.treasury + delta < 0) throw new Error(`${org.name}'s treasury cannot cover it.`);
    this.entry(orgId, delta, counterparty, memo, null);
  }

  // ------------------------------------------------------------------- reads
  get(orgId: string): Organization | undefined { const o = this.orgs.get(orgId); return o && structuredClone(o); }
  list(kind?: OrganizationKind): Organization[] { return structuredClone([...this.orgs.values()].filter(o => !kind || o.kind === kind)); }
  ofPerson(personId: EntityId): { organizationId: string; offices: string[]; role: string | null }[] {
    return [...this.orgs.values()].filter(o => o.status === "active").map(o => ({
      organizationId: o.id, offices: o.offices.filter(x => x.holderId === personId).map(x => x.title), role: o.staff.find(s => s.personId === personId)?.role ?? null
    })).filter(x => x.offices.length || x.role);
  }
  history(orgId: string): HistoryEntry[] { return structuredClone([...this.org(orgId).history]); }

  isEmpty(): boolean { return this.orgs.size === 0; }
  exportSnapshot(): OrganizationsSnapshot { return structuredClone({ organizations: [...this.orgs.values()], counter: this.counter }); }
  restore(snapshot: unknown): void {
    const s = snapshot as OrganizationsSnapshot;
    if (!s || !Array.isArray(s.organizations) || !Number.isSafeInteger(s.counter)) throw new Error("Invalid organizations snapshot.");
    this.orgs = new Map(structuredClone(s.organizations).map(o => [o.id, o]));
    this.counter = s.counter;
  }

  // ---------------------------------------------------------------- the daily round
  private day(): JsonValue {
    const now = this.world.getTime();
    let successions = 0, paid = 0, settled = 0;
    for (const id of [...this.orgs.keys()].sort()) {
      if (this.org(id).status !== "active") continue;
      successions += this.succeed(id);
      for (const s of this.org(id).staff) paid += this.payWages(id, s.personId, false);
      const org = this.org(id);
      const goals = org.goals.map(g => {
        if (g.status !== "open") return g;
        const value = this.measure(org, g);
        if (value >= g.target) { settled++; return { ...g, status: "met" as const, settledAt: now }; }
        if (now >= g.deadline) { settled++; return { ...g, status: "missed" as const, settledAt: now }; }
        return g;
      });
      const changed = goals.filter((g, i) => g !== org.goals[i]);
      if (changed.length) this.set(id, { goals, history: [...org.history, ...changed.map(g => ({ at: now, by: null, event: `Goal ${g.status}: ${g.description}` }))] });
    }
    return { successions, paid, settled };
  }

  /** Fill offices whose holders are gone; the leader's from the succession order. */
  private succeed(orgId: string): number {
    const org = this.org(orgId), now = this.world.getTime(), history = [...org.history];
    let offices = org.offices.map(x => {
      if (!x.holderId || this.isActiveHuman(x.holderId)) return x;
      history.push({ at: now, by: null, event: `${this.name(x.holderId)} can no longer serve as ${x.title}; the office is vacant.` });
      return { ...x, holderId: null, since: null, acting: false };
    });
    let n = 0;
    const leader = offices.find(x => x.title === org.leaderTitle)!;
    if (!leader.holderId) {
      // The succession order first; failing that, the longest-serving other office holder (II.10.5).
      const next = org.succession.map(t => offices.find(x => x.title === t)!).find(x => x.holderId)
        ?? offices.filter(x => x.title !== org.leaderTitle && x.holderId).sort((a, b) => a.since! - b.since! || a.title.localeCompare(b.title))[0];
      if (next) {
        const heir = next.holderId!;
        offices = offices.map(x => x.title === org.leaderTitle ? { ...x, holderId: heir, since: now, acting: true } : x.title === next.title ? { ...x, holderId: null, since: null, acting: false } : x);
        history.push({ at: now, by: null, event: `${this.name(heir)} steps up from ${next.title} as acting ${org.leaderTitle}.` });
        n = 1;
      } else if (history.length > org.history.length) {
        history.push({ at: now, by: null, event: `No one is in line to lead; the office of ${org.leaderTitle} stays vacant.` });
      }
    }
    if (history.length !== org.history.length) this.set(orgId, { offices, history });
    return n;
  }

  /** Pay each whole week due; a part week too when `final`. Returns what was paid. */
  private payWages(orgId: string, personId: EntityId, final: boolean): number {
    const org = this.org(orgId), s = org.staff.find(x => x.personId === personId)!, now = this.world.getTime();
    const weeks = Math.floor((now - s.paidThrough) / (7 * TIME.DAY)), owed = this.owed(s, final);
    if (owed === 0) {
      if (weeks > 0 || final) this.setStaff(orgId, personId, { paidThrough: final ? now : s.paidThrough + weeks * 7 * TIME.DAY });
      return 0;
    }
    const out = Math.min(owed, org.treasury);
    if (out > 0) { this.economy().credit(personId, out, { counterparty: `organization:${orgId}`, memo: `Wages: ${s.role}`, cause: "organizations" }); this.entry(orgId, -out, `person:${personId}`, `Wages: ${s.role}`, null); }
    this.setStaff(orgId, personId, { paidThrough: final ? now : s.paidThrough + weeks * 7 * TIME.DAY, arrears: owed - out });
    return out;
  }

  /** Arrears plus each whole week due, and the part week when leaving. */
  private owed(s: StaffMember, final: boolean): number {
    const span = this.world.getTime() - s.paidThrough, weeks = Math.floor(span / (7 * TIME.DAY));
    const part = final ? (span - weeks * 7 * TIME.DAY) / (7 * TIME.DAY) : 0;
    return s.arrears + s.wagePerWeek * weeks + Math.round(s.wagePerWeek * part);
  }
  private entry(orgId: string, value: number, counterparty: string, memo: string, by: EntityId | null): LedgerEntry {
    const org = this.org(orgId);
    const e: LedgerEntry = { id: `ledger-${String(++this.counter).padStart(6, "0")}`, at: this.world.getTime(), amount: value, counterparty, memo, by };
    this.orgs.set(orgId, { ...org, treasury: org.treasury + value, ledger: [...this.carryForward(org.ledger), e] });
    return { ...e };
  }
  /** Ledgers keep the current calendar year and the two before it in full. Older entries are
   * folded into one opening entry, so the ledger still sums to the treasury (II.10.5). */
  private carryForward(ledger: readonly LedgerEntry[]): readonly LedgerEntry[] {
    const year = (at: SimulationTime) => new Date(this.world.getCurrentDate().getTime() + (at - this.world.getTime()) * 1000).getUTCFullYear();
    const keepFrom = year(this.world.getTime()) - 2, first = ledger.findIndex(l => l.counterparty !== CARRIED);
    if (first < 0 || year(ledger[first]!.at) >= keepFrom) return ledger;
    let n = first;
    while (n < ledger.length && year(ledger[n]!.at) < keepFrom) n++;
    const old = ledger.slice(0, n), prior = old[0]?.counterparty === CARRIED ? old[0] : undefined, folded = old.filter(l => l.counterparty !== CARRIED);
    const count = folded.length + (prior ? Number(/(\d+) entries/.exec(prior.memo)?.[1] ?? 0) : 0), last = old.at(-1)!;
    const carried: LedgerEntry = { id: `carried-${year(last.at)}`, at: last.at, amount: old.reduce((s, l) => s + l.amount, 0), counterparty: CARRIED,
      memo: `Balance carried forward from ${count} entries up to the end of ${year(last.at)}`, by: null };
    return [carried, ...ledger.slice(n)];
  }
  private measure(org: Organization, g: Goal): number { return g.measure === "treasury" ? org.treasury : g.measure === "staff" ? org.staff.length : g.reported; }
  private setStaff(orgId: string, personId: EntityId, change: Partial<StaffMember>): void {
    const org = this.org(orgId);
    this.set(orgId, { staff: org.staff.map(x => x.personId === personId ? { ...x, ...change } : x) });
  }
  private set(orgId: string, change: Partial<Organization>): Organization {
    const next = { ...this.org(orgId), ...change };
    this.orgs.set(orgId, next);
    return structuredClone(next);
  }
  private require(org: Organization, personId: EntityId, power: Power): void {
    if (!org.offices.some(x => x.holderId === personId && x.powers.includes(power)) && !(power === "appoint" && this.parentAppoints(org, personId)))
      throw new Error(`${this.name(personId)} does not have the power to ${power.replace("-", " ")} for ${org.name}.`);
  }
  private holds(org: Organization, personId: EntityId, title: string): boolean { return org.offices.some(x => x.title === title && x.holderId === personId); }
  private parentAppoints(org: Organization, personId: EntityId): boolean {
    if (!org.parentId) return false;
    const parent = this.org(org.parentId);
    return parent.status === "active" && parent.offices.some(x => x.holderId === personId && x.powers.includes("appoint"));
  }
  private economy() {
    const e = this.world.optionalModule("economy");
    if (!e) throw new Error("Accounts need the economy module.");
    return e;
  }
  private ancestry(placeId: LocationId): LocationId[] {
    const out: LocationId[] = [];
    for (let id: LocationId | null | undefined = placeId; id && !out.includes(id); id = this.world.entities.get(id)?.locationId) out.push(id);
    return out;
  }
  private within(placeId: LocationId, territoryId: LocationId): boolean { return this.ancestry(placeId).includes(territoryId); }
  private isPlace(id: LocationId): boolean { const t = this.world.entities.get(id)?.type; return t === EntityType.LOCATION || t === EntityType.HABITAT; }
  private isActiveHuman(id: EntityId): boolean { const e = this.world.entities.get(id); return e?.type === EntityType.HUMAN && e.status === EntityStatus.ACTIVE; }
  private activeHuman(id: EntityId): void { if (!this.isActiveHuman(id)) throw new Error("Only an active person can do that."); }
  private name(id: EntityId): string { return this.world.entities.get(id)?.name ?? id; }
  private org(id: string): Organization { const o = this.orgs.get(id); if (!o) throw new Error("Unknown organization."); return o; }
  private active(id: string): Organization { const o = this.org(id); if (o.status !== "active") throw new Error(`${o.name} has been dissolved.`); return o; }
  private schedule(): void {
    if (this.world.events.getPending().some(x => x.type === TICK)) return;
    const d = this.world.getCurrentDate(), into = d.getUTCHours() * TIME.HOUR + d.getUTCMinutes() * TIME.MINUTE + d.getUTCSeconds();
    this.world.events.schedule({ type: TICK, kind: "recurring", dueAt: this.world.getTime() + TIME.DAY - into, repeatEvery: TIME.DAY, entityIds: [] });
  }
}
