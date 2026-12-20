import assert from "node:assert/strict";
import { test } from "node:test";

import { TIME } from "../engine/clock.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";

// Time zero is 09:00 on 1 June 2027; midnight N falls at N days minus 9 hours.
const midnight = (n: number) => n * TIME.DAY - 9 * TIME.HOUR;

const OTHERS: [string, string, string][] = [
  ["ironvale", "Ironvale", "continental"], ["frostmere", "Frostmere", "subarctic"], ["coral", "Coral Isles", "tropical-island"],
  ["dustplain", "Dustplain", "semi-arid"], ["olive", "Olive Coast", "mediterranean"], ["cloudpeak", "Cloudpeak", "highland"], ["mossfen", "Mossfen", "temperate-maritime"]
];

function setup(o: { seed?: number; deltaDaily?: boolean } = {}) {
  const world = new WorldState({ name: "Nine regions", startDate: "2027-06-01T09:00:00Z", seed: o.seed ?? 7 });
  const loc = (name: string, within: string | null = null) => world.entities.create({ name, type: EntityType.LOCATION, currentTime: 0, locationId: within }).id;
  const harbour = loc("Harbour Reach"), delta = loc("Delta Lowlands");
  const home = loc("Home Town", harbour), riverside = loc("Riverside", delta), saltmarsh = loc("Saltmarsh", delta);
  const ada = world.entities.create({ name: "Ada", type: EntityType.HUMAN, currentTime: 0, locationId: home }).id;
  const governor = world.entities.create({ name: "Governor Quill", type: EntityType.HUMAN, currentTime: 0, locationId: saltmarsh }).id;
  world.setPlayer(ada);
  const r = world.regions;
  r.register({ id: "harbour", rootId: harbour, climate: "temperate-maritime" });
  r.register({ id: "delta", rootId: delta, climate: "monsoon", ...(o.deltaDaily ? { cadence: { ecologyDays: 1, marketsDays: 1 } } : {}) });
  const m = world.markets;
  m.openMarket({ id: "home", placeId: home, residents: 200, labourForce: 20, wage: 10, stock: { grain: 200 } });
  m.addProducer({ id: "home-farm", marketId: "home", name: "Home Farm", kind: "farm", good: "grain", capacityPerDay: 120, workersNeeded: 8, capital: 1_000 });
  m.openMarket({ id: "riverside", placeId: riverside, residents: 300, labourForce: 34, wage: 10, stock: { grain: 300, produce: 100 } });
  m.openMarket({ id: "saltmarsh", placeId: saltmarsh, residents: 500, labourForce: 31, wage: 10, stock: { grain: 200, fish: 100 } });
  m.addProducer({ id: "riverside-farms", marketId: "riverside", name: "Riverside Farms", kind: "farm", good: "grain", capacityPerDay: 420, workersNeeded: 20, capital: 2_000 });
  m.addProducer({ id: "orchard", marketId: "riverside", name: "Riverside Orchard", kind: "farm", good: "produce", capacityPerDay: 330, workersNeeded: 10, capital: 1_000 });
  m.addProducer({ id: "fishers", marketId: "saltmarsh", name: "Saltmarsh Fishers", kind: "fishery", good: "fish", capacityPerDay: 130, workersNeeded: 15, capital: 2_000 });
  m.addProducer({ id: "plots", marketId: "saltmarsh", name: "Saltmarsh Plots", kind: "farm", good: "grain", capacityPerDay: 60, workersNeeded: 8, capital: 800 });
  m.connect({ id: "river-road", name: "River road", a: "riverside", b: "saltmarsh", days: 2, capacityPerDay: 400, costPerUnit: 1 });
  const flats = world.entities.create({ name: "Delta Mudflats", type: EntityType.HABITAT, habitatProfileId: "estuary", currentTime: 0, locationId: saltmarsh }).id;
  world.populations.watch(flats, { areaHa: 20 });
  world.populations.populate(flats, "krabby", { adults: 120 });
  m.addProducer({ id: "flats-fishers", marketId: "saltmarsh", name: "Flats Fishers", kind: "fishery", good: "fish", capacityPerDay: 40, workersNeeded: 1, capital: 500, siteId: flats });
  for (const [id, name, climate] of OTHERS) {
    const root = loc(name), town = loc(`${name} Town`, root);
    r.register({ id, rootId: root, climate });
    m.openMarket({ id: `${id}-market`, placeId: town, residents: 150, labourForce: 12, wage: 10, stock: { grain: 150 } });
    m.addProducer({ id: `${id}-farm`, marketId: `${id}-market`, name: `${name} Farm`, kind: "farm", good: "grain", capacityPerDay: 90, workersNeeded: 6, capital: 800 });
  }
  const until = (t: number) => new SimulationCoordinator(world).advanceTo(t);
  return { world, r, m, harbour, delta, home, riverside, saltmarsh, flats, ada, governor, until };
}

test("the world has nine regions, each a top-level place with a climate, and the player's region is the focus", () => {
  const { world, r, harbour, home, saltmarsh, ada } = setup();
  assert.equal(r.list().length, 9);
  const extra = world.entities.create({ name: "Tenth Land", type: EntityType.LOCATION, currentTime: 0, locationId: null }).id;
  assert.throws(() => r.register({ id: "tenth", rootId: extra, climate: "monsoon" }), /nine regions/);
  assert.throws(() => r.register({ id: "harbour-two", rootId: harbour, climate: "monsoon" }), /new lowercase ID|already a region|nine/);
  assert.equal(r.regionOf(saltmarsh)!.id, "delta");
  assert.equal(r.regionOf(ada)!.id, "harbour");
  assert.equal(r.focus()!.id, "harbour");
  assert.deepEqual(r.cadenceOf("harbour"), { weatherHours: 6, ecologyDays: 1, marketsDays: 1, institutionsDays: 1 });
  assert.deepEqual(r.cadenceOf("delta"), { weatherHours: 24, ecologyDays: 7, marketsDays: 7, institutionsDays: 7 });
  assert.equal(r.cadence("markets", saltmarsh), 7);
  assert.equal(r.cadence("markets", home), 1);
  assert.throws(() => r.setCadence("delta", { weatherHours: 5 }), /every 1, 2, 3, 4, 6, 8, 12 or 24 hours/);
  assert.throws(() => r.setCadence("delta", { marketsDays: 0 }), /1 to 28 days/);
  assert.equal(r.setCadence("delta", { institutionsDays: 2 }).cadence.institutionsDays, 2);
});

test("weather follows the seed, the region and the date: the focus is read every six hours, remote regions daily", () => {
  const a = setup(), b = setup();
  const outlook = a.r.outlook("delta", 21);
  a.until(midnight(20)); b.until(midnight(20));
  assert.deepEqual(a.r.weather("delta"), b.r.weather("delta"), "the same world sees the same weather");
  assert.notDeepEqual(a.r.weather("delta").map(x => x.rainMm), a.r.weather("ironvale").map(x => x.rainMm), "each region has its own");
  const delta = a.r.weather("delta");
  assert.ok(delta.every(x => x.hours === 24) && delta.length === 20);
  for (const reading of delta) {
    const date = new Date(Date.UTC(2027, 5, 1, 9) + reading.at * 1000).toISOString().slice(0, 10);
    assert.equal(reading.rainMm, outlook.find(d => d.date === date)!.rainMm, "the outlook came true");
  }
  const harbour = a.r.weather("harbour").filter(x => x.at >= midnight(2));
  assert.ok(harbour.every(x => x.hours === 6) && harbour.length === 4 * 18 + 1);
  const day = (n: number) => harbour.filter(x => x.at >= midnight(n) && x.at < midnight(n + 1)).reduce((s, x) => s + x.rainMm, 0);
  for (let n = 2; n < 19; n++) {
    const date = new Date(Date.UTC(2027, 5, n + 1)).toISOString().slice(0, 10);
    assert.ok(Math.abs(day(n) - a.r.dayWeather("harbour", date).rainMm) <= 0.2, "the six-hour readings add up to the day");
  }
  const other = setup({ seed: 8 });
  assert.notDeepEqual(other.r.outlook("delta", 20), outlook);
});

test("a remote region's markets and wildlife wait, then catch up with the same results as stepping daily", () => {
  const weekly = setup(), daily = setup({ deltaDaily: true });
  weekly.until(midnight(25)); daily.until(midnight(25));
  assert.equal(weekly.m.steppedTo("riverside"), midnight(21), "Delta last caught up on the 21st night");
  assert.equal(daily.m.steppedTo("riverside"), midnight(25));
  assert.equal(weekly.m.steppedTo("home"), midnight(25), "the player's region steps daily");
  assert.equal(weekly.world.populations.steppedTo(weekly.flats), midnight(21));
  weekly.until(midnight(28)); daily.until(midnight(28));
  for (const id of ["riverside", "saltmarsh"]) for (const g of ["grain", "fish", "produce"])
    assert.deepEqual(weekly.m.history(id, g), daily.m.history(id, g), `${g} at ${id} matches`);
  assert.deepEqual(weekly.m.employmentHistory("riverside"), daily.m.employmentHistory("riverside"));
  const { siteId: _w, ...wild } = weekly.world.populations.population(weekly.flats, "krabby")!, { siteId: _d, ...tame } = daily.world.populations.population(daily.flats, "krabby")!;
  assert.deepEqual(wild, tame);
  for (const w of [weekly, daily]) assert.equal(w.world.accounting.audit().balanced, true);
  const days = (w: typeof weekly) => [...new Set(w.world.accounting.transactions({ cause: "markets" }).map(t => t.memo).filter(x => x.startsWith("Market day")))].sort();
  assert.deepEqual(days(weekly), days(daily), "every market day is posted, late or not");
  assert.equal(days(weekly).length, 28);

  weekly.until(midnight(30) + 10 * TIME.HOUR);
  assert.equal(weekly.m.steppedTo("saltmarsh"), midnight(28));
  assert.equal(weekly.r.sync("delta") >= 2, true);
  assert.equal(weekly.m.steppedTo("saltmarsh"), midnight(30), "brought up to date on request");
  weekly.until(midnight(33) + 2 * TIME.HOUR);
  assert.equal(weekly.m.steppedTo("saltmarsh"), midnight(30), "waiting again: next due a week after the sync");
  weekly.world.entities.update(weekly.ada, { locationId: weekly.saltmarsh }, weekly.world.getTime());
  weekly.until(midnight(33) + 3 * TIME.HOUR);
  assert.equal(weekly.r.focus()!.id, "delta");
  assert.equal(weekly.m.steppedTo("saltmarsh"), midnight(33), "a region the player enters is brought up to date at once");
  assert.deepEqual(weekly.r.cadenceOf("harbour").marketsDays, 7, "and the region left behind goes remote");
});

test("Phase II.9 exit: rain in a remote region floods habitat and farmland, moves prices and jobs, and its government responds, with balanced accounts", () => {
  const { world, r, m, saltmarsh, delta, governor, flats, until } = setup();
  world.organizations.found({ id: "delta-province", name: "Delta Provincial Government", kind: "government", seatId: saltmarsh, jurisdictionId: delta, leaderId: governor, leaderTitle: "Governor" });
  world.governance.grantCharter("delta-province", { competences: ["price-cap", "export-ban"], decision: "executive" }, governor);
  r.setCadence("delta", { institutionsDays: 1 });
  until(midnight(10));
  const normal = m.goods().find(g => g.id === "grain")!.basePrice;
  world.governance.standingOrder({ id: "grain-watch", orgId: "delta-province", trigger: { kind: "price-above", marketId: "saltmarsh", good: "grain", ratio: 1.5 },
    policy: { title: "Emergency grain price cap", kind: "price-cap", value: { good: "grain", max: 6.5 } }, minDays: 5 }, governor);
  const first = r.outlook("delta", 60).find(d => d.heavy)!;
  assert.ok(first, "the monsoon brings heavy rain");
  until(midnight(60));

  // Rain → flood, with each effect stated.
  const flood = r.floods("delta").find(f => f.date === first.date)!;
  assert.equal(flood.cause, `Heavy rain in Delta Lowlands (${first.rainMm} mm)`);
  assert.ok(flood.effects.some(e => /^Farmland at Riverside at \d+% for \d+ days\.$/.test(e)));
  assert.ok(flood.effects.some(e => /^River road closed for \d+ days?\.$/.test(e)));
  assert.ok(flood.effects.includes(`Delta Mudflats flooded for ${flood.days} days.`));
  assert.equal(r.floods("harbour").every(f => f.regionId === "harbour"), true);

  // → habitat and farmland produce less, traced to the rain.
  const fish = m.history("saltmarsh", "fish").filter(x => x.at > flood.at);
  assert.ok(fish.some(x => x.causes.includes("Delta Mudflats disturbed (flooding after heavy rain in Delta Lowlands): Flats Fishers at 50%.")));
  const grain = m.history("riverside", "grain").filter(x => x.at > flood.at);
  assert.ok(grain.some(x => x.causes.some(c => c.startsWith(`${flood.cause} flooded farmland: Riverside Farms at`))));
  assert.ok(m.history("saltmarsh", "grain").some(x => x.causes.includes(`${flood.cause} washed out the road: River road closed.`)));

  // → prices and employment shift.
  const peak = Math.max(...m.history("saltmarsh", "grain").filter(x => x.at > flood.at).map(x => x.price));
  assert.ok(peak >= normal * 1.5, `grain at Saltmarsh rose to ${peak} against a normal ${normal}`);
  assert.ok(m.employmentHistory("riverside").some(l => l.changes.some(c => c.startsWith("Riverside Farms stood down") && c.includes("Heavy rain in Delta Lowlands"))));

  // → the institution responds within its jurisdiction.
  const enacted = world.governance.record("delta-province").find(l => l.event.startsWith('Standing order grain-watch enacted "Emergency grain price cap"'))!;
  assert.ok(enacted && enacted.at > flood.at, "the province acted after the flood");
  assert.match(enacted.event, /Grain at Saltmarsh costs [\d.]+ \([\d.]+× normal\)/);
  assert.ok(m.history("saltmarsh", "grain").some(x => x.causes.includes("Price cap of 6.5 (Delta Provincial Government).")));
  assert.ok(!m.history("home", "grain").some(x => x.causes.some(c => c.includes("Delta"))), "the cap stops at the provincial border");

  // Meanwhile every region advanced on its own, with balanced accounts.
  assert.equal(world.regions.focus()!.id, "harbour");
  for (const s of r.status()) {
    assert.ok(s.lastReading !== null && s.lastReading >= midnight(59), `${s.name} has weather`);
    assert.ok(s.marketsSteppedTo !== null && s.marketsSteppedTo >= midnight(53), `${s.name}'s markets advanced`);
  }
  assert.ok(world.populations.census(flats).length > 0);
  const audit = world.accounting.audit();
  assert.equal(audit.balanced, true);
  assert.deepEqual(audit.unbalanced, []);
});

test("regions save and reload, and the world goes on as it would have", () => {
  const a = setup(), b = setup();
  a.until(midnight(12) + 5 * TIME.HOUR); b.until(midnight(12) + 5 * TIME.HOUR);
  const copy = WorldState.fromSnapshot(JSON.parse(b.world.toJSON()));
  assert.deepEqual(copy.regions.exportSnapshot(), b.r.exportSnapshot());
  a.until(midnight(30));
  new SimulationCoordinator(copy).advanceTo(midnight(30));
  assert.deepEqual(copy.regions.weather("delta"), a.r.weather("delta"));
  assert.deepEqual(copy.regions.floods(), a.r.floods());
  assert.deepEqual(copy.markets.history("saltmarsh", "grain"), a.m.history("saltmarsh", "grain"));
  assert.equal(copy.markets.steppedTo("riverside"), a.m.steppedTo("riverside"));
});
