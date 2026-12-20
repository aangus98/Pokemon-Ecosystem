/**
 * Phase II.10.5 — a coherence audit for long-running worlds.
 *
 * After decades of simulated time a world must still make sense. This checks four kinds of
 * coherence and reports every problem it finds in plain words:
 *
 * - **Dates.** Nothing is dated after the present. Histories run forward. Nobody dies
 *   before they are born, and parents are born before their children.
 * - **Identities.** Every person, office holder, director, partner, estate and author
 *   names an entity that exists and is of the right kind. The dead are marked dead, and
 *   the living are not.
 * - **Accounts.** The double-entry books balance and reconcile with wallets and
 *   treasuries. Every organization's ledger sums to its treasury. No wallet is overdrawn.
 * - **Archives.** Every institute's record, directors and publications can be read.
 *   Every publication's study exists. Every settled estate of a person has a legacy.
 *
 * Modules that are not enabled are skipped. */
import { EntityStatus, EntityType } from "./types.js";
import type { WorldState } from "../saves/worldstate.js";

export interface WorldAudit {
  readonly at: number;
  readonly issues: readonly string[];
  /** How many records of each kind were checked. */
  readonly checked: Readonly<Record<string, number>>;
}

export function auditWorld(world: WorldState): WorldAudit {
  const now = world.getTime(), issues: string[] = [], checked: Record<string, number> = {};
  const count = (k: string, n = 1) => { checked[k] = (checked[k] ?? 0) + n; };
  const name = (id: string) => world.entities.get(id)?.name ?? id;
  const forward = (what: string, times: readonly number[]) => {
    count(what, times.length);
    for (let i = 0; i < times.length; i++) {
      if (times[i]! > now) { issues.push(`${what}: an entry is dated after the present.`); return; }
      if (i && times[i]! < times[i - 1]!) { issues.push(`${what}: entries run backwards in time.`); return; }
    }
  };
  const exists = (what: string, id: string | null | undefined, type?: EntityType) => {
    if (!id) return;
    const e = world.entities.get(id);
    if (!e) issues.push(`${what} names ${id}, which does not exist.`);
    else if (type && e.type !== type) issues.push(`${what} names ${e.name}, who is not a ${type}.`);
  };

  // Entities.
  const entities = world.entities.getAll();
  count("entities", entities.length);
  if (new Set(entities.map(e => e.id)).size !== entities.length) issues.push("Two entities share an identifier.");
  for (const e of entities) if (e.createdAt > e.updatedAt || e.updatedAt > now) issues.push(`${e.name} has dates out of order.`);
  const player = world.getPlayerId();
  exists("The player character", player, EntityType.HUMAN);
  forward("Event history", world.events.getHistory().map(r => r.processedAt));

  // Families.
  const families = world.optionalModule("families");
  if (families) {
    const s = families.exportSnapshot(), born = new Map(s.people.map(p => [p.id, p.bornAt] as const));
    count("people", s.people.length);
    for (const p of s.people) {
      const e = world.entities.get(p.id);
      if (!e) { issues.push(`A recorded person ${p.id} does not exist.`); continue; }
      if (p.diedAt !== null && (p.diedAt > now || p.diedAt < p.bornAt)) issues.push(`${e.name} died at an impossible time.`);
      if ((p.diedAt !== null) !== (e.status === EntityStatus.DECEASED)) issues.push(`${e.name} is ${e.status} but ${p.diedAt === null ? "has no recorded death" : "has a recorded death"}.`);
    }
    for (const [child, parents] of Object.entries(s.parents)) for (const parent of parents) {
      count("parentage");
      exists(`${name(child)}'s parentage`, parent);
      const pb = born.get(parent), cb = born.get(child);
      if (pb !== undefined && cb !== undefined && pb >= cb) issues.push(`${name(parent)} was not born before their child ${name(child)}.`);
    }
    for (const p of s.partnerships) {
      count("partnerships");
      for (const x of p.partners) exists("A partnership", x);
      if (p.since > now || (p.endedAt !== null && p.endedAt < p.since)) issues.push(`A partnership of ${p.partners.map(name).join(" and ")} has dates out of order.`);
    }
    forward("The family log", s.log.map(l => l.at));
  }

  // Accounts.
  const accounting = world.optionalModule("accounting");
  if (accounting) {
    const a = accounting.audit();
    count("transactions", a.transactions);
    if (!a.balanced) issues.push(`The books do not balance (${a.unbalanced.length} unbalanced transactions).`);
    for (const r of a.reconciliation.filter(x => !x.ok)) issues.push(`${r.account} holds ${r.actual} but its account says ${r.ledger}.`);
    const closed = accounting.closedYears();
    for (let i = 1; i < closed.length; i++) if (closed[i]!.from !== closed[i - 1]!.to + 1) issues.push(`Closed year ${closed[i]!.year} does not follow ${closed[i - 1]!.year}.`);
    forward("The journal", [...closed.map(c => c.to), ...accounting.transactions().map(t => t.at)]);
  }
  const economy = world.optionalModule("economy");
  for (const w of economy?.exportSnapshot().wallets ?? []) { count("wallets"); if (w.balance < 0) issues.push(`${name(w.actorId)}'s wallet is overdrawn.`); exists("A wallet", w.actorId); }

  // Organizations.
  const orgs = world.optionalModule("organizations");
  for (const o of orgs?.list() ?? []) {
    count("organizations");
    exists(`${o.name}`, o.entityId);
    if (!orgs!.reconcile(o.id).balanced) issues.push(`${o.name}'s treasury does not match its ledger.`);
    forward(`${o.name}'s history`, o.history.map(h => h.at));
    forward(`${o.name}'s ledger`, o.ledger.map(l => l.at));
    if (o.status === "active") for (const office of o.offices) if (office.holderId) {
      count("office holders");
      exists(`${o.name}'s ${office.title}`, office.holderId, EntityType.HUMAN);
      if (world.entities.get(office.holderId)?.status === EntityStatus.DECEASED) issues.push(`${name(office.holderId)} is dead but still ${office.title} of ${o.name}.`);
    }
  }

  // Archives: institutes, studies and publications.
  const institutions = world.optionalModule("institutions"), science = world.optionalModule("science");
  for (const id of institutions?.institutionIds() ?? []) {
    count("institutes");
    const r = institutions!.recordOf(id);
    exists(`${r.institution.name}'s director`, r.institution.directorId, EntityType.HUMAN);
    forward(`${r.institution.name}'s directors`, r.directors.map(d => d.from));
    if (r.directors.length && r.directors.at(-1)!.personId !== r.institution.directorId) issues.push(`${r.institution.name}'s list of directors does not end with its director.`);
  }
  for (const p of institutions?.allPublications() ?? []) {
    count("publications");
    if (p.publishedAt > now) issues.push(`Publication ${p.id} is dated after the present.`);
    if (science && !science.study(p.studyId)) issues.push(`Publication ${p.id} cites study ${p.studyId}, which is missing.`);
    for (const a of p.authors) exists(`Publication ${p.id}`, a, EntityType.HUMAN);
  }

  // Estates and legacies.
  const inheritance = world.optionalModule("inheritance");
  if (inheritance) {
    const s = inheritance.exportSnapshot();
    for (const e of s.estates) {
      count("estates");
      if (world.entities.get(e.personId)?.status !== EntityStatus.DECEASED) issues.push(`${name(e.personId)} has an estate but is not dead.`);
      if (e.status === "settled" && !s.legacies.some(l => l.personId === e.personId)) issues.push(`${name(e.personId)}'s estate is settled but no legacy was recorded.`);
      if (e.status === "open" && e.settlesAt < now) issues.push(`${name(e.personId)}'s estate is overdue for settlement.`);
    }
    count("legacies", s.legacies.length);
    forward("The record of continued play", s.continuations.map(c => c.at));
  }
  const development = world.optionalModule("development");
  if (development) forward("The chronicle", development.chronicle({}).map(c => c.at));
  const timekeeping = world.optionalModule("timekeeping");
  if (timekeeping) forward("The advance log", timekeeping.history().map(e => e.to));

  return { at: now, issues: [...new Set(issues)], checked };
}
