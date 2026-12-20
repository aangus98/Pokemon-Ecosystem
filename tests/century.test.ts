import assert from "node:assert/strict";
import { test } from "node:test";

import { TIME } from "../engine/clock.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityStatus, EntityType } from "../engine/types.js";
import { auditWorld } from "../engine/world-audit.js";
import { CenturyRun, foundCentury } from "../scenarios/century.js";
import { WorldState } from "../saves/worldstate.js";
import type { WorldSnapshot } from "../saves/worldstate.js";

const reload = (w: WorldState) => WorldState.fromSnapshot(JSON.parse(w.toJSON()) as WorldSnapshot);

test("the books close old years into summaries; balances, statements and audits carry on across them", () => {
  const world = new WorldState({ name: "Ledgers", startDate: "2027-04-01T09:00:00Z", seed: 3 });
  const shop = world.entities.create({ name: "Harbour Chandler", type: EntityType.LOCATION, currentTime: 0 }).id;
  const ada = world.entities.create({ name: "Ada Quill", type: EntityType.HUMAN, currentTime: 0, locationId: shop }).id;
  const sim = new SimulationCoordinator(world);
  world.economy.openWallet(ada, 1_000);
  const first = world.accounting.transactions()[0]!.id;
  for (let month = 1; month <= 50; month++) {
    sim.advance({ kind: "span", unit: "month" });
    world.economy.credit(ada, 30, { counterparty: "world:transport", memo: `Pay for month ${month}`, cause: "wages" });
    world.economy.debit(ada, 20, { counterparty: "world:transport", memo: `Rent for month ${month}`, cause: "rent" });
  }
  assert.equal(world.getCurrentDate().toISOString().slice(0, 10), "2031-06-01");
  const closed = world.accounting.closedYears();
  assert.deepEqual(closed.map(c => c.year), [2027, 2028], "the current year and the two before it are kept in full");
  assert.equal(closed[0]!.firstId, first);
  assert.deepEqual(closed[1]!.causes, { wages: { transactions: 12, amount: 360 }, rent: { transactions: 12, amount: 240 } });
  assert.equal(closed[1]!.net[`person:${ada}`], 120);
  assert.equal(world.accounting.balance(`person:${ada}`), 1_000 + 50 * 10);
  assert.equal(world.economy.getWallet(ada).balance, 1_500);
  const audit = world.accounting.audit();
  assert.ok(audit.balanced && audit.reconciles);
  assert.equal(audit.transactions, 1 + 100, "closed transactions still count");
  assert.ok(world.accounting.transactions().every(t => new Date(Date.UTC(2027, 3, 1, 9) + t.at * 1000).getUTCFullYear() >= 2029));

  const whole = world.accounting.statement(`person:${ada}`);
  assert.equal(whole.opening, 0);
  assert.deepEqual(whole.lines.slice(0, 2).map(l => [l.transactionId, l.memo, l.amount]), [["closed:2027", "Closed year 2027: 17 transactions summarised", 1_080], ["closed:2028", "Closed year 2028: 24 transactions summarised", 120]]);
  assert.equal(whole.closing, 1_500);
  const recent = world.accounting.statement(`person:${ada}`, { from: (Date.UTC(2030, 0, 1) - Date.UTC(2027, 3, 1, 9)) / 1000 });
  assert.equal(recent.opening, 1_000 + 32 * 10, "opening balance at 1 January 2030 counts the closed years");
  assert.throws(() => world.accounting.reverse(first, "A mistake"), /in 2027, whose books are closed/);

  const copy = reload(world);
  assert.deepEqual(copy.accounting.exportSnapshot(), world.accounting.exportSnapshot());
  assert.equal(copy.accounting.balance(`person:${ada}`), 1_500);
  copy.economy.credit(ada, 5, { counterparty: "world:transport", memo: "After reload", cause: "wages" });
  world.economy.credit(ada, 5, { counterparty: "world:transport", memo: "After reload", cause: "wages" });
  assert.deepEqual(copy.accounting.exportSnapshot(), world.accounting.exportSnapshot(), "numbering and balances continue identically");
  const broken = JSON.parse(world.toJSON()) as WorldSnapshot;
  delete (broken.accounting as { opening?: unknown }).opening;
  assert.throws(() => WorldState.fromSnapshot(broken), /without opening balances/);
});

test("organization ledgers carry old years forward, and the longest-serving officer steps up when the succession runs out", () => {
  const world = new WorldState({ name: "Guild", startDate: "2027-04-01T09:00:00Z", seed: 5 });
  const hall = world.entities.create({ name: "Rope Hall", type: EntityType.LOCATION, currentTime: 0 }).id;
  const person = (name: string, born: string) => { const id = world.entities.create({ name, type: EntityType.HUMAN, currentTime: 0, locationId: hall }).id; world.families.recordPerson(id, { born }); world.economy.openWallet(id, 5_000); return id; };
  const master = person("Master Holt", "1990-01-01"), warden = person("Warden Ilse", "1995-01-01"), clerk = person("Clerk Bram", "1996-01-01");
  const o = world.organizations, sim = new SimulationCoordinator(world);
  o.found({ id: "guild", name: "Ropemakers' Guild", kind: "guild", seatId: hall, leaderId: master, leaderTitle: "Master",
    offices: [{ title: "Warden", powers: ["appoint"] }, { title: "Clerk", powers: ["spend"] }], succession: ["Warden"] });
  o.appoint("guild", "Clerk", clerk, master);
  sim.advance({ kind: "span", unit: "day" });
  o.appoint("guild", "Warden", warden, master);
  for (let i = 0; i < 48; i++) { o.deposit("guild", master, 10, `Dues ${i + 1}`); sim.advance({ kind: "span", unit: "month" }); }
  o.deposit("guild", master, 10, "Dues 49");
  const g = o.get("guild")!;
  assert.equal(g.treasury, 490);
  assert.equal(g.ledger[0]!.counterparty, "carried-forward");
  assert.match(g.ledger[0]!.memo, /^Balance carried forward from 21 entries up to the end of 2028$/);
  assert.ok(o.reconcile("guild").balanced, "the ledger still sums to the treasury");
  assert.ok(world.accounting.audit().reconciles);

  // Master and Warden are gone; nobody else is in the succession, so the Clerk, longest in office, steps up.
  o.vacate("guild", "Warden", warden);
  world.entities.update(master, { status: EntityStatus.DECEASED }, world.getTime());
  sim.advance({ kind: "span", unit: "day" });
  assert.deepEqual(o.leader("guild"), { personId: clerk, acting: true });
  assert.ok(o.get("guild")!.history.some(h => h.event === "Clerk Bram steps up from Clerk as acting Master."));
});

test("entities created during play get identifiers derived from the world, so a replay names them identically", () => {
  const base = new WorldState({ name: "Names", startDate: "2027-04-01T09:00:00Z", seed: 9 }).exportSnapshot();
  const a = WorldState.fromSnapshot(structuredClone(base)), b = WorldState.fromSnapshot(structuredClone(base));
  const made = (w: WorldState) => [w.entities.create({ name: "Kelp Bed", type: EntityType.LOCATION, currentTime: 0 }).id, w.entities.create({ name: "Wren", type: EntityType.HUMAN, currentTime: 0 }).id];
  const [ia, ib] = [made(a), made(b)];
  assert.deepEqual(ia, ib);
  assert.match(ia[0]!, /^location-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  const other = new WorldState({ name: "Names", startDate: "2027-04-01T09:00:00Z", seed: 9 });
  assert.notDeepEqual(made(other), ia, "another world, with its own identity, names its entities differently");
});

test("the world audit reports incoherent dates, identities, accounts and archives", () => {
  const { world } = foundCentury("audit");
  assert.deepEqual(auditWorld(world).issues, []);
  const snap = JSON.parse(world.toJSON()) as WorldSnapshot;
  const people = [...snap.families!.people].sort((a, b) => a.bornAt - b.bornAt), [eldest, child] = [people[0]!, people.at(-1)!];
  snap.families!.parents[eldest.id] = [child.id];
  const office = snap.organizations!.organizations[0]!.offices[0]!;
  snap.entities = snap.entities.map(e => e.id === office.holderId ? { ...e, status: EntityStatus.DECEASED } : e);
  (snap.organizations!.organizations[1] as { treasury: number }).treasury += 7;
  const issues = auditWorld(WorldState.fromSnapshot(snap)).issues;
  assert.ok(issues.some(i => / was not born before their child /.test(i)), "a parent born after the child");
  assert.ok(issues.some(i => / is dead but still Reeve of Saltmarsh Council\.$/.test(i)), "a dead office holder");
  assert.ok(issues.some(i => / is deceased but has no recorded death\.$/.test(i)), "a death the family register does not know");
  assert.ok(issues.some(i => /^Gullhaven Field Station's treasury does not match its ledger\.$/.test(i)), "a treasury out of step with its ledger");
});

test("the province's first year: founded, audited, reported and reproducible", () => {
  const founded = foundCentury("first-year"), base = founded.world.toJSON();
  assert.equal(founded.world.institutions.allPublications().length, 1, "the founding study is published through peer review");
  const a = new CenturyRun(WorldState.fromSnapshot(JSON.parse(base))), b = new CenturyRun(WorldState.fromSnapshot(JSON.parse(base)), () => 0);
  const [ra, rb] = [a.year(), b.year()];
  assert.equal(ra.date, "2028-04-01");
  assert.equal(ra.digest, rb.digest, "the same save gives the same year");
  assert.deepEqual(ra.issues, []);
  assert.equal(ra.people.settlers, 2);
  assert.ok(ra.people.living >= 19 && ra.events.routine > 8_000, `${ra.people.living} people; ${ra.events.routine} routine ticks`);
  assert.deepEqual(Object.keys(ra.leaders), ["council", "station", "bank"]);
  assert.ok(ra.storage.total > 0 && ra.storage.sections.accounting! > 0);
  assert.deepEqual(a.wallMs, [], "no stopwatch, no wall-clock reading");
  assert.deepEqual(b.wallMs, [0]);
});

test("ten years replayed from a mid-decade save match the original year for year, with bounded books", () => {
  const base = foundCentury("decade").world.toJSON();
  const original = new CenturyRun(WorldState.fromSnapshot(JSON.parse(base)));
  const firstHalf = new CenturyRun(WorldState.fromSnapshot(JSON.parse(base)));
  original.run(10);
  firstHalf.run(5);
  const resumed = new CenturyRun(reload(firstHalf.world));
  resumed.run(5);
  assert.deepEqual([...firstHalf.reports, ...resumed.reports].map(r => r.digest), original.reports.map(r => r.digest));
  const w = original.world, last = original.reports.at(-1)!;
  assert.ok(original.reports.every(r => !r.issues.length), original.reports.flatMap(r => r.issues).join("; "));
  assert.equal(last.date, "2037-04-01");
  assert.deepEqual(w.accounting.closedYears().map(c => c.year), [2027, 2028, 2029, 2030, 2031, 2032, 2033, 2034]);
  assert.ok(last.events.history < 200, `event history holds only notable events (${last.events.history})`);
  assert.ok(last.storage.total < 3_000_000, `the save stays small (${last.storage.total})`);
  assert.ok(last.people.born > 0 || original.reports.some(r => r.people.born > 0), "children are born");
  assert.ok(w.development.knowledgeIn("marine") + w.development.knowledgeIn("agriculture") + w.development.knowledgeIn("engineering") >= 150, "the station's research builds knowledge");
  assert.ok(Object.values(last.leaders).every(l => l !== "vacant"), JSON.stringify(last.leaders));
  assert.ok(w.institutions.recordOf("gullhaven-institute").publications.some(p => p.studyId === "tide-crabs"), "the founding research is still on record");
  assert.ok(TIME.DAY > 0);
});
