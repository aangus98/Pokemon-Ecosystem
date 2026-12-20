import assert from "node:assert/strict";
import { test } from "node:test";

import { TIME } from "../engine/clock.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";

function setup(seed = 5) {
  const world = new WorldState({ name: "Governance", startDate: "2027-04-01T09:00:00Z", seed });
  const place = (name: string, within: string | null = null) => world.entities.create({ name, type: EntityType.LOCATION, currentTime: 0, locationId: within }).id;
  const province = place("Tidewater Province"), riverside = place("Riverside", province), saltmarsh = place("Saltmarsh", province), inland = place("Inland Town");
  const person = (name: string) => world.entities.create({ name, type: EntityType.HUMAN, currentTime: 0, locationId: saltmarsh }).id;
  const [governor, mayor, cllrA, cllrB, ada, bo] = ["Governor Vale", "Mayor Reed", "Councillor Ash", "Councillor Birch", "Ada", "Bo"].map(person) as [string, string, string, string, string, string];
  world.setPlayer(ada);
  const o = world.organizations;
  o.found({ id: "tidewater", name: "Tidewater Provincial Government", kind: "government", seatId: saltmarsh, jurisdictionId: province, leaderId: governor, leaderTitle: "Governor" });
  o.found({ id: "council", name: "Saltmarsh Council", kind: "government", seatId: saltmarsh, jurisdictionId: saltmarsh, parentId: "tidewater", leaderId: mayor, leaderTitle: "Mayor" });
  const g = world.governance;
  g.grantCharter("tidewater", { competences: ["land-tax", "interest-cap", "export-ban", "permit-required", "price-cap"], decision: "executive" }, governor);
  g.grantCharter("council", { competences: ["transfer-tax", "land-use", "price-cap", "max-market-share"], decision: "vote", body: [mayor, cllrA, cllrB] }, governor);
  const until = (d: number) => new SimulationCoordinator(world).advanceTo(d * TIME.DAY);
  const markets = () => {
    const m = world.markets;
    m.openMarket({ id: "riverside", placeId: riverside, residents: 300, labourForce: 34, wage: 10, stock: { grain: 300, produce: 100 } });
    m.openMarket({ id: "saltmarsh", placeId: saltmarsh, residents: 500, labourForce: 30, wage: 10, stock: { grain: 200, fish: 100 } });
    m.openMarket({ id: "inland", placeId: inland, residents: 100, labourForce: 10, wage: 10 });
    m.addProducer({ id: "riverside-farms", marketId: "riverside", name: "Riverside Farms", kind: "farm", good: "grain", capacityPerDay: 420, workersNeeded: 20, capital: 2_000 });
    m.addProducer({ id: "orchard", marketId: "riverside", name: "Riverside Orchard", kind: "farm", good: "produce", capacityPerDay: 330, workersNeeded: 10, capital: 1_000 });
    m.addProducer({ id: "fishers", marketId: "saltmarsh", name: "Saltmarsh Fishers", kind: "fishery", good: "fish", capacityPerDay: 130, workersNeeded: 15, capital: 2_000 });
    m.addProducer({ id: "plots", marketId: "saltmarsh", name: "Saltmarsh Plots", kind: "farm", good: "grain", capacityPerDay: 60, workersNeeded: 8, capital: 800 });
    m.connect({ id: "river-road", name: "River road", a: "riverside", b: "saltmarsh", days: 2, capacityPerDay: 400, costPerUnit: 1 });
    return m;
  };
  return { world, o, g, province, riverside, saltmarsh, inland, governor, mayor, cllrA, cllrB, ada, bo, until, markets };
}

test("each authority makes only the kinds of policy its charter allows, and a voting body decides by majority", () => {
  const { o, g, governor, mayor, cllrA, cllrB } = setup();
  assert.throws(() => g.grantCharter("council", { competences: ["curfew"], decision: "executive" }, mayor), /Only the leader of Tidewater Provincial Government/);
  o.adoptPolicy("tidewater", { id: "land-tax", title: "Provincial land tax", kind: "land-tax", value: { perHaPerMonth: 2 } }, governor);
  assert.throws(() => o.adoptPolicy("tidewater", { id: "curfew", title: "Curfew", kind: "curfew", value: true }, governor), /Tidewater Provincial Government has no power over curfew/);
  assert.throws(() => o.adoptPolicy("council", { id: "duty", title: "Stamp duty", kind: "transfer-tax", value: { rate: 0.05 } }, mayor), /decides policy by vote: propose it/);
  assert.throws(() => g.propose({ orgId: "council", by: mayor, action: { type: "adopt", policy: { id: "tax", title: "Town land tax", kind: "land-tax", value: {} } }, reason: "Revenue" }), /no power over land-tax/);

  const duty = g.propose({ orgId: "council", by: mayor, action: { type: "adopt", policy: { id: "duty", title: "Stamp duty", kind: "transfer-tax", value: { rate: 0.05 } } }, reason: "Fund the harbour wall" });
  assert.equal(duty.status, "open");
  assert.throws(() => g.vote(duty.id, governor, true), /Only a member/);
  assert.equal(g.vote(duty.id, cllrA, true).status, "enacted");
  assert.deepEqual(o.get("council")!.policies.map(p => p.id), ["duty"]);
  assert.match(o.history("council").at(-1)!.event, /by vote on proposal-0001 \(2 for, 0 against\)/);

  const zoning = g.propose({ orgId: "council", by: cllrB, action: { type: "adopt", policy: { id: "zoning", title: "No shops", kind: "land-use", value: { forbid: ["commercial"] } } }, reason: "Quiet streets" });
  g.vote(zoning.id, mayor, false);
  assert.equal(g.vote(zoning.id, cllrA, false).status, "rejected");
  assert.equal(o.get("council")!.policies.length, 1);

  g.annul("council", "duty", governor, "Stamp duty is reserved to the province this year.");
  assert.equal(o.get("council")!.policies[0]!.repealedAt !== null, true);
  assert.ok(g.record("council").some(l => l.authority === "Tidewater Provincial Government" && /annulled/.test(l.event)));
});

test("regulated research needs a permit from the authority over the site", () => {
  const { world, o, g, saltmarsh, governor, ada, bo, until } = setup();
  const flats = world.entities.create({ name: "Saltmarsh Flats", type: EntityType.HABITAT, habitatProfileId: "estuary", currentTime: 0, locationId: saltmarsh }).id;
  world.populations.watch(flats, { areaHa: 20 });
  world.populations.populate(flats, "krabby", { adults: 60 });
  o.adoptPolicy("tidewater", { id: "research-permits", title: "Field research by permit", kind: "permit-required", value: { activity: "research" } }, governor);
  world.science.plan({ id: "count", investigatorId: ada, team: [bo], question: "How many Krabby?", measure: "Krabby seen", control: "low-tide", treatment: "high-tide",
    design: "observational", sampling: "systematic", perGroup: 3, margin: 5, hypotheses: [{ id: "more", statement: "More at high tide", predicts: "higher" }, { id: "same", statement: "No difference", predicts: "none" }] });
  const census = (who: string, unit: string) => world.science.sampleCensus("count", { observerId: who, siteId: flats, speciesId: "krabby", unitId: unit, group: "low-tide" });
  assert.throws(() => census(ada, "u1"), /Tidewater Provincial Government requires a permit for research here/);
  assert.throws(() => g.grantPermit({ orgId: "tidewater", holder: `person:${ada}`, activity: "research", days: 10 }, bo), /cannot issue permits/);
  const permit = g.grantPermit({ orgId: "tidewater", holder: `person:${ada}`, activity: "research", placeId: saltmarsh, days: 10 }, governor);
  census(ada, "u1");
  assert.throws(() => census(bo, "u2"), /requires a permit/, "the permit is personal");
  until(11);
  assert.throws(() => census(ada, "u3"), /requires a permit/, "and it expires");
  assert.equal(permit.activity, "research");
});

test("commerce and competition rules shape trade, prices and who may build", () => {
  const { world, o, g, riverside, saltmarsh, governor, mayor, cllrA, ada, until, markets } = setup();
  const m = markets();
  o.adoptPolicy("tidewater", { id: "keep-grain", title: "No grain leaves Riverside", kind: "export-ban", value: { good: "grain" } }, governor);
  const cap = g.propose({ orgId: "council", by: mayor, action: { type: "adopt", policy: { id: "fish-cap", title: "Fish price cap", kind: "price-cap", value: { good: "fish", max: 5 } } }, reason: "Affordable fish" });
  g.vote(cap.id, cllrA, true);
  until(6);
  assert.equal(m.explain("saltmarsh", "grain")!.imported, 0);
  assert.ok(m.history("riverside", "grain").some(r => r.causes.includes("Export ban on grain from Riverside (Tidewater Provincial Government).")));
  assert.ok(m.price("saltmarsh", "grain") > 4, "Saltmarsh goes short and pays more");
  assert.ok(m.price("saltmarsh", "fish") <= 5);
  assert.ok(m.history("saltmarsh", "fish").some(r => r.causes.includes("Price cap of 5 (Saltmarsh Council).")));

  const share = g.propose({ orgId: "council", by: mayor, action: { type: "adopt", policy: { id: "fair-share", title: "No grain monopoly", kind: "max-market-share", value: { share: 0.6 } } }, reason: "Competition" });
  g.vote(share.id, cllrA, true);
  world.economy.openWallet(ada, 10_000);
  world.finance.registerParcel({ id: "big-field", placeId: saltmarsh, areaHa: 20, use: "farmland", owner: `person:${ada}` });
  assert.throws(() => world.finance.farm("big-field", { marketId: "saltmarsh", good: "grain", capital: 1_000, name: "Ada's Farm", by: ada }), /limits any one holder to 60% of grain capacity at Saltmarsh; this would be 87%/);
  world.finance.registerParcel({ id: "small-field", placeId: saltmarsh, areaHa: 3, use: "farmland", owner: `person:${ada}` });
  world.finance.farm("small-field", { marketId: "saltmarsh", good: "grain", capital: 500, name: "Ada's Plot", by: ada });
  void riverside;
});

test("a standing order lets an authority respond to a crisis within its jurisdiction, and stand down after it", () => {
  const { g, riverside, governor, mayor, until, markets } = setup();
  const m = markets();
  assert.throws(() => g.standingOrder({ id: "inland-cap", orgId: "tidewater", trigger: { kind: "price-above", marketId: "inland", good: "grain", ratio: 1.5 },
    policy: { title: "Grain cap", kind: "price-cap", value: { good: "grain", max: 6 } }, minDays: 5 }, governor), /Inland Town is outside Tidewater Provincial Government's jurisdiction/);
  assert.throws(() => g.standingOrder({ id: "council-cap", orgId: "council", trigger: { kind: "price-above", marketId: "saltmarsh", good: "grain", ratio: 2 },
    policy: { title: "Grain cap", kind: "price-cap", value: { good: "grain", max: 6 } }, minDays: 5 }, mayor), /decides by vote/);
  g.standingOrder({ id: "grain-emergency", orgId: "tidewater", trigger: { kind: "price-above", marketId: "saltmarsh", good: "grain", ratio: 2 },
    policy: { title: "Emergency grain price cap", kind: "price-cap", value: { good: "grain", max: 9 } }, minDays: 5 }, governor);
  until(20);
  assert.equal(g.order("grain-emergency")!.firings, 0, "calm times: no action");

  m.disrupt({ id: "rain-fields", target: { place: riverside, kind: "farm" }, factor: 0.3, until: 40 * TIME.DAY, cause: "Heavy rain flooded the fields" });
  m.disrupt({ id: "rain-road", target: { route: "river-road" }, factor: 0, until: 36 * TIME.DAY, cause: "Heavy rain washed out the road" });
  until(34);
  const fired = g.record("tidewater").find(l => /enacted "Emergency grain price cap"/.test(l.event))!;
  assert.match(fired.event, /Grain at Saltmarsh costs [\d.]+ \([\d.]+× normal\)/);
  assert.equal(fired.authority, "standing order grain-emergency");
  assert.ok(m.price("saltmarsh", "grain") <= 9);
  assert.ok(m.history("saltmarsh", "grain").some(r => r.causes.includes("Price cap of 9 (Tidewater Provincial Government).")));

  until(75);
  assert.ok(g.record("tidewater").some(l => /lifted "Emergency grain price cap"/.test(l.event)), "lifted once grain flows again");
  assert.equal(g.order("grain-emergency")!.activePolicyId, null);
});

test("charters, proposals, permits and standing orders survive a save and reload", () => {
  const { world, g, saltmarsh, governor, mayor, cllrA, ada, until, markets } = setup();
  markets();
  const open = g.propose({ orgId: "council", by: mayor, action: { type: "adopt", policy: { id: "duty", title: "Stamp duty", kind: "transfer-tax", value: { rate: 0.05 } } }, reason: "Harbour wall" });
  g.grantPermit({ orgId: "tidewater", holder: `person:${ada}`, activity: "research", placeId: saltmarsh, days: 30 }, governor);
  g.standingOrder({ id: "grain-emergency", orgId: "tidewater", trigger: { kind: "stock-below", marketId: "saltmarsh", good: "grain", days: 1 },
    policy: { title: "No grain leaves Riverside", kind: "export-ban", value: { good: "grain" } }, minDays: 3 }, governor);
  until(5);
  const copy = WorldState.fromSnapshot(JSON.parse(world.toJSON()));
  assert.deepEqual(copy.governance.exportSnapshot(), g.exportSnapshot());
  assert.equal(copy.governance.charter("council")!.decision, "vote");
  assert.equal(copy.governance.permitsOf(`person:${ada}`).length, 1);
  assert.equal(copy.governance.vote(open.id, cllrA, true).status, "enacted");
  assert.deepEqual(copy.organizations.get("council")!.policies.map(p => p.id), ["duty"]);
  assert.throws(() => copy.organizations.adoptPolicy("council", { id: "x", title: "X", kind: "land-use", value: {} }, mayor), /decides policy by vote/);
});
