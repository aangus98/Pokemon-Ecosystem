import assert from "node:assert/strict";
import { test } from "node:test";

import { TIME } from "../engine/clock.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";

// Time zero is 09:00 on 1 April 2027.
const START = Date.UTC(2027, 3, 1, 9);
const on = (iso: string) => (Date.parse(`${iso}T00:00:00Z`) - START) / 1000;

function setup(seed = 6) {
  const world = new WorldState({ name: "History", startDate: "2027-04-01T09:00:00Z", seed });
  const coast = world.entities.create({ name: "Gannet Coast", type: EntityType.LOCATION, currentTime: 0 }).id;
  const place = (name: string) => world.entities.create({ name, type: EntityType.LOCATION, currentTime: 0, locationId: coast }).id;
  const human = (name: string, at: string) => world.entities.create({ name, type: EntityType.HUMAN, currentTime: 0, locationId: at }).id;
  const until = (t: number) => new SimulationCoordinator(world).advanceTo(t);
  return { world, d: world.development, m: world.markets, o: world.organizations, coast, place, human, until };
}

test("settlements grow where there is work and room, shrink where there is not, and pass their people to their markets", () => {
  const { d, m, place, until } = setup();
  const bright = place("Brightwater"), dun = place("Dunmore");
  m.openMarket({ id: "bright", placeId: bright, residents: 980, labourForce: 108, wage: 10, stock: { grain: 3_000 } });
  m.addProducer({ id: "bright-yards", marketId: "bright", name: "Brightwater Yards", kind: "workshop", good: "tools", capacityPerDay: 4, workersNeeded: 104, capital: 400_000 });
  m.addProducer({ id: "bright-farm", marketId: "bright", name: "Brightwater Farm", kind: "farm", good: "grain", capacityPerDay: 500, workersNeeded: 2, capital: 5_000 });
  m.openMarket({ id: "dun", placeId: dun, residents: 1_000, labourForce: 110, wage: 10, stock: { grain: 3_000 } });
  m.addProducer({ id: "dun-farm", marketId: "dun", name: "Dunmore Farm", kind: "farm", good: "grain", capacityPerDay: 500, workersNeeded: 15, capital: 5_000 });
  assert.throws(() => d.settle(bright, { population: 980, marketId: "dun" }), /Dunmore is not at Brightwater/);
  d.settle(bright, { population: 980, marketId: "bright" });
  d.settle(dun, { population: 1_000, marketId: "dun" });
  until(on("2027-09-02"));

  const b = d.settlement(bright)!, n = d.settlement(dun)!;
  assert.ok(b.population > 1_000 && b.tier === "town", `Brightwater grew to ${b.population}`);
  assert.ok(b.history.some(h => h.changes.some(c => c.startsWith("Work is plentiful"))));
  assert.ok(b.history.some(h => h.changes.some(c => / homes built\.$/.test(c))), "and built homes for the newcomers");
  assert.ok(d.chronicle({ placeId: bright, kind: "tier" }).some(e => e.text.startsWith("Brightwater became a town")));
  assert.equal(m.market("bright").residents, b.population, "the market serves the grown town");
  assert.equal(m.market("bright").labourForce, Math.round(b.population * 108 / 980));
  assert.ok(n.population < 900 && n.tier === "village", `Dunmore shrank to ${n.population}`);
  assert.ok(n.history.some(h => h.changes.some(c => /% out of work: people leave\.$/.test(c))));
  assert.ok(d.chronicle({ placeId: dun, kind: "tier" }).some(e => e.text.startsWith("Dunmore became a village")));
});

test("enterprises expand on sustained profit, close when they cannot pay their way, and are founded where goods run short", () => {
  const { d, m, place, until } = setup();
  const port = place("Kittiwake");
  m.openMarket({ id: "kitti", placeId: port, residents: 600, labourForce: 70, wage: 10, stock: { grain: 1_000 } });
  m.addProducer({ id: "rich-farm", marketId: "kitti", name: "Kittiwake Farm", kind: "farm", good: "grain", capacityPerDay: 200, workersNeeded: 10, capital: 60_000 });
  m.addProducer({ id: "toolshop", marketId: "kitti", name: "Kittiwake Toolshop", kind: "workshop", good: "tools", capacityPerDay: 10, workersNeeded: 5, capital: 400, inputs: { timber: 1 } });
  d.settle(port, { population: 600, homes: 400, marketId: "kitti" });
  until(on("2027-08-02"));
  const farm = m.producer("rich-farm");
  assert.ok(farm.capacityPerDay > 200 && farm.workersNeeded > 10, "the farm expanded");
  assert.ok(d.chronicle({ kind: "expansion" }).some(e => e.text.startsWith("Kittiwake Farm expanded to 220 a day, with 1 more jobs")));
  assert.notEqual(m.producer("toolshop").closedAt, undefined, "the toolshop, with no timber to work, closed");
  assert.ok(d.chronicle({ kind: "closure" }).some(e => e.text === "Kittiwake Toolshop closed after 3 months unable to cover a week's wages."));
  const fish = m.producerIds().map(id => m.producer(id)).find(p => p.good === "fish")!;
  assert.ok(fish, "a fish works was founded");
  assert.match(fish.name, /^Kittiwake Fish Works \d+$/);
  assert.ok(d.chronicle({ kind: "founding" }).some(e => /went short of fish on \d+ days last month\.$/.test(e.text)));
  assert.equal(m.producer("toolshop").workers, 0);
  assert.ok(m.history("kitti", "fish").some(r => r.produced > 0), "and it went to work");
});

test("organizations are scored for stability; one left leaderless and penniless falls into crisis and collapses", () => {
  const { world, d, o, place, human, until } = setup();
  const town = place("Stormhaven");
  const keeper = human("Ada Rook", town), clerk = human("Bo Finch", town);
  d.settle(town, { population: 300 });
  o.found({ id: "harbour-trust", name: "Stormhaven Harbour Trust", kind: "charity", seatId: town, leaderId: keeper });
  o.found({ id: "lighthouse", name: "Lighthouse Society", kind: "guild", seatId: town, leaderId: clerk });
  world.economy.openWallet(keeper, 5_000);
  o.deposit("harbour-trust", keeper, 2_000, "Endowment");
  o.vacate("lighthouse", "Leader", clerk);
  until(on("2027-05-02"));
  assert.equal(d.stabilityOf("harbour-trust")!.score, 100);
  const shaky = d.stabilityOf("lighthouse")!;
  assert.ok(shaky.score < 35 && shaky.factors.includes("no leader") && shaky.factors.includes("no funds"));
  assert.ok(d.chronicle({ kind: "crisis" }).some(e => e.text.startsWith("Lighthouse Society is in crisis")));
  until(on("2027-11-02"));
  assert.equal(o.get("lighthouse")!.status, "dissolved");
  assert.match(o.history("lighthouse").at(-1)!.event, /^Collapsed: 6 months in crisis with no leader and no funds$/);
  assert.equal(o.get("harbour-trust")!.status, "active", "the well-run trust goes on");
  assert.equal(d.stabilityHistory("harbour-trust").length, 7);
});

test("funded research and publications build knowledge; technologies are discovered, spread along trade routes and change output", () => {
  const { world, d, m, o, place, human, until } = setup();
  const vale = place("Wheatvale"), mill = place("Millbrook"), far = place("Farholm");
  const dean = human("Dean Oake", vale);
  for (const [id, at, name] of [["vale", vale, "Wheatvale"], ["mill", mill, "Millbrook"], ["far", far, "Farholm"]] as const) {
    m.openMarket({ id, placeId: at, residents: 400, labourForce: 44, wage: 10, stock: { grain: 800 } });
    m.addProducer({ id: `${id}-farm`, marketId: id, name: `${name} Farm`, kind: "farm", good: "grain", capacityPerDay: 120, workersNeeded: 10, capital: 3_000 });
    d.settle(at, { population: 400, homes: 200, marketId: id });
  }
  m.connect({ id: "mill-road", name: "Mill road", a: "vale", b: "mill", days: 1, capacityPerDay: 100, costPerUnit: 1 });
  o.found({ id: "college", name: "Wheatvale Agricultural College", kind: "university", seatId: vale, leaderId: dean });
  world.economy.openWallet(dean, 50_000);
  o.deposit("college", dean, 40_000, "Endowment");
  assert.throws(() => d.fund({ orgId: "college", field: "alchemy", amount: 1_000, by: dean }), /Unknown field/);
  d.fund({ orgId: "college", field: "agriculture", amount: 8_000, by: dean });
  assert.equal(d.knowledgeIn("agriculture"), 80);
  assert.equal(o.get("college")!.treasury, 32_000);

  // A publication from a study placed in agriculture adds to the field (synthetic fixture).
  world.institutions.register({ id: "vale-lab", name: "Wheatvale Field Lab", directorId: dean, payerId: dean });
  const snap = world.institutions.exportSnapshot();
  world.institutions.restore({ ...snap, publications: [{ id: "pub-0001", manuscriptId: "ms-0001", studyId: "rotation-trial", venueId: "vale-lab", authors: [dean], publishedAt: 0, claims: {}, limitations: [], status: "published", history: [] }] });
  d.assignField("rotation-trial", "agriculture");
  until(on("2027-05-02"));
  assert.equal(d.knowledgeIn("agriculture"), 90);
  assert.ok(d.chronicle({ kind: "publication" }).some(e => e.text === "Publication pub-0001 added 10 to agriculture (single study)."));
  assert.equal(d.isKnown("crop-rotation"), false, "90 of 100: not yet");
  d.fund({ orgId: "college", field: "agriculture", amount: 1_000, by: dean });
  until(on("2027-06-02"));
  const found = d.discovered().find(x => x.technologyId === "crop-rotation")!;
  assert.equal(found.originId, vale, "first taken up where the knowledge came from");
  assert.match(d.chronicle({ kind: "discovery" })[0]!.text, /^Crop rotation discovered at Wheatvale: agriculture knowledge reached 100 of 100 \(2 funded programmes, 1 credited publication\)\.$/);
  assert.equal(d.isKnown("improved-irrigation"), false, "needs 250");
  until(on("2028-06-02"));
  const a = (p: string) => d.settlement(p)!.adoption["crop-rotation"]!;
  assert.ok(a(vale) > a(mill) && a(mill) > a(far), `adoption ${a(vale)} > ${a(mill)} > ${a(far)}: fastest at the college, then along the road`);
  assert.ok(d.chronicle({ kind: "adoption" }).some(e => e.text === "Crop rotation is now in common use at Wheatvale."));
  const factor = d.modifier("farm-output", vale).factor;
  assert.ok(factor > 1.05 && factor <= 1.1);
  const rec = m.history("vale", "grain").at(-1)!;
  assert.ok(rec.causes.some(c => /^Technology \(crop rotation \d+% adopted\): Wheatvale Farm at 1[01]\d%\.$/.test(c)));
});

test("flood works soften floods, and ice houses cut spoilage, where they are in use", () => {
  const build = (withTech: boolean) => {
    const s = setup(7), delta = s.world.entities.create({ name: "Delta Reach", type: EntityType.LOCATION, currentTime: 0 }).id;
    const town = s.world.entities.create({ name: "Silt Town", type: EntityType.LOCATION, currentTime: 0, locationId: delta }).id;
    const mayor = s.human("Mayor Pell", town);
    s.world.regions.register({ id: "delta", rootId: delta, climate: "monsoon" });
    s.m.openMarket({ id: "silt", placeId: town, residents: 500, labourForce: 55, wage: 10, stock: { grain: 2_000, produce: 600 } });
    s.m.addProducer({ id: "silt-farm", marketId: "silt", name: "Silt Farm", kind: "farm", good: "grain", capacityPerDay: 300, workersNeeded: 12, capital: 3_000 });
    s.d.settle(town, { population: 500, homes: 300, marketId: "silt" });
    if (withTech) {
      s.o.found({ id: "works", name: "Delta Works Board", kind: "research-station", seatId: town, leaderId: mayor });
      s.world.economy.openWallet(mayor, 60_000);
      s.o.deposit("works", mayor, 50_000, "Levy");
      s.d.fund({ orgId: "works", field: "engineering", amount: 20_000, by: mayor });
    }
    s.until(on("2027-09-30"));
    return s;
  };
  const plain = build(false), works = build(true);
  assert.ok(works.d.isKnown("levees") && works.d.isKnown("ice-houses"));
  assert.ok(works.d.settlement(works.world.entities.getAll().find(e => e.name === "Silt Town")!.id)!.adoption["levees"]! > 0.4, "levees half taken up by the end of the monsoon");
  const flood = (s: ReturnType<typeof build>) => s.world.regions.floods("delta").filter(f => f.at > on("2027-07-01"));
  assert.ok(flood(plain).length > 0 && flood(plain).length === flood(works).length, "the same rain fell on both");
  const late = flood(works).at(-1)!, same = flood(plain).at(-1)!;
  assert.ok(late.days < same.days, `levees shortened the flood: ${late.days} days against ${same.days}`);
  assert.ok(late.effects.some(e => e.startsWith("Softened by Technology (levees")));
  const spoiled = (s: ReturnType<typeof build>) => s.m.history("silt", "produce").filter(r => r.at > on("2027-08-01")).reduce((t, r) => t + r.spoiled, 0) / Math.max(1, s.m.history("silt", "produce").filter(r => r.at > on("2027-08-01")).reduce((t, r) => t + r.stock + r.spoiled, 0));
  assert.ok(spoiled(works) < spoiled(plain), "less produce went bad");
});

test("development saves and reloads, and history goes on as it would have", () => {
  const build = () => {
    const s = setup(8), town = s.place("Petrel Bay");
    s.m.openMarket({ id: "petrel", placeId: town, residents: 500, labourForce: 55, wage: 10, stock: { grain: 1_000 } });
    s.m.addProducer({ id: "petrel-farm", marketId: "petrel", name: "Petrel Farm", kind: "farm", good: "grain", capacityPerDay: 200, workersNeeded: 40, capital: 30_000 });
    s.d.settle(town, { population: 500, marketId: "petrel" });
    return s;
  };
  const a = build(), b = build();
  a.until(on("2027-06-15")); b.until(on("2027-06-15"));
  const copy = WorldState.fromSnapshot(JSON.parse(b.world.toJSON()));
  assert.deepEqual(copy.development.exportSnapshot(), b.d.exportSnapshot());
  a.until(on("2028-01-02"));
  new SimulationCoordinator(copy).advanceTo(on("2028-01-02"));
  const strip = (w: WorldState) => w.development.chronicle().map(e => e.text);
  assert.deepEqual(strip(copy), strip(a.world));
  assert.ok(strip(a.world).length > 0);
  assert.equal(copy.markets.market("petrel").residents, a.m.market("petrel").residents);
});
