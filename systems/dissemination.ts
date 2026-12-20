/** Phase II.8.5 — knowledge sharing.
 *
 * A private finding does not instantly become public knowledge. Each person
 * holds what reached them, the version that reached them, and from whom:
 *
 * - **Findings are private.** When a study is concluded (II.8.3), only its team
 *   knows the finding. It spreads only when someone deliberately passes it on:
 *   `share` in person (both must be in the same place), or `write` a letter that
 *   arrives three days later. It never passes on as gossip.
 * - **Publications are public, but news still travels.** When a paper is
 *   published (II.8.4), its authors know at once. Members of the publishing
 *   institution hear at its next seminar, two days later. Members of
 *   institutions that subscribe to the venue read it when the issue arrives,
 *   fourteen days later.
 * - **Notices.** An author can post a notice in a place. Anyone who is there
 *   reads it, at the next daily round. A notice shows the version current when
 *   it was posted.
 * - **Conversation.** Each day, people who know a publication tell those they
 *   are close to (social ties of closeness 40 or more, II.6.4) who are in the
 *   same place, with a chance equal to the closeness. Each person passes on
 *   the version they hold, and only those who knew before that day pass it on,
 *   so news moves one step a day.
 * - **Corrections travel too, and no faster.** A corrected or contested paper
 *   is a new version. It reaches people by the same channels. Anyone who heard
 *   the old version keeps believing it until the new one reaches them, and
 *   `knows` says when what someone holds is outdated.
 * - **Provenance.** `trace` follows who told whom, back to the source.
 * - **Awareness** of a subject in a place is the share of the people there who
 *   know it.
 *
 * Draws are seeded from the world seed, the day, and names, never entity IDs. */

import { TIME } from "../engine/clock.js";
import type { JsonValue } from "../engine/events.js";
import { EntityType } from "../engine/types.js";
import type { EntityId, LocationId, SimulationTime } from "../engine/types.js";
import type { WorldState } from "../saves/worldstate.js";
import type { Claims, Publication } from "./institutions.js";

const TICK = "dissemination.day";
const SEMINAR = 2 * TIME.DAY, CIRCULATION = 14 * TIME.DAY, POST = 3 * TIME.DAY, CLOSE = 40;

export type Via = "team" | "author" | "seminar" | "journal" | "notice" | "conversation" | "in person" | "letter";
/** `finding:<studyId>` (private) or `publication:<publicationId>` (public). */
export type Subject = `finding:${string}` | `publication:${string}`;
export interface Holding {
  readonly personId: EntityId; readonly subject: Subject; readonly version: number;
  readonly content: { readonly verdict?: string; readonly claims: Claims; readonly status?: Publication["status"] };
  readonly learnedAt: SimulationTime; readonly via: Via; readonly fromId: EntityId | null;
}
export interface Subscription { readonly institutionId: string; readonly venueId: string; readonly since: SimulationTime }
export interface Notice { readonly id: string; readonly subject: Subject; readonly version: number; readonly locationId: LocationId; readonly postedBy: EntityId; readonly at: SimulationTime }
export interface Letter { readonly fromId: EntityId; readonly toId: EntityId; readonly subject: Subject; readonly version: number; readonly sentAt: SimulationTime; readonly arrivesAt: SimulationTime; readonly delivered: boolean }
export interface DisseminationSnapshot { readonly holdings: Holding[]; readonly subscriptions: Subscription[]; readonly notices: Notice[]; readonly letters: Letter[] }

type DisseminationWorld = Pick<WorldState, "entities" | "events" | "getTime" | "getCurrentDate" | "random" | "optionalModule" | "science" | "institutions">;

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

export class DisseminationSystem {
  private holdings: Holding[] = [];
  private subscriptions: Subscription[] = [];
  private notices: Notice[] = [];
  private letters: Letter[] = [];

  constructor(private readonly world: DisseminationWorld) {
    world.events.registerHandler(TICK, { routine: true, execute: (_e, report) => report(this.day()) });
  }

  /** Called when a study is concluded or a paper published or changed. */
  notice(subject: Subject): void {
    const now = this.world.getTime();
    if (subject.startsWith("finding:")) {
      const study = this.world.science.study(subject.slice(8));
      if (study && this.world.science.finding(study.id)) for (const p of study.team) this.learn(p, subject, "team", null, now);
    } else {
      const pub = this.publication(subject);
      for (const a of pub.authors) this.learn(a, subject, "author", null, now);
    }
    this.schedule();
  }

  subscribe(institutionId: string, venueId: string, by: EntityId): Subscription {
    const inst = this.world.institutions.getInstitution(institutionId), venue = this.world.institutions.getInstitution(venueId);
    if (!inst || !venue) throw new Error("Unknown institution.");
    if (by !== inst.directorId) throw new Error("Only the director subscribes.");
    if (!venue.editors.length) throw new Error("That institution does not publish.");
    if (this.subscriptions.some(s => s.institutionId === institutionId && s.venueId === venueId)) throw new Error("Already subscribed.");
    const s: Subscription = { institutionId, venueId, since: this.world.getTime() };
    this.subscriptions.push(s);
    this.schedule();
    return { ...s };
  }

  /** Tell someone in person. Both must be in the same place. */
  share(fromId: EntityId, toId: EntityId, subject: Subject): Holding {
    const h = this.held(fromId, subject), from = this.person(fromId), to = this.person(toId);
    if (!from.locationId || from.locationId !== to.locationId) throw new Error("They are not here; write to them instead.");
    return this.learn(toId, subject, "in person", fromId, this.world.getTime(), h)!;
  }

  /** Send a letter: it arrives three days later, carrying the version the writer holds. */
  write(fromId: EntityId, toId: EntityId, subject: Subject): Letter {
    const h = this.held(fromId, subject);
    this.person(toId);
    const now = this.world.getTime();
    const l: Letter = { fromId, toId, subject, version: h.version, sentAt: now, arrivesAt: now + POST, delivered: false };
    this.letters.push(l);
    this.schedule();
    return { ...l };
  }

  /** Post a notice about a publication in a place. */
  announce(publicationId: string, by: EntityId, locationId: LocationId): Notice {
    const subject: Subject = `publication:${publicationId}`, pub = this.publication(subject);
    if (!pub.authors.includes(by)) throw new Error("Only an author posts a notice.");
    if (!this.world.entities.get(locationId)) throw new Error("Unknown place.");
    const n: Notice = { id: `notice-${String(this.notices.length + 1).padStart(4, "0")}`, subject, version: pub.history.length, locationId, postedBy: by, at: this.world.getTime() };
    this.notices.push(n);
    this.schedule();
    return { ...n };
  }

  /** What this person holds about the subject (their latest version), and whether it is out of date. */
  knows(personId: EntityId, subject: Subject): (Holding & { outdated: boolean }) | null {
    const h = this.latest(personId, subject);
    return h ? structuredClone({ ...h, outdated: h.version < this.currentVersion(subject) }) : null;
  }

  audience(subject: Subject): Holding[] {
    const people = [...new Set(this.holdings.filter(h => h.subject === subject).map(h => h.personId))];
    return structuredClone(people.map(p => this.latest(p, subject)!));
  }

  awareness(subject: Subject, locationId: LocationId): { present: number; aware: number; share: number } {
    const present = this.world.entities.getByLocation(locationId).filter(e => e.type === EntityType.HUMAN);
    const aware = present.filter(e => this.latest(e.id, subject)).length;
    return { present: present.length, aware, share: present.length ? aware / present.length : 0 };
  }

  /** Who told whom, from this person back to the source. */
  trace(personId: EntityId, subject: Subject): { personId: EntityId; via: Via; at: SimulationTime }[] {
    const out: { personId: EntityId; via: Via; at: SimulationTime }[] = [], seen = new Set<EntityId>();
    let h = this.first(personId, subject);
    while (h && !seen.has(h.personId)) {
      seen.add(h.personId);
      out.push({ personId: h.personId, via: h.via, at: h.learnedAt });
      h = h.fromId ? this.first(h.fromId, subject) : undefined;
    }
    return out;
  }

  isEmpty(): boolean { return !this.holdings.length && !this.subscriptions.length; }
  exportSnapshot(): DisseminationSnapshot {
    return structuredClone({ holdings: this.holdings, subscriptions: this.subscriptions, notices: this.notices, letters: this.letters });
  }
  restore(snapshot: unknown): void {
    const s = snapshot as DisseminationSnapshot;
    if (!s || !Array.isArray(s.holdings) || !Array.isArray(s.subscriptions) || !Array.isArray(s.notices) || !Array.isArray(s.letters)) throw new Error("Invalid dissemination snapshot.");
    const c = structuredClone(s);
    this.holdings = c.holdings; this.subscriptions = c.subscriptions; this.notices = c.notices; this.letters = c.letters;
    this.best.clear();
    for (const h of this.holdings) this.index(h);
  }

  // ---------------------------------------------------------------- the daily round
  private day(): JsonValue {
    const now = this.world.getTime(), before = this.holdings.length;
    const inst = this.world.institutions;
    // Seminars and journal issues, version by version.
    for (const pub of this.publications()) {
      const subject: Subject = `publication:${pub.id}`, venue = inst.getInstitution(pub.venueId)!;
      pub.history.forEach((step, i) => {
        const version = i + 1;
        if (now >= step.at + SEMINAR) for (const m of venue.members) this.learn(m, subject, "seminar", null, now, undefined, version);
        for (const s of this.subscriptions.filter(x => x.venueId === pub.venueId)) {
          if (now < Math.max(step.at, s.since) + CIRCULATION) continue;
          for (const m of inst.getInstitution(s.institutionId)?.members ?? []) this.learn(m, subject, "journal", null, now, undefined, version);
        }
      });
    }
    // Letters.
    this.letters = this.letters.map(l => {
      if (l.delivered || now < l.arrivesAt) return l;
      this.learn(l.toId, l.subject, "letter", l.fromId, now, undefined, l.version);
      return { ...l, delivered: true };
    });
    // Notices, read by whoever is there.
    for (const n of this.notices)
      for (const e of this.world.entities.getByLocation(n.locationId)) if (e.type === EntityType.HUMAN) this.learn(e.id, n.subject, "notice", null, now, undefined, n.version);
    // Conversation: only what people knew before today, and only publications.
    const social = this.world.optionalModule("social"), seed = this.world.random.getSeed(), dayNo = Math.floor(now / TIME.DAY);
    if (social) {
      const names = new Map<EntityId, string>(), name = (id: EntityId) => { let n = names.get(id); if (n === undefined) { n = this.name(id); names.set(id, n); } return n; };
      const networks = social.networks();
      const knownBefore = new Map<string, Holding>();
      for (const h of this.holdings) if (h.subject.startsWith("publication:") && h.learnedAt < now) {
        const key = `${h.personId}|${h.subject}`, prev = knownBefore.get(key);
        if (!prev || h.version > prev.version) knownBefore.set(key, h);
      }
      for (const h of [...knownBefore.values()].sort((a, b) => name(a.personId).localeCompare(name(b.personId)) || a.subject.localeCompare(b.subject))) {
        const place = this.world.entities.locationOf(h.personId);
        if (!place) continue;
        for (const tie of networks.get(h.personId) ?? []) {
          if (tie.closeness < CLOSE || this.world.entities.locationOf(tie.toId) !== place) continue;
          // Someone who already knows this version learns nothing new; the roll is the same either way.
          if ((this.latest(tie.toId, h.subject)?.version ?? 0) >= h.version) continue;
          const roll = hash(`${seed}:talk:${dayNo}:${h.subject}:${name(h.personId)}:${name(tie.toId)}`) % 100;
          if (roll < tie.closeness) this.learn(tie.toId, h.subject, "conversation", h.personId, now, h);
        }
      }
    }
    return { learned: this.holdings.length - before };
  }

  // ---------------------------------------------------------------- internals
  /** Record that someone learned a version; nothing if they already hold it or a later one. */
  private learn(personId: EntityId, subject: Subject, via: Via, fromId: EntityId | null, at: SimulationTime, carried?: Holding, version?: number): Holding | undefined {
    const v = carried?.version ?? version ?? this.currentVersion(subject), had = this.latest(personId, subject);
    if (had && had.version >= v) return had;
    const content = carried?.content ?? this.contentAt(subject, v);
    const h: Holding = { personId, subject, version: v, content, learnedAt: at, via, fromId };
    this.holdings.push(h);
    this.index(h);
    return h;
  }
  private contentAt(subject: Subject, version: number): Holding["content"] {
    if (subject.startsWith("finding:")) {
      const f = this.world.science.finding(subject.slice(8))!;
      return { verdict: f.analysis.verdict, claims: Object.fromEntries(f.analysis.hypotheses.map(h => [h.id, h.status])) };
    }
    const pub = this.publication(subject);
    // Claims as they stood at that version: a later correction keeps the previous claims in its step.
    let claims = pub.claims;
    for (let i = pub.history.length - 1; i >= version; i--) claims = pub.history[i]!.previousClaims ?? claims;
    const status: Publication["status"] = version === 1 ? "published" : /Corrected/.test(pub.history[version - 1]!.change) ? "corrected" : "contested";
    return { claims, status };
  }
  private currentVersion(subject: Subject): number {
    return subject.startsWith("finding:") ? 1 : this.publication(subject).history.length;
  }
  /** The latest version each person holds of each subject, kept as holdings are added (II.10.5). */
  private best = new Map<string, Holding>();
  private index(h: Holding): void {
    const key = `${h.personId}|${h.subject}`, prev = this.best.get(key);
    if (!prev || h.version > prev.version) this.best.set(key, h);
  }
  private latest(personId: EntityId, subject: Subject): Holding | undefined { return this.best.get(`${personId}|${subject}`); }
  private first(personId: EntityId, subject: Subject): Holding | undefined {
    return this.holdings.find(h => h.personId === personId && h.subject === subject);
  }
  private held(personId: EntityId, subject: Subject): Holding {
    const h = this.latest(personId, subject);
    if (!h) throw new Error("They do not know that.");
    return h;
  }
  private publication(subject: Subject): Publication {
    const p = this.world.institutions.getPublication(subject.slice(12));
    if (!subject.startsWith("publication:") || !p) throw new Error("Unknown publication.");
    return p;
  }
  private publications(): Publication[] {
    const ids = new Set(this.holdings.filter(h => h.subject.startsWith("publication:")).map(h => h.subject.slice(12)));
    return [...ids].sort().map(id => this.world.institutions.getPublication(id)!).filter(Boolean);
  }
  private person(id: EntityId) {
    const e = this.world.entities.get(id);
    if (e?.type !== EntityType.HUMAN) throw new Error("Only people pass on knowledge.");
    return e;
  }
  private name(id: EntityId): string { return this.world.entities.nameOf(id) ?? ""; }
  private schedule(): void {
    if (this.world.events.getPending().some(x => x.type === TICK)) return;
    const d = this.world.getCurrentDate(), into = d.getUTCHours() * TIME.HOUR + d.getUTCMinutes() * TIME.MINUTE + d.getUTCSeconds();
    this.world.events.schedule({ type: TICK, kind: "recurring", dueAt: this.world.getTime() + TIME.DAY - into, repeatEvery: TIME.DAY, entityIds: [] });
  }
}
