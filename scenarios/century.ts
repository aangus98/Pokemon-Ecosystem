/**
 * Phase II.10.5 — a century of a small coastal province, for long-term stress testing.
 *
 * Everything here is synthetic and original: the place, the people and the study. The
 * world is founded on 1 April 2027 with three settlements, two markets on a road, a
 * council, a bank, and a field station with its research institute. Its founder publishes
 * the station's first study through ordinary peer review and is the player character.
 *
 * A yearly "society" step stands in for the choices people would make. It is deterministic:
 * people are ordered by birth and register slot, never by random identifiers.
 * - Two or three settlers arrive each year.
 * - Unpartnered adults of 20 to 45 pair up if they are not close kin.
 * - Every adult has a wallet and earns a worker's year of wages from what Gullhaven's
 *   employers have paid in wages.
 * - Adults pay a tenth of their savings to the council as a levy, and the council
 *   grants most of its treasury to the station.
 * - The station funds research, up to 2,000 a year, in marine work, agriculture and
 *   engineering by turns.
 * - Organizations confirm acting leaders and fill empty offices.
 * - Institutes without a living director pass to the station's leader.
 * - People of 60 and over make wills in favour of their partner and children; their
 *   wills name their child as the next director of any institute they lead.
 * - When the player character has died and probate is done, play continues as their
 *   eldest living adult descendant.
 *
 * The simulation itself does the rest: births, deaths, estates, succession, markets,
 * weather, floods, settlement growth, enterprises, institutional stability, research
 * and the spread of technology. `CenturyRun` advances a year at a time and reports what
 * it cost and what the world looks like, and `auditWorld` checks the world's coherence. */
import { createHash } from "node:crypto";

import { EntityStatus, EntityType } from "../engine/types.js";
import type { EntityId, SimulationTime } from "../engine/types.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { auditWorld } from "../engine/world-audit.js";
import { WorldState } from "../saves/worldstate.js";

export const CENTURY_START = "2027-04-01T09:00:00Z";
const FAMILY_NAMES = ["Tolle", "Brask", "Quayle", "Merrow", "Fenn", "Ostry", "Calder", "Wick", "Harl", "Sedge", "Varne", "Lusk", "Pryor", "Dunlin", "Garth", "Ember"];
const GIVEN = ["Maren", "Tobin", "Ilse", "Corran", "Edda", "Rowan", "Signe", "Hollis", "Petra", "Anse", "Liesl", "Brann", "Odra", "Kestrel", "Solveig", "Jory"];
const HYPOTHESES = [
  { id: "raises", statement: "Spring tides raise the count of shore crabs on the flats.", predicts: "higher" as const },
  { id: "lowers", statement: "Spring tides lower the count of shore crabs on the flats.", predicts: "lower" as const },
  { id: "no-effect", statement: "The tide makes no meaningful difference.", predicts: "none" as const }
];

export interface CenturyWorld {
  readonly world: WorldState;
  readonly places: { readonly province: EntityId; readonly port: EntityId; readonly moor: EntityId; readonly fen: EntityId };
  readonly founderId: EntityId;
  readonly foundingStudy: string;
}

/** Found the province. Deterministic in everything but the world's own random identity. */
export function foundCentury(seed: string | number = "century"): CenturyWorld {
  const world = new WorldState({ name: "Saltmarsh century", startDate: CENTURY_START, seed });
  const place = (name: string, parent?: EntityId) => world.entities.create({ name, type: EntityType.LOCATION, currentTime: 0, ...(parent && { locationId: parent }) }).id;
  const province = place("Saltmarsh Reach"), port = place("Gullhaven", province), moor = place("Reedmoor", province), fen = place("Fenwick", province);
  world.regions.register({ id: "saltmarsh", rootId: province, climate: "temperate-maritime" });

  const people: EntityId[] = [];
  const person = (given: string, family: string, born: string, bears: boolean) => {
    const id = world.entities.create({ name: `${given} ${family}`, type: EntityType.HUMAN, currentTime: 0, locationId: port }).id;
    world.families.recordPerson(id, { born, canBearChildren: bears, familyName: family });
    world.economy.openWallet(id, 600);
    people.push(id);
    return id;
  };
  // Six founding couples and four elders who serve as reviewers, editor and councillor.
  for (let i = 0; i < 6; i++) {
    const a = person(GIVEN[2 * i]!, FAMILY_NAMES[2 * i]!, `${1993 + i}-0${1 + i}-1${i}`, true);
    const b = person(GIVEN[2 * i + 1]!, FAMILY_NAMES[2 * i + 1]!, `${1991 + i}-1${i % 3}-0${2 + i}`, false);
    world.families.partner(a, b, { familyName: FAMILY_NAMES[2 * i]! });
  }
  const [founder, deputy] = [people[0]!, people[3]!];
  const elder = (given: string, family: string, born: string) => person(given, family, born, false);
  const reviewerA = elder("Agathe", "Lusk", "1968-02-14"), reviewerB = elder("Bertil", "Pryor", "1971-06-30");
  const editor = elder("Clemence", "Dunlin", "1965-09-09"), reeve = elder("Dorran", "Garth", "1962-11-11");
  world.setPlayer(founder);

  // Institutions.
  const o = world.organizations;
  o.found({ id: "council", name: "Saltmarsh Council", kind: "government", seatId: port, jurisdictionId: province, leaderId: reeve, leaderTitle: "Reeve",
    offices: [{ title: "Deputy Reeve", powers: ["appoint", "spend"] }, { title: "Councillor", powers: ["appoint"] }], succession: ["Deputy Reeve", "Councillor"] });
  o.found({ id: "station", name: "Gullhaven Field Station", kind: "research-station", seatId: port, parentId: "council", leaderId: founder, leaderTitle: "Director",
    offices: [{ title: "Deputy Director", powers: ["appoint", "hire", "spend", "set-goals"] }], succession: ["Deputy Director"] });
  o.appoint("station", "Deputy Director", deputy, founder);
  o.found({ id: "bank", name: "Gullhaven Savings", kind: "company", seatId: port, parentId: "council", leaderId: people[5]!, leaderTitle: "Manager",
    offices: [{ title: "Clerk", powers: ["spend"] }], succession: ["Clerk"] });
  for (const p of people) o.deposit("council", p, 50, "Founding subscription");
  o.deposit("station", founder, 400, "Founding gift");
  world.finance.openBank("bank", 0.02, people[5]!);
  for (const p of people.slice(0, 12)) world.finance.deposit("bank", p, 100);

  // Economy: a port with a fishery and a farm, a moorland village of farms, on one road.
  const m = world.markets;
  m.openMarket({ id: "gullhaven", placeId: port, residents: 1_200, labourForce: 130, wage: 10, stock: { grain: 3_000, fish: 600, produce: 800 } });
  m.addProducer({ id: "gull-fishery", marketId: "gullhaven", name: "Gullhaven Fishery", kind: "fishery", good: "fish", capacityPerDay: 240, workersNeeded: 30, capital: 40_000 });
  m.addProducer({ id: "gull-farm", marketId: "gullhaven", name: "Gullhaven Farm", kind: "farm", good: "grain", capacityPerDay: 520, workersNeeded: 40, capital: 40_000 });
  m.addProducer({ id: "gull-gardens", marketId: "gullhaven", name: "Gullhaven Gardens", kind: "farm", good: "produce", capacityPerDay: 460, workersNeeded: 30, capital: 30_000 });
  m.openMarket({ id: "reedmoor", placeId: moor, residents: 400, labourForce: 44, wage: 10, stock: { grain: 1_000, produce: 400 } });
  m.addProducer({ id: "moor-farm", marketId: "reedmoor", name: "Reedmoor Farm", kind: "farm", good: "grain", capacityPerDay: 260, workersNeeded: 20, capital: 20_000 });
  m.addProducer({ id: "moor-gardens", marketId: "reedmoor", name: "Reedmoor Gardens", kind: "farm", good: "produce", capacityPerDay: 160, workersNeeded: 12, capital: 10_000 });
  m.connect({ id: "moor-road", name: "Moor road", a: "gullhaven", b: "reedmoor", days: 1, capacityPerDay: 200, costPerUnit: 1 });
  const d = world.development;
  d.settle(port, { population: 1_200, homes: 440, marketId: "gullhaven" });
  d.settle(moor, { population: 400, homes: 150, marketId: "reedmoor" });
  d.settle(fen, { population: 90, homes: 35 });

  // The station's institute and its founding study, published through peer review.
  for (const r of [reviewerA, reviewerB]) world.education.background(r, "research-design", { practiceHours: 1500, studyHours: 750, note: "Senior scientist (synthetic founder record)." });
  world.institutions.register({ id: "gullhaven-institute", name: "Gullhaven Institute of the Flats", directorId: founder, payerId: founder,
    members: [deputy, people[1]!, people[2]!], ethicsBoard: [reviewerA, people[4]!], editors: [editor] });
  const study = "tide-crabs";
  world.science.plan({ id: study, investigatorId: founder, question: "Do spring tides change shore crab counts?", measure: "Crabs seen in a 10-minute scan",
    control: "neap", treatment: "spring", design: "controlled", sampling: "random", perGroup: 6, margin: 2, hypotheses: HYPOTHESES, team: [deputy] });
  world.institutions.affiliate(study, "gullhaven-institute", founder, { involvesPokemon: false });
  for (let i = 0; i < 12; i++) {
    const unit = `${study}-${i}`, group = world.science.assign(study, unit);
    world.science.record(study, { observerId: founder, unitId: unit, group, value: 12 + (group === "spring" ? 6 : 0) + (i % 3) });
  }
  const finding = world.science.conclude(study, founder);
  const ms = world.institutions.submit({ studyId: study, venueId: "gullhaven-institute", authors: [founder, deputy], claims: { raises: "supported", "no-effect": "contradicted" }, limitations: [...finding.analysis.limitations] });
  world.institutions.assignReviewers(ms.id, editor, [reviewerA, reviewerB]);
  world.institutions.review(ms.id, reviewerA); world.institutions.review(ms.id, reviewerB);
  const published = world.institutions.decideManuscript(ms.id, editor) as { status: string };
  if (published.status !== "published") throw new Error(`The founding study was not published (${published.status}).`);
  d.assignField(study, "marine");
  return { world, places: { province, port, moor, fen }, founderId: founder, foundingStudy: study };
}

export interface YearReport {
  readonly year: number;
  readonly date: string;
  readonly people: { readonly living: number; readonly deceased: number; readonly born: number; readonly died: number; readonly settlers: number; readonly generations: number };
  readonly player: string;
  readonly leaders: Readonly<Record<string, string>>;
  readonly organizations: { readonly active: number; readonly dissolved: number };
  readonly settlements: Readonly<Record<string, number>>;
  readonly technologies: readonly string[];
  readonly money: { readonly issued: number; readonly transactions: number; readonly closedYears: number };
  readonly events: { readonly recorded: number; readonly routine: number; readonly history: number };
  /** Size of the saved world in characters, overall and by section. */
  readonly storage: { readonly total: number; readonly sections: Readonly<Record<string, number>> };
  readonly issues: readonly string[];
  /** SHA-256 of the saved world: equal digests mean identical worlds. */
  readonly digest: string;
}

/** Runs the province a year at a time. Wall-clock cost is kept apart from the deterministic
 * report, and only measured with a stopwatch the caller supplies: the simulation never reads the clock. */
export class CenturyRun {
  readonly sim: SimulationCoordinator;
  readonly reports: YearReport[] = [];
  readonly wallMs: number[] = [];

  constructor(readonly world: WorldState, private readonly stopwatch?: () => number) { this.sim = new SimulationCoordinator(world); }

  static found(seed?: string | number, stopwatch?: () => number): CenturyRun { return new CenturyRun(foundCentury(seed).world, stopwatch); }

  /** Run whole years, returning their reports. */
  run(years: number, onYear?: (r: YearReport) => void): YearReport[] {
    const out: YearReport[] = [];
    for (let i = 0; i < years; i++) { const r = this.year(); out.push(r); onYear?.(r); }
    return out;
  }

  year(): YearReport {
    const started = this.stopwatch?.() ?? 0, w = this.world, f = w.families;
    const before = new Set(f.exportSnapshot().people.map(p => p.id)), deadBefore = new Set(f.exportSnapshot().people.filter(p => p.diedAt !== null).map(p => p.id));
    const settlers = this.society();
    let recorded = 0, routine = 0;
    const target = this.sim.world.timekeeping.plan({ kind: "span", unit: "year" }).target;
    while (w.getTime() < target) {
      const e = this.sim.advance({ kind: "until", date: new Date(w.getCurrentDate().getTime() + (target - w.getTime()) * 1000).toISOString() });
      recorded += e.recorded; routine += e.routine;
      if (e.stopped === "decision") this.sim.acknowledgeEvent(e.event!.id);
      else if (e.stopped === "failure") throw new Error(`Year ${this.reports.length + 1} stopped: ${e.event?.type} failed.`);
    }
    this.continuePlay();
    const people = f.exportSnapshot().people;
    const living = people.filter(p => p.diedAt === null), snap = w.exportSnapshot() as unknown as Record<string, unknown>, json = JSON.stringify(snap);
    const sections = Object.fromEntries(Object.entries(snap).map(([k, v]) => [k, JSON.stringify(v ?? null).length] as const).filter(([, n]) => n > 2).sort(([a], [b]) => a.localeCompare(b)));
    const orgs = w.organizations.list(), audit = w.accounting.audit();
    const report: YearReport = {
      year: this.reports.length + 1,
      date: w.getCurrentDate().toISOString().slice(0, 10),
      people: { living: living.length, deceased: people.length - living.length, born: people.filter(p => !before.has(p.id)).length - settlers,
        died: people.filter(p => p.diedAt !== null && !deadBefore.has(p.id)).length, settlers, generations: generations(w) },
      player: w.entities.get(w.getPlayerId()!)!.name,
      leaders: Object.fromEntries(orgs.filter(o => o.status === "active").map(o => { const l = w.organizations.leader(o.id); return [o.id, l.personId ? `${w.entities.get(l.personId)!.name}${l.acting ? " (acting)" : ""}` : "vacant"]; })),
      organizations: { active: orgs.filter(o => o.status === "active").length, dissolved: orgs.filter(o => o.status !== "active").length },
      settlements: Object.fromEntries([...w.development.exportSnapshot().settlements].map(s => [s.name, s.population])),
      technologies: w.development.discovered().map(t => t.technologyId),
      money: { issued: audit.issued, transactions: audit.transactions, closedYears: w.accounting.closedYears().length },
      events: { recorded, routine, history: w.events.historyLength() },
      storage: { total: json.length, sections },
      issues: auditWorld(w).issues,
      digest: createHash("sha256").update(json).digest("hex")
    };
    this.reports.push(report);
    if (this.stopwatch) this.wallMs.push(Math.round(this.stopwatch() - started));
    return report;
  }

  /** The year's human choices, made at its start. */
  private society(): number {
    const w = this.world, f = w.families, o = w.organizations, now = w.getTime(), year = w.getCurrentDate().getUTCFullYear();
    const ordered = () => f.exportSnapshot().people.filter(p => p.diedAt === null && w.entities.get(p.id)?.type === EntityType.HUMAN).sort((a, b) => a.bornAt - b.bornAt || a.slot - b.slot);
    const port = w.organizations.get("council")!.seatId;

    // Settlers arrive: two, or three in years divisible by three.
    const arriving = year % 3 === 0 ? 3 : 2;
    for (let i = 0; i < arriving; i++) {
      const n = f.exportSnapshot().counters.person, given = GIVEN[(n * 7 + i) % GIVEN.length]!, family = FAMILY_NAMES[(n * 5 + year) % FAMILY_NAMES.length]!;
      const id = w.entities.create({ name: `${given} ${family}`, type: EntityType.HUMAN, currentTime: now, locationId: port }).id;
      const born = new Date(w.getCurrentDate().getTime() - (21 + (n % 9)) * 365.25 * 86_400_000).toISOString().slice(0, 10);
      f.recordPerson(id, { born, canBearChildren: n % 2 === 0, familyName: family });
    }

    // Every adult has a wallet and earns a worker's year of wages (250 days at Gullhaven's going wage),
    // drawn from the wages Gullhaven's employers have paid, while they last.
    const adults = ordered().filter(p => f.ageOf(p.id) >= 18);
    const wallets = new Set(w.economy.exportSnapshot().wallets.map(x => x.actorId));
    for (const p of adults) if (!wallets.has(p.id)) w.economy.openWallet(p.id, 0);
    const each = Math.round(250 * w.markets.market("gullhaven").wage);
    for (const p of adults) {
      if (w.accounting.balance("world:labour:gullhaven") < each) break;
      w.economy.credit(p.id, each, { counterparty: "world:labour:gullhaven", memo: "A year's wages at Gullhaven", cause: "wages" });
    }

    // Pairing: unpartnered adults of 20 to 45, in birth order, with the next who is not close kin.
    const partnered = new Set(f.exportSnapshot().partnerships.filter(p => p.endedAt === null).flatMap(p => p.partners));
    const single = adults.filter(p => !partnered.has(p.id) && f.ageOf(p.id) >= 20 && f.ageOf(p.id) <= 45);
    while (single.length > 1) {
      const a = single.shift()!, j = single.findIndex(b => !f.closeKin(a.id, b.id) && (a.canBearChildren || b.canBearChildren));
      if (j < 0) continue;
      const b = single.splice(j, 1)[0]!;
      f.partner(a.id, b.id, { familyName: (a.canBearChildren ? a : b).familyName ?? undefined });
    }

    // Levies, the council's grant to the station, and the station's research programme.
    for (const p of adults) { const levy = Math.floor(w.economy.getWallet(p.id).balance / 10); if (levy >= 10) o.deposit("council", p.id, levy, "Annual levy (a tenth of savings)"); }
    const reeve = o.leader("council").personId, director = o.leader("station").personId;
    const council = o.get("council")!, grant = Math.floor(council.treasury * 0.6);
    if (reeve && grant > 0) o.transfer("council", "station", grant, "Annual grant to the field station", reeve);
    const station = o.get("station")!;
    const field = (["marine", "agriculture", "engineering"] as const)[year % 3]!;
    if (director && station.treasury >= 300) w.development.fund({ orgId: "station", field, amount: Math.min(2_000, Math.floor(station.treasury * 0.8 / 100) * 100), by: director });

    // Leadership: acting leaders are confirmed, and empty offices filled, preferring adults of 30 to 50,
    // eldest first. A member organization left with no leader has one appointed by its parent's leader.
    const candidate = (busy: Set<string>) => adults.find(p => !busy.has(p.id) && f.ageOf(p.id) >= 30 && f.ageOf(p.id) <= 50)
      ?? adults.find(p => !busy.has(p.id) && f.ageOf(p.id) >= 25 && f.ageOf(p.id) < 65);
    for (const org of o.list().filter(x => x.status === "active").sort((a, b) => (a.parentId ? 1 : 0) - (b.parentId ? 1 : 0) || a.id.localeCompare(b.id))) {
      let lead = o.leader(org.id);
      const busy = () => new Set(o.get(org.id)!.offices.map(x => x.holderId).filter((x): x is string => !!x));
      if (!lead.personId && org.parentId) {
        const by = o.leader(org.parentId).personId, pick = candidate(busy());
        if (by && pick) { o.appoint(org.id, org.leaderTitle, pick.id, by); lead = o.leader(org.id); }
      }
      if (!lead.personId) continue;
      if (lead.acting) o.appoint(org.id, org.leaderTitle, lead.personId, lead.personId);
      for (const office of o.get(org.id)!.offices.filter(x => !x.holderId)) {
        const pick = candidate(busy());
        if (pick) o.appoint(org.id, office.title, pick.id, lead.personId);
      }
    }
    // Institutes without a living director pass to the station's leader.
    const head = o.leader("station").personId;
    for (const id of w.institutions.institutionIds()) {
      const inst = w.institutions.recordOf(id).institution;
      if (head && w.entities.get(inst.directorId)?.status !== EntityStatus.ACTIVE && inst.directorId !== head)
        w.institutions.handOver(id, head, { authority: "Gullhaven Field Station", reason: "The director has died; the station's director takes the institute on." });
    }

    // Wills at 60: half to a living partner, the rest shared by the living children; an institute to the eldest adult child.
    for (const p of adults.filter(x => f.ageOf(x.id) >= 60 && !w.inheritance.will(x.id))) {
      const kids = f.childrenOf(p.id).filter(c => w.entities.get(c)?.status === EntityStatus.ACTIVE);
      const partner = f.exportSnapshot().partnerships.find(x => x.endedAt === null && x.partners.includes(p.id))?.partners.find(x => x !== p.id);
      if (!kids.length) continue;
      const share = Math.floor((partner ? 0.5 : 1) / kids.length * 1e6) / 1e6, rest = Math.round((1 - share * kids.length) * 1e6) / 1e6;
      const heirs = [...kids.map(c => ({ heir: `person:${c}`, share })), ...(partner ? [{ heir: `person:${partner}`, share: rest }] : [])];
      if (!partner) heirs[0] = { ...heirs[0]!, share: Math.round((heirs[0]!.share + rest) * 1e6) / 1e6 };
      const eldest = kids.filter(c => f.ageOf(c) >= 18).sort((a, b) => f.ageOf(b) - f.ageOf(a))[0];
      const led = w.institutions.institutionIds().filter(i => w.institutions.recordOf(i).institution.directorId === p.id);
      w.inheritance.makeWill(p.id, { heirs, ...(eldest && led.length && { successors: Object.fromEntries(led.map(i => [i, eldest])) }) });
    }
    return arriving;
  }

  /** When the player character's story is over, continue as the eldest living adult descendant. */
  private continuePlay(): void {
    const next = this.world.inheritance.successorsForPlay().sort((a, b) => b.age - a.age)[0];
    if (next) this.world.inheritance.continueAs(next.personId);
  }
}

export interface GateCheck { readonly check: string; readonly ok: boolean; readonly detail: string }

/**
 * The Phase II.10 exit gate, checked on a province that has run its course: a descendant
 * inherits a documented legacy; institutions outlive their founders; and the world's dates,
 * identities, accounts and archives are coherent. `reports` are the run's yearly reports.
 */
export function checkExitGate(world: WorldState, reports: readonly YearReport[]): GateCheck[] {
  const out: GateCheck[] = [], add = (check: string, ok: boolean, detail: string) => out.push({ check, ok, detail });
  const f = world.families, inh = world.inheritance, o = world.organizations, inst = world.institutions;
  const institute = inst.recordOf("gullhaven-institute"), founder = institute.directors[0]!.personId, founderName = world.entities.get(founder)?.name ?? "?";
  const descendants = new Set(f.descendants(founder));

  // A descendant inherits a documented legacy.
  const legacy = inh.legacyHistory(founder).find(l => l.occasion === "death");
  add("The founder's legacy is documented", !!legacy && legacy.publications.length > 0 && legacy.founded.length + legacy.institutions.length > 0,
    legacy ? `${founderName}: born ${legacy.born}, died ${legacy.died}; ${legacy.publications.length} publication(s), ${legacy.children.length} child(ren); continued by ${legacy.continuedBy ?? "nobody"}.` : `${founderName} has no legacy recorded at death.`);
  const gifts = inh.exportSnapshot().inheritances.filter(i => i.from === founder && descendants.has(i.heir.replace(/^person:/, "")));
  add("A descendant inherited from the founder", gifts.length > 0, gifts.map(g => `${world.entities.get(g.heir.slice(7))?.name}: ${g.what}`).slice(0, 4).join("; ") || "nothing passed to a descendant");
  const continued = inh.continuationsLog();
  add("Play continued as a descendant", continued.length > 0 && continued[0]!.from === founder && descendants.has(continued[0]!.to),
    continued.map(c => `${world.entities.get(c.from)?.name} → ${world.entities.get(c.to)?.name} (${c.relation})`).join("; ") || "no continuation");

  // Institutions outlive their founders.
  const station = o.get("station")!, council = o.get("council")!, head = o.leader("station").personId;
  add("The founder has died", world.entities.get(founder)?.status === EntityStatus.DECEASED, `${founderName} is ${world.entities.get(founder)?.status}.`);
  add("The field station outlives its founder", station.status === "active" && !!head && head !== founder && world.entities.get(head)?.status === EntityStatus.ACTIVE,
    `${station.name} is ${station.status}, led by ${head ? world.entities.get(head)!.name : "nobody"}; ${station.history.length} entries of history from "${station.history[0]!.event}"`);
  add("The council outlives its founding Reeve", council.status === "active" && !!o.leader("council").personId, `${council.name}: ${council.history.length} entries of history.`);
  add("The institute passed to new directors with its founding research", institute.directors.length >= 2 && institute.publications.some(p => p.studyId === "tide-crabs") && !!world.science.study("tide-crabs"),
    `${institute.institution.name}: directors ${institute.directors.map(d => world.entities.get(d.personId)?.name).join(" → ")}; founding study "${world.science.study("tide-crabs")?.versions.at(-1)?.question}" (${world.science.study("tide-crabs")?.status}).`);

  // Coherent dates, identities, accounts and archives.
  const years = reports.length, expected = new Date(Date.UTC(2027 + years, 3, 1)).toISOString().slice(0, 10);
  add("Dates run year by year to the end", reports.every((r, i) => r.date === new Date(Date.UTC(2028 + i, 3, 1)).toISOString().slice(0, 10)) && world.getCurrentDate().toISOString().slice(0, 10) === expected,
    `${years} years, ending ${world.getCurrentDate().toISOString().slice(0, 10)}.`);
  const audit = auditWorld(world), troubled = reports.filter(r => r.issues.length);
  add("Every yearly audit is clean", !troubled.length && !audit.issues.length, troubled.length ? `Year ${troubled[0]!.year}: ${troubled[0]!.issues[0]}` : `${Object.entries(audit.checked).map(([k, n]) => `${n} ${k}`).join(", ")} checked.`);
  const books = world.accounting.audit(), closed = world.accounting.closedYears();
  add("The accounts balance and reconcile across closed years", books.balanced && books.reconciles && closed.length === Math.max(0, years - 2) && closed[0]?.year === 2027,
    `${books.transactions} transactions; ${closed.length} closed years from ${closed[0]?.year ?? "-"} to ${closed.at(-1)?.year ?? "-"}.`);
  const chronicle = world.development.chronicle({});
  add("The chronicle spans the century", chronicle.length > 0 && chronicle.at(-1)!.at - chronicle[0]!.at >= (years - 2) * 365 * 86_400,
    `${chronicle.length} entries from ${chronicle[0] ? new Date(Date.parse(CENTURY_START) + chronicle[0].at * 1000).getUTCFullYear() : "-"} to ${chronicle.at(-1) ? new Date(Date.parse(CENTURY_START) + chronicle.at(-1)!.at * 1000).getUTCFullYear() : "-"}.`);
  add("Families reach new generations", (reports.at(-1)?.people.generations ?? 0) >= 4, `${reports.at(-1)?.people.generations} generations; ${reports.at(-1)?.people.living} living, ${reports.at(-1)?.people.deceased} remembered.`);
  return out;
}

/** The longest line of descent among recorded people, counting the founders as generation 1. */
function generations(w: WorldState): number {
  const parents = w.families.exportSnapshot().parents, memo = new Map<string, number>();
  const depth = (id: string): number => {
    const known = memo.get(id);
    if (known !== undefined) return known;
    const ps = parents[id] ?? [], d = ps.length ? 1 + Math.max(...ps.map(depth)) : 1;
    memo.set(id, d);
    return d;
  };
  return Math.max(0, ...w.families.exportSnapshot().people.map(p => depth(p.id)));
}

export type { SimulationTime };
