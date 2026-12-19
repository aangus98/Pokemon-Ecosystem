import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { TIME } from "../engine/clock.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";

// Time zero is 09:00 on 1 April 2027. `date(m, d)` is 09:00 on that day in 2027 or early 2028.
const START = Date.UTC(2027, 3, 1, 9);
const date = (y: number, m: number, d: number) => (Date.UTC(y, m - 1, d, 9) - START) / 1000;

function setup(seed = 11) {
  const world = new WorldState({ name: "Populations", startDate: "2027-04-01T09:00:00Z", seed });
  const site = (name: string, profile: "estuary" | "freshwater-pond") => world.entities.create({ name, type: EntityType.HABITAT, habitatProfileId: profile, currentTime: 0 }).id;
  const estuary = site("South Estuary", "estuary"), pond = site("Mill Pond", "freshwater-pond");
  const simulation = new SimulationCoordinator(world);
  return { world, site, estuary, pond, until: (t: number) => simulation.advanceTo(t) };
}
function stock(s: ReturnType<typeof setup>) {
  s.world.populations.watch(s.estuary, { areaHa: 20 });
  s.world.populations.watch(s.pond, { areaHa: 10 });
  s.world.populations.populate(s.estuary, "wooper", { adults: 40 });
  s.world.populations.populate(s.pond, "poliwag", { adults: 30 });
  s.world.populations.populate(s.estuary, "krabby", { adults: 60 });
  s.world.populations.populate(s.estuary, "wingull", { adults: 20 });
}

test("wild populations follow the seasons on their own: food, breeding, deaths and migration", () => {
  const s = setup(), { world, estuary, pond, until } = s;
  stock(s);
  assert.deepEqual(json("../data/population-dynamics.json").sourceIds, ["living-world-design-register"]);

  // Seasonal food sets capacity: estuary shore invertebrates vanish in autumn; pond larvae in summer.
  const day = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d, 12));
  assert.equal(world.populations.capacity(estuary, "wooper", day(2027, 7, 1)), 80);
  assert.equal(world.populations.capacity(estuary, "wooper", day(2027, 10, 1)), 40);
  assert.equal(world.populations.capacity(pond, "poliwag", day(2027, 5, 1)), 100);
  assert.equal(world.populations.capacity(pond, "poliwag", day(2027, 7, 1)), 50);
  assert.equal(world.populations.capacity(pond, "krabby"), 0, "not a krabby habitat");

  until(date(2027, 8, 31));
  assert.deepEqual(world.populations.movements(), [], "no reason to move all summer");
  const summer = world.populations.population(estuary, "wooper")!;
  assert.ok(summer.young > 5 && summer.totals.births > 10, "spring young");

  // Autumn halves the estuary's food for wooper; the surplus moves to the pond.
  until(date(2027, 9, 10));
  const moved = world.populations.movements("wooper");
  assert.ok(moved.length > 0 && moved.every(m => m.from === estuary && m.to === pond && m.reason === "food"));
  assert.ok(moved[0]!.at >= date(2027, 9, 1) - 9 * TIME.HOUR, "the first move comes with the autumn change");
  assert.ok(world.populations.census(pond).some(e => e.speciesId === "wooper" && e.total > 0));

  // Wooper breed only in spring: nothing is born over winter, while deaths go on.
  until(date(2027, 12, 1));
  const dec = world.populations.population(estuary, "wooper")!.totals;
  until(date(2028, 2, 29));
  const mar = world.populations.population(estuary, "wooper")!.totals;
  assert.equal(mar.births, dec.births);
  assert.ok(mar.deaths.age > dec.deaths.age);
  assert.ok(mar.deaths.storm > 0, "storms take young");

  const months = world.populations.monthly();
  assert.deepEqual(months.map(m => m.date), ["2027-05-01", "2027-06-01", "2027-07-01", "2027-08-01", "2027-09-01", "2027-10-01", "2027-11-01", "2027-12-01", "2028-01-01", "2028-02-01"]);
  assert.ok(months.every(m => m.entries.every(e => e.total <= e.capacity * 1.5 + 10)), "populations stay near what the land supports");
});

const json = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));

test("disturbance drives animals out along links, and only to places with room", () => {
  const s = setup(), { world, estuary, pond, site, until } = s;
  const farPond = site("Far Pond", "freshwater-pond");
  world.populations.watch(estuary, { areaHa: 20, links: [pond] });
  world.populations.watch(pond, { areaHa: 10 });
  world.populations.watch(farPond, { areaHa: 10 });
  world.populations.populate(estuary, "wooper", { adults: 40 });
  world.populations.populate(estuary, "krabby", { adults: 60 });
  world.populations.disturb(estuary, { from: date(2027, 5, 10), until: date(2027, 5, 20), kind: "dredging" });

  until(date(2027, 5, 9));
  assert.deepEqual(world.populations.movements(), []);
  until(date(2027, 5, 21));
  const out = world.populations.movements();
  assert.ok(out.length > 0 && out.every(m => m.reason === "disturbance" && m.speciesId === "wooper" && m.to === pond), "wooper flee to the linked pond; krabby have nowhere to go");
  assert.ok(world.populations.census(farPond).length === 0, "the unlinked pond receives none");
  const pondWoopers = world.populations.population(pond, "wooper")!;
  assert.ok(pondWoopers.adults + pondWoopers.young <= world.populations.capacity(pond, "wooper") + 0.001, "no more than it has room for");
  assert.ok(world.populations.population(estuary, "wooper")!.totals.emigrated > 15);
  assert.equal(world.populations.isDisturbed(estuary), false, "over");
});

test("too many for the food starve back toward capacity, and a remnant dies out", () => {
  const s = setup(), { world, pond, until } = s;
  world.populations.watch(pond, { areaHa: 10 });
  world.populations.populate(pond, "poliwag", { adults: 300 });
  world.populations.populate(pond, "wooper", { adults: 0.3 });
  until(date(2027, 4, 2));
  assert.equal(world.populations.population(pond, "wooper")!.adults, 0, "too few to persist");
  until(date(2027, 5, 1));
  const p = world.populations.population(pond, "poliwag")!;
  assert.ok(p.totals.deaths.starvation > 100, `${p.totals.deaths.starvation} starved`);
  assert.ok(p.adults < 160 && p.adults > 100, `${p.adults} adults remain`);
  assert.equal(p.totals.births < 1, true, "no room to breed");
});

test("weather comes from the seed and the date, within the habitat's seasons", () => {
  const a = setup(4), b = setup(4), c = setup(5);
  for (const s of [a, b, c]) s.world.populations.watch(s.estuary, { areaHa: 1 });
  const days = Array.from({ length: 365 }, (_, i) => new Date(START + i * TIME.DAY * 1000));
  const wa = days.map(d => a.world.populations.weather(a.estuary, d)), wb = days.map(d => b.world.populations.weather(b.estuary, d));
  assert.deepEqual(wa, wb);
  assert.notDeepEqual(wa, days.map(d => c.world.populations.weather(c.estuary, d)));
  const range = { winter: [3, 10], spring: [8, 18], summer: [15, 26], autumn: [8, 18] } as const;
  assert.ok(wa.every(w => w.temperatureC >= range[w.season][0] - 4 && w.temperatureC <= range[w.season][1] + 4));
  const storms = wa.filter(w => w.storm).length;
  assert.ok(storms > 10 && storms < 60, `${storms} storm days`);
});

test("the same year whether watched, glanced at, or reloaded", () => {
  const run = (style: "straight" | "peek" | "reload") => {
    let s = setup(21);
    stock(s);
    for (let t = 0; t <= 300 * TIME.DAY; t += 7 * TIME.HOUR) {
      s.until(t);
      if (style === "peek") { s.world.populations.census(); s.world.populations.capacity(s.estuary, "wooper"); }
      if (style === "reload" && t === 147 * TIME.DAY) {
        const world = WorldState.fromSnapshot(JSON.parse(s.world.toJSON()));
        const simulation = new SimulationCoordinator(world);
        s = { ...s, world, until: (x: number) => simulation.advanceTo(x) };
      }
    }
    const name = (id: string) => s.world.entities.get(id)!.name;
    return { census: s.world.populations.census().map(e => ({ ...e, siteId: name(e.siteId) })), moves: s.world.populations.movements().map(m => ({ ...m, from: name(m.from), to: name(m.to) })) };
  };
  const straight = run("straight");
  assert.ok(straight.moves.length > 0);
  assert.deepEqual(run("peek"), straight);
  assert.deepEqual(run("reload"), straight);
});
