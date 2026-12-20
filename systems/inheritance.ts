/** Phase II.10.2 — inheritance and succession.
 *
 * When people retire or die, what they built passes on, and the record of it
 * stays.
 *
 * - **Wills.** A living adult can say who inherits, by share, which assets go
 *   to whom (parcels, shares in a farm, companions), and who should direct each
 *   research institution they lead. A new will replaces the old, and every
 *   version is kept.
 * - **Intestacy.** Without a will, a partner at the time of death takes half
 *   and the living children share the rest. A partner with no children takes
 *   everything, and children with no partner share it all. Failing those, the
 *   estate goes to the living parents, then the living siblings, then the
 *   innermost government over the place the person lived.
 * - **Estates** open on the day of death and are settled after a fortnight's
 *   probate. Bank deposits are drawn and debts paid. A debt that cannot be paid
 *   takes its collateral, and the rest is written off. Then each asset passes:
 *   parcels to their bequest or the principal heir, other shares and cash by
 *   share, companions to their bequest or the principal human heir. Any
 *   employment ends, and institutions the person directed pass to the successor
 *   named in the will or to their longest-standing member. An heir who has
 *   died since the will was made drops out, and the shares are rescaled.
 *   Organization offices follow the II.9.1 succession order.
 * - **Retirement.** A person can retire: their employment ends, their offices
 *   pass to named successors or fall vacant, and their institutions pass on.
 * - **Legacies.** At retirement and again at death, a record is drawn up:
 *   - the life, partners and children;
 *   - the careers, offices held, organizations founded and institutions led;
 *   - publications;
 *   - and, at death, the estate and where each part went.
 *   The record is frozen as written. Heirs can list what they inherited, and
 *   from whom.
 * - **Continuing as a descendant.** When the player's character has died or
 *   retired, the player may choose to continue as one of their living adult
 *   descendants. It is a choice, never automatic. The continuation is recorded
 *   in both people's legacies.
 */
import { TIME } from "../engine/clock.js";
import type { JsonValue } from "../engine/events.js";
import { EntityStatus, EntityType } from "../engine/types.js";
import type { EntityId, SimulationTime } from "../engine/types.js";
import type { WorldState } from "../saves/worldstate.js";

const TICK = "inheritance.day";
const PROBATE_DAYS = 14;
const ADULT = 18;

export type Heir = string;
export interface Will {
  readonly personId: EntityId; readonly version: number; readonly madeAt: SimulationTime;
  readonly heirs: readonly { readonly heir: Heir; readonly share: number }[];
  readonly bequests: Readonly<Record<string, Heir>>;
  readonly successors: Readonly<Record<string, EntityId>>;
}
export interface Share { readonly holder: Heir; readonly share: number; readonly basis: string }
export interface LegacyRecord {
  readonly personId: EntityId; readonly name: string; readonly recordedAt: SimulationTime; readonly occasion: "retirement" | "death";
  readonly born: string | null; readonly died: string | null; readonly age: number | null;
  readonly partners: readonly string[]; readonly children: readonly string[];
  readonly careers: readonly string[]; readonly offices: readonly string[]; readonly founded: readonly string[]; readonly institutions: readonly string[];
  readonly publications: readonly string[]; readonly estate: readonly string[]; readonly life: readonly string[]; readonly continuedBy: string | null;
}
export interface Estate {
  readonly personId: EntityId; readonly diedAt: SimulationTime; readonly settlesAt: SimulationTime; readonly status: "open" | "settled";
  readonly willVersion: number | null; readonly heirs: readonly Share[]; readonly distribution: readonly string[];
  readonly debtsPaid: number; readonly writtenOff: number; readonly settledAt: SimulationTime | null;
}
export interface Inheritance { readonly at: SimulationTime; readonly from: EntityId; readonly heir: Heir; readonly what: string }
export interface Retirement { readonly personId: EntityId; readonly at: SimulationTime; readonly handed: readonly string[] }
export interface Continuation { readonly at: SimulationTime; readonly from: EntityId; readonly to: EntityId; readonly relation: string }
export interface InheritanceSnapshot {
  readonly wills: Will[]; readonly estates: Estate[]; readonly inheritances: Inheritance[]; readonly retirements: Retirement[];
  readonly legacies: LegacyRecord[]; readonly continuations: Continuation[];
}

type InheritanceWorld = Pick<WorldState, "entities" | "events" | "getTime" | "getCurrentDate" | "optionalModule" | "families" | "getPlayerId" | "setPlayer">;

export class InheritanceSystem {
  private wills: Will[] = [];
  private estates = new Map<EntityId, Estate>();
  private inheritanceLog: Inheritance[] = [];
  private retirements: Retirement[] = [];
  private legacies: LegacyRecord[] = [];
  private continuations: Continuation[] = [];

  constructor(private readonly world: InheritanceWorld) {
    world.events.registerHandler(TICK, { routine: true, execute: (_e, report) => report(this.day()) });
  }

  // ---------------------------------------------------------------- wills
  makeWill(personId: EntityId, o: { heirs: readonly { heir: Heir; share: number }[]; bequests?: Readonly<Record<string, Heir>>; successors?: Readonly<Record<string, EntityId>> }): Will {
    this.livingAdult(personId);
    if (!Array.isArray(o.heirs) || !o.heirs.length) throw new Error("A will names at least one heir.");
    const total = o.heirs.reduce((s, h) => s + h.share, 0);
    if (o.heirs.some(h => !(h.share > 0)) || Math.abs(total - 1) > 1e-9) throw new Error("Heirs' shares are positive and add up to 1.");
    for (const h of [...o.heirs.map(x => x.heir), ...Object.values(o.bequests ?? {})]) this.checkHeir(h, personId);
    for (const [inst, p] of Object.entries(o.successors ?? {})) { this.institution(inst); if (this.world.entities.get(p)?.type !== EntityType.HUMAN) throw new Error("A successor is a person."); }
    const version = this.wills.filter(w => w.personId === personId).length + 1;
    const w: Will = { personId, version, madeAt: this.world.getTime(), heirs: structuredClone(o.heirs), bequests: { ...o.bequests }, successors: { ...o.successors } };
    this.wills.push(w);
    return structuredClone(w);
  }
  will(personId: EntityId): Will | undefined { return structuredClone(this.wills.filter(w => w.personId === personId).at(-1)); }
  willHistory(personId: EntityId): Will[] { return structuredClone(this.wills.filter(w => w.personId === personId)); }

  /** Who would inherit, and on what basis, if the person died now (or did die). */
  heirsOf(personId: EntityId): Share[] {
    const f = this.world.families, p = f.person(personId);
    if (!p) throw new Error("No birth is recorded for that person.");
    const w = this.will(personId);
    if (w) {
      const living = w.heirs.filter(h => this.alive(h.heir));
      const sum = living.reduce((s, h) => s + h.share, 0);
      if (living.length) return living.map(h => ({ holder: h.heir, share: h.share / sum, basis: `will (version ${w.version})` }));
    }
    const at = p.diedAt ?? this.world.getTime();
    const partner = f.partnershipsOf(personId).find(x => x.endedAt === null || (x.ended === "widowed" && x.endedAt === at))?.partners.find(x => x !== personId);
    const livingPartner = partner && this.alive(`person:${partner}`) ? partner : null;
    const kids = f.childrenOf(personId).filter(c => this.world.entities.get(c)?.type === EntityType.HUMAN && this.alive(`person:${c}`));
    if (livingPartner && kids.length) return [{ holder: `person:${livingPartner}`, share: 0.5, basis: "partner" }, ...kids.map(c => ({ holder: `person:${c}`, share: 0.5 / kids.length, basis: "child" }))];
    if (livingPartner) return [{ holder: `person:${livingPartner}`, share: 1, basis: "partner" }];
    if (kids.length) return kids.map(c => ({ holder: `person:${c}`, share: 1 / kids.length, basis: "child" }));
    for (const [list, basis] of [[f.parentsOf(personId), "parent"], [f.siblingsOf(personId), "sibling"]] as const) {
      const living = list.filter(x => this.world.entities.get(x)?.type === EntityType.HUMAN && this.alive(`person:${x}`));
      if (living.length) return living.map(x => ({ holder: `person:${x}`, share: 1 / living.length, basis }));
    }
    const place = this.world.entities.get(personId)?.locationId, gov = place ? this.world.optionalModule("organizations")?.governmentsOver(place)[0] : undefined;
    return gov ? [{ holder: `organization:${gov.id}`, share: 1, basis: "no heirs: the government" }] : [];
  }

  // ---------------------------------------------------------------- retirement
  retire(personId: EntityId, o: { successors?: Readonly<Record<string, EntityId>> } = {}): Retirement {
    this.livingAdult(personId);
    if (this.retirements.some(r => r.personId === personId)) throw new Error(`${this.name(personId)} has already retired.`);
    const handed = this.handOn(personId, o.successors ?? {}, "retirement");
    const r: Retirement = { personId, at: this.world.getTime(), handed };
    this.retirements.push(r);
    this.legacies.push(this.compile(personId, "retirement", handed));
    return structuredClone(r);
  }
  hasRetired(personId: EntityId): boolean { return this.retirements.some(r => r.personId === personId); }

  // ---------------------------------------------------------------- estates
  /** Families (II.10.1) report each death here. */
  notifyDeath(personId: EntityId, at: SimulationTime): void {
    if (this.estates.has(personId) || !this.world.families.person(personId)) return;
    this.estates.set(personId, { personId, diedAt: at, settlesAt: at + PROBATE_DAYS * TIME.DAY, status: "open", willVersion: null, heirs: [], distribution: [], debtsPaid: 0, writtenOff: 0, settledAt: null });
    this.schedule();
  }
  estate(personId: EntityId): Estate | undefined { const e = this.estates.get(personId); return e && structuredClone(e); }
  inherited(heir: Heir): Inheritance[] { return structuredClone(this.inheritanceLog.filter(i => i.heir === heir)); }
  /** The latest frozen record of a person's legacy, or one drawn up now if none has been. */
  legacy(personId: EntityId): LegacyRecord {
    const kept = this.legacies.filter(l => l.personId === personId).at(-1);
    return structuredClone(kept ?? this.compile(personId, "retirement", []));
  }
  legacyHistory(personId: EntityId): LegacyRecord[] { return structuredClone(this.legacies.filter(l => l.personId === personId)); }

  // ---------------------------------------------------------------- continuing the story
  /** Living adult descendants the player may continue as, once their character has died or retired. */
  successorsForPlay(): { personId: EntityId; name: string; age: number; relation: string; inherited: string[] }[] {
    const player = this.world.getPlayerId();
    if (!player || !this.playerDone(player)) return [];
    const f = this.world.families;
    return f.descendants(player).filter(d => this.world.entities.get(d)?.type === EntityType.HUMAN && this.alive(`person:${d}`) && f.ageOf(d) >= ADULT)
      .map(d => ({ personId: d, name: this.name(d), age: f.ageOf(d), relation: f.relation(d, player) ?? "descendant", inherited: this.inherited(`person:${d}`).map(i => i.what) }));
  }
  continueAs(personId: EntityId): Continuation {
    const player = this.world.getPlayerId();
    if (!player) throw new Error("There is no player character.");
    if (!this.playerDone(player)) throw new Error(`${this.name(player)} is still living and active; the story continues with them.`);
    const choice = this.successorsForPlay().find(c => c.personId === personId);
    if (!choice) throw new Error(`${this.name(personId)} is not a living adult descendant of ${this.name(player)}.`);
    this.world.setPlayer(personId);
    const c: Continuation = { at: this.world.getTime(), from: player, to: personId, relation: choice.relation };
    this.continuations.push(c);
    this.legacies = this.legacies.map((l, i, all) => l.personId === player && i === all.map(x => x.personId).lastIndexOf(player) ? { ...l, continuedBy: `${this.name(personId)}, ${choice.relation}` } : l);
    return structuredClone(c);
  }
  continuationsLog(): Continuation[] { return structuredClone(this.continuations); }

  // ---------------------------------------------------------------- persistence
  isEmpty(): boolean { return !this.wills.length && !this.estates.size && !this.retirements.length && !this.legacies.length; }
  exportSnapshot(): InheritanceSnapshot {
    return structuredClone({ wills: this.wills, estates: [...this.estates.values()], inheritances: this.inheritanceLog, retirements: this.retirements, legacies: this.legacies, continuations: this.continuations });
  }
  restore(snapshot: unknown): void {
    const s = snapshot as InheritanceSnapshot;
    if (!s || !["wills", "estates", "inheritances", "retirements", "legacies", "continuations"].every(k => Array.isArray((s as unknown as Record<string, unknown>)[k]))) throw new Error("Invalid inheritance snapshot.");
    const c = structuredClone(s);
    this.wills = c.wills; this.estates = new Map(c.estates.map(e => [e.personId, e])); this.inheritanceLog = c.inheritances;
    this.retirements = c.retirements; this.legacies = c.legacies; this.continuations = c.continuations;
  }

  // ---------------------------------------------------------------- the daily round
  private day(): JsonValue {
    const now = this.world.getTime();
    let settled = 0;
    for (const e of [...this.estates.values()].sort((a, b) => a.diedAt - b.diedAt || a.personId.localeCompare(b.personId)))
      if (e.status === "open" && e.settlesAt <= now) { this.settle(e); settled++; }
    return { settled };
  }

  private settle(e: Estate): void {
    const id = e.personId, now = this.world.getTime(), memo = `Estate of ${this.name(id)}`, w = this.will(id);
    const heirs = this.heirsOf(id), lines: string[] = [], log = (heir: Heir, what: string) => this.inheritanceLog.push({ at: now, from: id, heir, what });
    const bequests = Object.fromEntries(Object.entries(w?.bequests ?? {}).filter(([, to]) => this.alive(to)));
    let debtsPaid = 0, writtenOff = 0;
    const finance = this.world.optionalModule("finance"), economy = this.world.optionalModule("economy");
    if (finance) {
      const r = finance.settleEstate(id, { heirs: heirs.map(h => ({ holder: h.holder, share: h.share })), bequests: Object.fromEntries(Object.entries(bequests).filter(([k]) => !k.startsWith("companion:"))), memo });
      debtsPaid = r.debtsPaid; writtenOff = r.writtenOff;
      lines.push(...r.lines);
      for (const g of r.given) log(g.to, g.what);
    } else if (economy && heirs.length) {
      const total = economy.getWallet(id).balance;
      let given = 0;
      heirs.forEach((h, i) => {
        const amount = i === heirs.length - 1 ? total - given : Math.floor(total * h.share);
        given += amount;
        if (amount > 0 && h.holder.startsWith("person:")) { economy.transfer(id, h.holder.slice(7), amount, `${memo}: inheritance`, "estate"); lines.push(`${amount} in cash to ${this.label(h.holder)}.`); log(h.holder, `${amount} in cash`); }
      });
    }
    const companions = this.world.optionalModule("companions");
    if (companions) {
      const people = heirs.filter(h => h.holder.startsWith("person:")).sort((a, b) => b.share - a.share);
      for (const c of companions.handledBy(id)) {
        const to = bequests[`companion:${c}`] ?? people[0]?.holder;
        if (!to?.startsWith("person:")) continue;
        companions.reassign(c, to.slice(7));
        const what = `Companion ${this.name(c)}`;
        lines.push(`${what} to ${this.label(to)}.`); log(to, what);
      }
    }
    lines.push(...this.handOn(id, w?.successors ?? {}, "estate"));
    const next: Estate = { ...e, status: "settled", willVersion: w?.version ?? null, heirs, distribution: lines, debtsPaid, writtenOff, settledAt: now };
    this.estates.set(id, next);
    this.legacies.push(this.compile(id, "death", lines));
  }

  /** End employment and pass on institutions and offices; returns what was handed on. */
  private handOn(personId: EntityId, successors: Readonly<Record<string, EntityId>>, occasion: "retirement" | "estate"): string[] {
    const out: string[] = [], dead = occasion === "estate";
    const careers = this.world.optionalModule("careers");
    if (careers) for (const c of careers.contractsOf(personId).filter(x => x.status !== "ended")) {
      try { if (c.status === "active") careers.resign(c.id, personId, 0); out.push(`Left the post of ${c.title}.`); } catch { /* already ending */ }
    }
    const orgs = this.world.optionalModule("organizations");
    if (orgs && !dead) for (const m of orgs.ofPerson(personId)) for (const title of m.offices) {
      const org = orgs.get(m.organizationId)!, heir = successors[org.id];
      if (heir && this.world.entities.get(heir)?.status === EntityStatus.ACTIVE) { orgs.appoint(org.id, title, heir, personId); out.push(`${title} of ${org.name} passed to ${this.name(heir)}.`); }
      else { orgs.vacate(org.id, title, personId); out.push(`Stepped down as ${title} of ${org.name}.`); }
    }
    const inst = this.world.optionalModule("institutions");
    if (inst) for (const i of this.directedBy(personId)) {
      const named = successors[i.id], senior = i.members.find(m => m !== personId && this.world.entities.get(m)?.status === EntityStatus.ACTIVE);
      const heir = named && this.world.entities.get(named)?.status === EntityStatus.ACTIVE ? named : senior;
      if (!heir) { out.push(`No one was left to direct ${i.name}.`); continue; }
      inst.handOver(i.id, heir, { authority: dead ? `estate of ${this.name(personId)}` : `retirement of ${this.name(personId)}`, reason: named === heir ? "Named successor" : "Longest-standing member" });
      out.push(`${i.name} passed to ${this.name(heir)}.`);
    }
    return out;
  }

  private compile(personId: EntityId, occasion: "retirement" | "death", estate: readonly string[]): LegacyRecord {
    const f = this.world.families, p = f.person(personId), date = (t: SimulationTime | null | undefined) => t === null || t === undefined ? null : this.dateAt(t);
    const orgs = this.world.optionalModule("organizations"), careers = this.world.optionalModule("careers"), inst = this.world.optionalModule("institutions");
    const name = this.name(personId);
    return {
      personId, name, recordedAt: this.world.getTime(), occasion, born: date(p?.bornAt), died: date(p?.diedAt), age: p ? f.ageOf(personId) : null,
      partners: f.partnershipsOf(personId).map(x => this.name(x.partners.find(y => y !== personId)!)),
      children: f.childrenOf(personId).map(c => this.name(c)),
      careers: careers ? careers.career(personId).map(c => `${c.title}, ${c.employer} (${this.dateAt(c.startedAt)}–${c.endedAt !== null ? this.dateAt(c.endedAt) : "on"})`) : [],
      offices: orgs ? orgs.list().flatMap(o => o.history.filter(h => h.event.startsWith(`${name} appointed `) || h.event.startsWith(`Founded, with ${name} as `) || h.event.startsWith(`${name} steps up`)).map(h => `${o.name}: ${h.event}`)) : [],
      founded: orgs ? orgs.list().filter(o => o.history[0]?.by === personId && o.history[0].event.startsWith("Founded")).map(o => o.name) : [],
      institutions: inst ? this.institutionsLed(personId) : [],
      publications: inst ? inst.publicationsOf(personId).map(x => `${x.id} (${this.dateAt(x.publishedAt)})`) : [],
      estate: [...estate], life: f.events(personId).map(e => `${this.dateAt(e.at)}: ${e.text}`), continuedBy: null
    };
  }

  // ---------------------------------------------------------------- internals
  private playerDone(player: EntityId): boolean { return this.world.entities.get(player)?.status === EntityStatus.DECEASED || this.hasRetired(player); }
  private directedBy(personId: EntityId) {
    const inst = this.world.optionalModule("institutions");
    if (!inst) return [];
    return this.knownInstitutions().map(id => inst.getInstitution(id)!).filter(i => i.directorId === personId);
  }
  private institutionsLed(personId: EntityId): string[] {
    const inst = this.world.optionalModule("institutions")!;
    return this.knownInstitutions().flatMap(id => inst.recordOf(id).directors.filter(d => d.personId === personId).map(d => `${inst.getInstitution(id)!.name} (${this.dateAt(d.from)}–${d.until !== null ? this.dateAt(d.until) : "on"})`));
  }
  private knownInstitutions(): string[] {
    const inst = this.world.optionalModule("institutions");
    return inst ? inst.institutionIds() : [];
  }
  private institution(id: string) { const i = this.world.optionalModule("institutions")?.getInstitution(id); if (!i) throw new Error(`Unknown institution: ${id}.`); return i; }
  private checkHeir(h: Heir, testator: EntityId): void {
    if (h === `person:${testator}`) throw new Error("A person cannot inherit from themselves.");
    if (h.startsWith("person:") && this.world.entities.get(h.slice(7))?.type === EntityType.HUMAN) return;
    if (h.startsWith("organization:") && this.world.optionalModule("organizations")?.get(h.slice(13))) return;
    throw new Error(`An heir is person:<id> or organization:<id>; not ${h}.`);
  }
  private alive(h: Heir): boolean {
    if (h.startsWith("person:")) return this.world.entities.get(h.slice(7))?.status === EntityStatus.ACTIVE;
    if (h.startsWith("organization:")) return this.world.optionalModule("organizations")?.get(h.slice(13))?.status === "active";
    return false;
  }
  private livingAdult(personId: EntityId): void {
    const f = this.world.families, p = f.person(personId);
    if (!p) throw new Error(`No birth is recorded for ${this.name(personId)}.`);
    if (p.diedAt !== null) throw new Error(`${this.name(personId)} has died.`);
    if (f.ageOf(personId) < ADULT) throw new Error(`${this.name(personId)} is not yet an adult.`);
  }
  private label(h: Heir): string {
    if (h.startsWith("person:")) return this.name(h.slice(7));
    if (h.startsWith("organization:")) return this.world.optionalModule("organizations")?.get(h.slice(13))?.name ?? h;
    return h;
  }
  private name(id: EntityId): string { return this.world.entities.get(id)?.name ?? id; }
  private dateAt(t: SimulationTime): string { return new Date(this.world.getCurrentDate().getTime() + (t - this.world.getTime()) * 1000).toISOString().slice(0, 10); }
  private schedule(): void {
    if (this.world.events.getPending().some(x => x.type === TICK)) return;
    const d = this.world.getCurrentDate(), into = d.getUTCHours() * TIME.HOUR + d.getUTCMinutes() * TIME.MINUTE + d.getUTCSeconds();
    this.world.events.schedule({ type: TICK, kind: "recurring", dueAt: this.world.getTime() + TIME.DAY - into, repeatEvery: TIME.DAY, entityIds: [] });
  }
}
