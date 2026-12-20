import assert from "node:assert/strict";
import { test } from "node:test";

import { TIME } from "../engine/clock.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityStatus, EntityType } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";

// Time zero is 09:00 on 1 April 2027; the first midnight is 15 hours later.
const FIRST_MIDNIGHT = 15 * TIME.HOUR;
const P = (id: string) => `person:${id}`;

/** Ione Strand, born 1915, reaches 112 and dies at the first midnight; her family and her field station carry on. */
function setup(seed = 4) {
  const world = new WorldState({ name: "Legacies", startDate: "2027-04-01T09:00:00Z", seed });
  const coast = world.entities.create({ name: "Tern Coast", type: EntityType.LOCATION, currentTime: 0 }).id;
  const point = world.entities.create({ name: "Tern Point", type: EntityType.LOCATION, currentTime: 0, locationId: coast }).id;
  const human = (name: string) => world.entities.create({ name, type: EntityType.HUMAN, currentTime: 0, locationId: point }).id;
  const [ione, kai, rhea, juno, odile, mira, banker, governor] = ["Ione Strand", "Kai Strand", "Rhea Strand", "Juno Strand", "Odile Strand", "Mira Vey", "Cato Bram", "Governor Teal"].map(human) as string[] as [string, string, string, string, string, string, string, string];
  const f = world.families;
  f.recordPerson(ione!, { born: "1915-01-01", canBearChildren: true });
  f.recordPerson(kai!, { born: "1960-05-05", parents: [ione!] });
  f.recordPerson(rhea!, { born: "1963-07-07", canBearChildren: true });
  f.recordPerson(juno!, { born: "1990-09-09", parents: [kai!, rhea!] });
  f.recordPerson(odile!, { born: "2013-03-03", parents: [kai!, rhea!] });
  f.recordPerson(mira!, { born: "1980-02-02" });
  f.recordPerson(banker!, { born: "1970-01-01" });
  f.recordPerson(governor!, { born: "1965-01-01" });
  f.partner(kai!, rhea!);
  world.setPlayer(ione!);
  const o = world.organizations;
  o.found({ id: "coast-gov", name: "Tern Coast Council", kind: "government", seatId: point, jurisdictionId: coast, leaderId: governor!, leaderTitle: "Reeve" });
  o.found({ id: "station", name: "Tern Point Field Station", kind: "research-station", seatId: point, leaderId: ione!, leaderTitle: "Director",
    offices: [{ title: "Deputy Director", powers: ["hire", "set-goals"] }], succession: ["Deputy Director"] });
  o.appoint("station", "Deputy Director", mira!, ione!);
  o.found({ id: "savings", name: "Strand Savings", kind: "company", seatId: point, leaderId: banker!, leaderTitle: "Manager" });
  for (const [p, n] of [[ione, 1_000], [banker, 10_000]] as const) world.economy.openWallet(p!, n);
  o.deposit("savings", banker!, 5_000, "Capital");
  world.finance.openBank("savings", 0.02, banker!);
  world.finance.deposit("savings", ione!, 300);
  world.finance.registerParcel({ id: "cottage", placeId: point, areaHa: 0.4, use: "residential", owner: P(ione!) });
  world.finance.registerParcel({ id: "dune-plot", placeId: point, areaHa: 2, use: "farmland", owner: P(ione!) });
  world.finance.lend({ id: "roof", lender: "savings", borrower: P(ione!), amount: 250, annualRate: 0.05, months: 12, by: banker! });
  world.institutions.register({ id: "tern-institute", name: "Tern Point Institute", directorId: ione!, payerId: ione!, members: [mira!, juno!] });
  const gull = world.entities.create({ name: "Skerry", type: EntityType.POKEMON, currentTime: 0, locationId: point }).id;
  const ration = world.entities.create({ name: "Fish ration", type: EntityType.ITEM, currentTime: 0, locationId: point }).id;
  world.companions.register({ companionId: gull, handlerId: ione!, rationId: ration, nutrition: 80, energy: 80 });
  const until = (t: number) => new SimulationCoordinator(world).advanceTo(t);
  return { world, f, o, inh: world.inheritance, coast, point, human, ione, kai, rhea, juno, odile, mira, banker, governor, gull, until };
}

test("heirs follow a will, or the order of intestacy", () => {
  const s = setup(), { inh, f, kai, rhea, juno, odile, mira, governor, human } = s;
  assert.deepEqual(inh.heirsOf(kai).map(h => [h.holder, h.share, h.basis]), [[P(rhea), 0.5, "partner"], [P(juno), 0.25, "child"], [P(odile), 0.25, "child"]]);
  assert.deepEqual(inh.heirsOf(s.ione).map(h => [h.holder, h.share, h.basis]), [[P(kai), 1, "child"]]);
  assert.deepEqual(inh.heirsOf(juno).map(h => [h.holder, h.basis]), [[P(kai), "parent"], [P(rhea), "parent"]]);
  const loner = human("Lone Ward"); f.recordPerson(loner, { born: "1950-01-01" });
  assert.deepEqual(inh.heirsOf(loner).map(h => [h.holder, h.basis]), [["organization:coast-gov", "no heirs: the government"]]);
  assert.deepEqual(inh.heirsOf(mira).map(h => h.holder), ["organization:coast-gov"]);

  assert.throws(() => inh.makeWill(odile, { heirs: [{ heir: P(kai), share: 1 }] }), /not yet an adult/);
  assert.throws(() => inh.makeWill(kai, { heirs: [{ heir: P(juno), share: 0.5 }] }), /add up to 1/);
  assert.throws(() => inh.makeWill(kai, { heirs: [{ heir: P(kai), share: 1 }] }), /inherit from themselves/);
  assert.throws(() => inh.makeWill(kai, { heirs: [{ heir: "world:anyone", share: 1 }] }), /An heir is person/);
  inh.makeWill(kai, { heirs: [{ heir: P(juno), share: 0.5 }, { heir: "organization:station", share: 0.5 }] });
  const v2 = inh.makeWill(kai, { heirs: [{ heir: P(juno), share: 0.75 }, { heir: P(governor), share: 0.25 }] });
  assert.equal(v2.version, 2);
  assert.equal(inh.willHistory(kai).length, 2);
  assert.deepEqual(inh.heirsOf(kai).map(h => [h.holder, h.share]), [[P(juno), 0.75], [P(governor), 0.25]]);
});

test("an estate is settled after probate: debts first, then each asset by the will, and the record is kept", () => {
  const s = setup(), { world, inh, ione, kai, juno, mira, gull, until } = s;
  inh.makeWill(ione, { heirs: [{ heir: P(kai), share: 0.6 }, { heir: P(juno), share: 0.4 }], bequests: { cottage: P(juno), [`companion:${gull}`]: P(kai) }, successors: { "tern-institute": juno } });
  until(FIRST_MIDNIGHT + TIME.HOUR);
  assert.equal(world.entities.get(ione)!.status, EntityStatus.DECEASED, "Ione died at 112");
  assert.equal(inh.estate(ione)!.status, "open");
  assert.equal(world.finance.getParcel("cottage")!.owner, P(ione), "nothing moves during probate");
  until(FIRST_MIDNIGHT + 14 * TIME.DAY + TIME.HOUR);
  const e = inh.estate(ione)!;
  assert.equal(e.status, "settled");
  assert.equal(e.willVersion, 1);
  assert.ok(e.debtsPaid > 0 && world.finance.getLoan("roof")!.status === "repaid", "the roof loan was paid from the estate");
  assert.equal(world.finance.getBank("savings")!.deposits[P(ione)], 0, "the deposit was drawn");
  assert.equal(world.finance.getParcel("cottage")!.owner, P(juno), "the cottage by bequest");
  assert.equal(world.finance.getParcel("dune-plot")!.owner, P(kai), "the rest of the land to the principal heir");
  assert.match(world.finance.getParcel("cottage")!.title.at(-1)!.how, /Inherited from Ione Strand/);
  const cash = 1_000 + 250 - e.debtsPaid; // the 300 on deposit came out of the 1000
  assert.equal(world.economy.getWallet(kai).balance + world.economy.getWallet(juno).balance, cash, "all the cash passed on");
  assert.equal(world.economy.getWallet(ione).balance, 0);
  assert.equal(world.companions.getCondition(gull)!.handlerId, kai, "Skerry went to Kai");
  assert.ok(inh.inherited(P(juno)).some(i => i.what === "Parcel cottage" && i.from === ione));
  assert.ok(inh.inherited(P(kai)).some(i => i.what === "Companion Skerry"));
  assert.equal(world.accounting.audit().balanced, true);

  // The institutions outlive their founder.
  const rec = world.institutions.recordOf("tern-institute");
  assert.equal(rec.institution.directorId, juno);
  assert.deepEqual(rec.directors.map(d => [world.entities.get(d.personId)!.name, d.until === null]), [["Ione Strand", false], ["Juno Strand", true]]);
  assert.match(rec.directors[1]!.how, /Named successor \(estate of Ione Strand\)/);
  assert.equal(world.organizations.leader("station").personId, mira);
  assert.ok(world.organizations.history("station").some(h => h.event === "Mira Vey steps up from Deputy Director as acting Director."));
  assert.equal(world.organizations.history("station")[0]!.event, "Founded, with Ione Strand as Director.", "the founding is still on record");

  const legacy = inh.legacy(ione);
  assert.equal(legacy.occasion, "death");
  assert.equal(legacy.born, "1915-01-01");
  assert.equal(legacy.age, 112);
  assert.deepEqual(legacy.children, ["Kai Strand"]);
  assert.deepEqual(legacy.founded, ["Tern Point Field Station"]);
  assert.ok(legacy.institutions.some(x => x.startsWith("Tern Point Institute (2027-04-01–")));
  assert.ok(legacy.estate.includes("Parcel cottage to Juno Strand."));
  assert.ok(legacy.estate.includes("Tern Point Institute passed to Juno Strand."));
  assert.ok(legacy.life.some(x => x.includes("Ione Strand died, aged 112.")));
});

test("without a will the estate follows intestacy, and an unpayable debt takes its collateral", () => {
  const s = setup(), { world, inh, ione, kai, banker, until } = s;
  world.finance.withdraw("savings", ione, 300);
  world.economy.transfer(ione, banker, 1_250, "A gift");
  world.finance.lend({ id: "boat", lender: "savings", borrower: P(ione), amount: 600, annualRate: 0.05, months: 12, collateral: "dune-plot", by: banker });
  world.economy.transfer(ione, banker, 600, "Spent the boat money");
  until(FIRST_MIDNIGHT + 15 * TIME.DAY);
  const e = inh.estate(ione)!;
  assert.deepEqual(e.heirs.map(h => [h.holder, h.basis]), [[P(kai), "child"]]);
  assert.equal(world.finance.getParcel("dune-plot")!.owner, "organization:savings", "the plot secured the boat loan");
  assert.ok(e.distribution.includes("Parcel dune-plot went to Strand Savings for loan boat."));
  assert.ok(e.writtenOff > 0, "the unsecured roof loan could not be paid in full");
  assert.equal(world.finance.getParcel("cottage")!.owner, P(kai));
  assert.equal(world.accounting.audit().balanced, true);
});

test("a person can retire, handing their offices and institutions to named successors", () => {
  const s = setup(), { world, inh, o, kai, mira, juno } = s;
  o.found({ id: "guild", name: "Tern Coast Boatwrights", kind: "guild", seatId: s.point, leaderId: kai, leaderTitle: "Master" });
  world.institutions.register({ id: "boat-lab", name: "Boatwright Laboratory", directorId: kai, payerId: kai, members: [mira] });
  const guild = o.get("guild")!;
  world.economy.openWallet(kai, 2_000);
  world.careers.registerEmployer(guild.entityId, { name: "Tern Coast Boatwrights", payerId: kai, managers: [kai] });
  world.careers.postPosition({ id: "shipwright", employerId: guild.entityId, title: "Shipwright", level: 1, wagePerWeek: 100, hoursPerWeek: 20, requirements: { credentials: [], skills: {} }, duties: [] });
  const app = world.careers.apply("shipwright", juno); world.careers.offer(app.id, kai); world.careers.respond(app.id, juno, true);
  world.careers.postPosition({ id: "foreman", employerId: guild.entityId, title: "Foreman", level: 1, wagePerWeek: 100, hoursPerWeek: 20, requirements: { credentials: [], skills: {} }, duties: [] });
  const own = world.careers.apply("foreman", kai); world.careers.offer(own.id, kai); world.careers.respond(own.id, kai, true);

  const r = inh.retire(kai, { successors: { guild: juno, "boat-lab": mira } });
  assert.ok(r.handed.includes("Master of Tern Coast Boatwrights passed to Juno Strand."));
  assert.ok(r.handed.includes("Boatwright Laboratory passed to Mira Vey."));
  assert.ok(r.handed.includes("Left the post of Foreman."));
  assert.equal(o.leader("guild").personId, juno);
  assert.equal(world.institutions.getInstitution("boat-lab")!.directorId, mira);
  assert.equal(world.careers.contractsOf(kai)[0]!.status, "ended");
  assert.equal(world.careers.contractsOf(juno)[0]!.status, "active", "others' work goes on");
  assert.equal(inh.legacy(kai).occasion, "retirement");
  assert.ok(inh.legacy(kai).careers.some(c => c.startsWith("Foreman, Tern Coast Boatwrights")));
  assert.throws(() => inh.retire(kai), /already retired/);
  assert.equal(world.entities.get(kai)!.status, EntityStatus.ACTIVE, "retired, not gone");
});

test("when the player's character dies, the player may choose to continue as an adult descendant", () => {
  const s = setup(), { world, inh, ione, kai, juno, odile, rhea, until } = s;
  assert.deepEqual(inh.successorsForPlay(), [], "nothing to choose while Ione lives");
  assert.throws(() => inh.continueAs(juno), /still living and active/);
  until(FIRST_MIDNIGHT + 15 * TIME.DAY);
  assert.equal(world.getPlayerId(), ione, "nothing happens on its own");
  const choices = inh.successorsForPlay();
  assert.deepEqual(choices.map(c => [c.name, c.relation]), [["Kai Strand", "child"], ["Juno Strand", "grandchild"]]);
  assert.ok(choices.find(c => c.personId === kai)!.inherited.length > 0);
  assert.throws(() => inh.continueAs(odile), /not a living adult descendant/);
  assert.throws(() => inh.continueAs(rhea), /not a living adult descendant/);
  const c = inh.continueAs(juno);
  assert.equal(world.getPlayerId(), juno);
  assert.equal(c.relation, "grandchild");
  assert.equal(inh.legacy(ione).continuedBy, "Juno Strand, grandchild");
  assert.deepEqual(inh.successorsForPlay(), [], "Juno is alive and active");
});

test("inheritance saves and reloads mid-probate, and settles as it would have", () => {
  const a = setup(), b = setup();
  for (const s of [a, b]) s.inh.makeWill(s.ione, { heirs: [{ heir: P(s.kai), share: 0.5 }, { heir: P(s.juno), share: 0.5 }] });
  a.until(FIRST_MIDNIGHT + 5 * TIME.DAY); b.until(FIRST_MIDNIGHT + 5 * TIME.DAY);
  const copy = WorldState.fromSnapshot(JSON.parse(b.world.toJSON()));
  assert.deepEqual(copy.inheritance.exportSnapshot(), b.inh.exportSnapshot());
  a.until(FIRST_MIDNIGHT + 20 * TIME.DAY);
  new SimulationCoordinator(copy).advanceTo(FIRST_MIDNIGHT + 20 * TIME.DAY);
  assert.deepEqual(copy.inheritance.estate(b.ione)!.distribution, a.inh.estate(a.ione)!.distribution);
  assert.equal(copy.economy.getWallet(b.juno).balance, a.world.economy.getWallet(a.juno).balance);
  assert.deepEqual(copy.institutions.recordOf("tern-institute").directors.map(d => d.how), a.world.institutions.recordOf("tern-institute").directors.map(d => d.how));
});
