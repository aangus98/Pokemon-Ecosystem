import assert from "node:assert/strict";
import { test } from "node:test";

import { TIME } from "../engine/clock.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";

function setup(seed = 5) {
  const world = new WorldState({ name: "Markets", startDate: "2027-04-01T09:00:00Z", seed });
  const place = (name: string) => world.entities.create({ name, type: EntityType.LOCATION, currentTime: 0 }).id;
  const riverside = place("Riverside"), saltmarsh = place("Saltmarsh");
  const m = world.markets;
  m.openMarket({ id: "riverside", placeId: riverside, residents: 300, labourForce: 34, wage: 10, stock: { grain: 300, produce: 100 } });
  m.openMarket({ id: "saltmarsh", placeId: saltmarsh, residents: 500, labourForce: 30, wage: 10, stock: { grain: 200, fish: 100 } });
  m.addProducer({ id: "riverside-farms", marketId: "riverside", name: "Riverside Farms", kind: "farm", good: "grain", capacityPerDay: 420, workersNeeded: 20, capital: 2_000 });
  m.addProducer({ id: "orchard", marketId: "riverside", name: "Riverside Orchard", kind: "farm", good: "produce", capacityPerDay: 330, workersNeeded: 10, capital: 1_000 });
  m.addProducer({ id: "fishers", marketId: "saltmarsh", name: "Saltmarsh Fishers", kind: "fishery", good: "fish", capacityPerDay: 130, workersNeeded: 15, capital: 2_000 });
  m.addProducer({ id: "provisioners", marketId: "saltmarsh", name: "Saltmarsh Provisioners", kind: "workshop", good: "rations", capacityPerDay: 50, workersNeeded: 5, capital: 1_000, inputs: { grain: 1, fish: 0.5 } });
  m.addProducer({ id: "plots", marketId: "saltmarsh", name: "Saltmarsh Plots", kind: "farm", good: "grain", capacityPerDay: 60, workersNeeded: 8, capital: 800 });
  m.connect({ id: "river-road", name: "River road", a: "riverside", b: "saltmarsh", days: 2, capacityPerDay: 400, costPerUnit: 1 });
  return { world, m, riverside, saltmarsh, until: (d: number) => new SimulationCoordinator(world).advanceTo(d * TIME.DAY) };
}

test("goods flow from where they are cheap to where they are dear, and the books balance", () => {
  const { world, m, until } = setup();
  assert.throws(() => m.addProducer({ id: "xx", marketId: "saltmarsh", name: "X", kind: "farm", good: "gold", capacityPerDay: 1, workersNeeded: 1, capital: 0 }), /Unknown good/);
  assert.throws(() => m.addProducer({ id: "yy", marketId: "saltmarsh", name: "Y", kind: "farm", good: "grain", capacityPerDay: 1, workersNeeded: 9, capital: 0 }), /labour force/);
  assert.throws(() => m.addProducer({ id: "zz", marketId: "saltmarsh", name: "Z", kind: "farm", good: "grain", capacityPerDay: 1, workersNeeded: 1, capital: 0, inputs: { fish: 1 } }), /Only a workshop/);
  until(20);
  const grain = m.explain("saltmarsh", "grain")!;
  assert.ok(grain.imported > 100, "Saltmarsh lives on Riverside grain");
  assert.equal(grain.shortage, 0);
  assert.ok(m.price("riverside", "grain") < m.price("saltmarsh", "grain"), "the price gap pays for the road");
  assert.ok(m.price("saltmarsh", "grain") - m.price("riverside", "grain") >= 1, "and never closes below the cost of carriage");
  assert.ok(m.explain("riverside", "grain")!.exported > 0);
  const audit = world.accounting.audit();
  assert.equal(audit.balanced, true);
  assert.ok(world.accounting.balance("business:route-river-road") !== 0, "the merchants on the road have their own account");
  assert.ok(world.accounting.balance("world:labour:riverside") > 0, "wages went to Riverside's workers");
});

test("heavy rain on the fields and the road: shortages, price rises and stand-downs, each with its cause, then recovery", () => {
  const { m, riverside, until } = setup();
  until(20);
  const before = m.price("saltmarsh", "grain"), workersBefore = m.employment("riverside")!.employed;
  m.disrupt({ id: "rain-fields", target: { place: riverside, kind: "farm" }, factor: 0.3, until: 30 * TIME.DAY, cause: "Heavy rain flooded the fields" });
  m.disrupt({ id: "rain-road", target: { route: "river-road" }, factor: 0, until: 27 * TIME.DAY, cause: "Heavy rain washed out the road" });
  assert.throws(() => m.disrupt({ id: "nothing", target: {}, factor: 0.5, until: 40 * TIME.DAY, cause: "?" }), /targets/);
  until(27);

  const farm = m.history("riverside", "grain").find(r => r.at > 20 * TIME.DAY)!;
  assert.ok(farm.causes.includes("Heavy rain flooded the fields: Riverside Farms at 30%."));
  const port = m.history("saltmarsh", "grain").filter(r => r.at > 20 * TIME.DAY);
  assert.ok(port.some(r => r.causes.includes("Heavy rain washed out the road: River road closed.")));
  assert.ok(port.some(r => r.shortage > 0 && r.causes.some(c => c.startsWith("Shortage:"))));
  const peak = Math.max(...port.map(r => r.price));
  assert.ok(peak > before * 1.5, `grain at Saltmarsh rose from ${before} to ${peak}`);
  assert.ok(m.employment("riverside")!.employed < workersBefore);
  assert.ok(m.employmentHistory("riverside").some(l => l.changes.some(c => c === "Riverside Farms stood down 14 workers: Heavy rain flooded the fields.")));
  assert.ok(m.explain("saltmarsh", "produce")!.price > 3, "goods only Riverside grows run short too");

  until(45);
  assert.equal(m.employment("riverside")!.employed, workersBefore, "crews return when the rain ends");
  assert.ok(m.employmentHistory("riverside").some(l => l.changes.includes("Riverside Farms took on 5 workers.")));
  const all = m.history("saltmarsh", "grain").filter(r => r.at > 20 * TIME.DAY), top = Math.max(...all.map(r => r.price));
  assert.ok(m.price("saltmarsh", "grain") < top * 0.8, `prices ease once grain gets through again (${top} → ${m.price("saltmarsh", "grain")})`);
  assert.equal(m.explain("saltmarsh", "grain")!.shortage, 0);
});

test("a workshop depends on its inputs, and a fishery on a watched habitat loses catch in a storm", () => {
  const { world, m, saltmarsh, until } = setup();
  m.disrupt({ id: "road", target: { route: "river-road" }, factor: 0, until: 60 * TIME.DAY, cause: "Bridge collapse" });
  m.disrupt({ id: "blight", target: { producer: "plots" }, factor: 0, until: 60 * TIME.DAY, cause: "Blight" });
  until(12);
  const rations = m.history("saltmarsh", "rations").at(-1)!;
  assert.equal(rations.produced, 0);
  assert.ok(rations.causes.includes("Saltmarsh Provisioners short of grain: 0 available."));

  const flats = world.entities.create({ name: "Saltmarsh Flats", type: EntityType.HABITAT, habitatProfileId: "estuary", currentTime: 0, locationId: saltmarsh }).id;
  world.populations.watch(flats, { areaHa: 20 });
  m.addProducer({ id: "flats-fishers", marketId: "saltmarsh", name: "Flats Fishers", kind: "fishery", good: "fish", capacityPerDay: 40, workersNeeded: 1, capital: 500, siteId: flats });
  let stormDay: number | undefined;
  for (let d = 13; d <= 120 && stormDay === undefined; d++) {
    until(d);
    if (m.explain("saltmarsh", "fish")?.causes.some(c => c === "Storm at Saltmarsh Flats: Flats Fishers at 50%.")) stormDay = d;
  }
  assert.ok(stormDay, "a storm came within four months");
});

test("the same world runs the same way, and a reload changes nothing", () => {
  const a = setup(), b = setup();
  a.until(15); b.until(15);
  assert.deepEqual(a.m.history("saltmarsh", "grain"), b.m.history("saltmarsh", "grain"));
  const copy = WorldState.fromSnapshot(JSON.parse(a.world.toJSON()));
  new SimulationCoordinator(copy).advanceTo(30 * TIME.DAY);
  a.until(30);
  assert.deepEqual(copy.markets.history("saltmarsh", "grain"), a.m.history("saltmarsh", "grain"));
  assert.deepEqual(copy.markets.employment("riverside"), a.m.employment("riverside"));
  assert.deepEqual(copy.accounting.audit(), a.world.accounting.audit());
});
