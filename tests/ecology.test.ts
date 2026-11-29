import assert from "node:assert/strict";
import { test } from "node:test";

import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";

function setup() {
  const world = new WorldState({ name: "Coast", startDate: "2027-01-01T08:59:59Z", seed: 42 });
  const estuary = world.entities.create({
    name: "South Estuary", type: EntityType.HABITAT, habitatProfileId: "estuary", currentTime: 0
  });
  const pond = world.entities.create({
    name: "Inland Pond", type: EntityType.HABITAT, habitatProfileId: "freshwater-pond", currentTime: 0
  });
  const legacySite = world.entities.create({ name: "Legacy Site", type: EntityType.HABITAT, currentTime: 0 });
  return { world, estuary, pond, legacySite, simulation: new SimulationCoordinator(world) };
}

test("tide changes food at the world-clock boundary and keeps the site's cover", () => {
  const { world, estuary, simulation } = setup();
  const high = world.ecology.getFieldGuide(estuary.id)!;
  assert.equal(high.tide, "high");
  assert.deepEqual(high.availableFood, ["small fish", "aquatic larvae"]);

  simulation.advanceTo(1);
  const falling = world.ecology.getFieldGuide(estuary.id)!;
  assert.equal(falling.at, "2027-01-01T09:00:00.000Z");
  assert.equal(falling.tide, "falling");
  assert.ok(falling.availableFood.includes("shore invertebrates"));
  assert.deepEqual(falling.habitat.cover, high.habitat.cover);

  const low = world.ecology.getFieldGuide(estuary.id, new Date("2027-01-01T12:00:00Z"))!;
  assert.equal(low.tide, "low");
  assert.deepEqual(low.species.find(entry => entry.profile.id === "krabby")?.matchingFood, [
    "algae", "shore invertebrates"
  ]);
  assert.equal(world.ecology.getFieldGuide(estuary.id, new Date("2027-01-01T15:00:00Z"))?.tide, "rising");
  assert.equal(world.ecology.getFieldGuide(estuary.id, new Date("2027-01-01T18:00:00Z"))?.tide, "high");
});

test("planning handles overnight and split activity windows without spending time or RNG", () => {
  const { world, pond, simulation } = setup();
  const before = simulation.checkpoint();
  for (const [hour, wooper, poliwag] of [
    [0, true, false], [5, true, true], [7, false, true], [9, false, false],
    [16, false, true], [17, true, true], [20, true, false]
  ] as const) {
    const guide = world.ecology.getFieldGuide(pond.id, new Date(Date.UTC(2027, 0, 2, hour)))!;
    assert.equal(guide.tide, null);
    assert.deepEqual(guide.species.map(entry => [entry.profile.id, entry.withinActiveHours]), [
      ["wooper", wooper], ["poliwag", poliwag]
    ]);
  }
  assert.deepEqual(simulation.checkpoint(), before);
});

test("habitat profile links round-trip while unprofiled habitats remain usable", () => {
  const { world, estuary, legacySite, simulation } = setup();
  const restored = SimulationCoordinator.fromSnapshot(JSON.parse(JSON.stringify(simulation.checkpoint())));
  assert.deepEqual(restored.world.ecology.getFieldGuide(estuary.id), world.ecology.getFieldGuide(estuary.id));
  assert.equal(restored.world.ecology.getFieldGuide(legacySite.id), undefined);
  assert.equal(restored.world.entities.get(legacySite.id)?.type, EntityType.HABITAT);

  const guide = restored.world.ecology.getFieldGuide(estuary.id)!;
  guide.habitat.cover.length = 0;
  guide.species[0]!.profile.diet.length = 0;
  assert.deepEqual(restored.world.ecology.getFieldGuide(estuary.id), world.ecology.getFieldGuide(estuary.id));
});

test("world validation rejects broken habitat profile links", () => {
  const { estuary, simulation } = setup();
  const snapshot = simulation.checkpoint();
  const site = snapshot.entities.find(entity => entity.id === estuary.id)!;
  site.habitatProfileId = "missing";
  assert.throws(() => SimulationCoordinator.fromSnapshot(snapshot), /invalid habitat profile/);

  site.habitatProfileId = "estuary";
  site.type = EntityType.LOCATION;
  assert.throws(() => SimulationCoordinator.fromSnapshot(snapshot), /invalid habitat profile/);
});

test("seasonal habitat conditions and activity hours change at UTC month boundaries", () => {
  const { world, estuary, pond, simulation } = setup();
  const before = simulation.checkpoint();
  const guide = (date: string) => world.ecology.getFieldGuide(pond.id, new Date(date))!;
  assert.equal(guide("2028-02-29T23:59:59Z").season, "winter");
  assert.equal(guide("2028-03-01T00:00:00Z").season, "spring");
  assert.equal(guide("2027-12-01T00:00:00Z").season, "winter");
  assert.equal(guide("2027-01-01T00:00:00Z").season, "winter");

  const spring = guide("2027-05-31T08:00:00Z");
  const summer = guide("2027-06-01T08:00:00Z");
  assert.deepEqual(spring.availableFood, ["aquatic larvae", "algae", "freshwater snails"]);
  assert.deepEqual(summer.availableFood, ["algae"]);
  assert.deepEqual(summer.habitat.cover, ["overhanging banks"]);
  assert.equal(spring.species.find(entry => entry.profile.id === "poliwag")?.withinActiveHours, true);
  assert.equal(summer.species.find(entry => entry.profile.id === "poliwag")?.withinActiveHours, false);
  assert.equal(guide("2027-06-01T00:00:00Z").season, "summer");

  const autumn = world.ecology.getFieldGuide(estuary.id, new Date("2027-09-01T12:00:00Z"))!;
  assert.equal(autumn.season, "autumn");
  assert.equal(autumn.tide, "low");
  assert.deepEqual(autumn.habitat.tide?.foodByPhase.low, ["algae"]);
  assert.deepEqual(autumn.availableFood, ["small fish", "aquatic larvae", "algae"]);
  assert.deepEqual(simulation.checkpoint(), before);
});

test("lasting site changes apply over seasonal conditions after reload", () => {
  const { world, pond, simulation } = setup();
  world.ecology.scheduleHabitatChange(pond.id, 0, {
    unavailableFood: ["freshwater snails", "algae"],
    cover: []
  });
  simulation.advanceTo(0);
  const restored = SimulationCoordinator.fromSnapshot(simulation.checkpoint());
  const spring = restored.world.ecology.getFieldGuide(pond.id, new Date("2027-04-01T00:00:00Z"))!;
  const summer = restored.world.ecology.getFieldGuide(pond.id, new Date("2027-06-01T00:00:00Z"))!;
  assert.deepEqual(spring.availableFood, ["aquatic larvae"]);
  assert.deepEqual(summer.availableFood, []);
  assert.deepEqual(spring.habitat.cover, []);
  assert.deepEqual(summer.habitat.cover, []);
});
