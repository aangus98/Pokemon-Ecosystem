import assert from "node:assert/strict";
import { test } from "node:test";

import { TIME } from "../engine/clock.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";

function setup() {
  const world = new WorldState({ name: "Coastal Reserve", startDate: "2027-01-01T06:00:00Z", seed: 42 });
  const estuary = world.entities.create({
    name: "Estuary", type: EntityType.HABITAT, habitatProfileId: "estuary", currentTime: 0
  });
  const pond = world.entities.create({
    name: "Pond", type: EntityType.HABITAT, habitatProfileId: "freshwater-pond", currentTime: 0
  });
  const observer = world.entities.create({
    name: "Observer", type: EntityType.HUMAN, locationId: estuary.id, currentTime: 0
  });
  function track(count: number, locationId = estuary.id): string[] {
    return Array.from({ length: count }, () => {
      const pokemon = world.entities.create({
        name: "Wild Wooper", type: EntityType.POKEMON, locationId, currentTime: world.getTime()
      });
      world.wildlife.track(pokemon.id, "wooper", [estuary.id, pond.id]);
      return pokemon.id;
    });
  }
  return { world, estuary, pond, observer, track, simulation: new SimulationCoordinator(world) };
}

test("daily population movement responds to cover loss and changes sightings on repeat visits", () => {
  const { world, estuary, pond, observer, track, simulation } = setup();
  const individuals = track(4);
  world.ecology.scheduleHabitatChange(estuary.id, TIME.DAY, { unavailableFood: [], cover: [] });
  world.wildlife.schedulePopulationReview("wooper", TIME.DAY);

  const look = (sim: SimulationCoordinator) => {
    assert.equal(sim.submitAction({
      kind: "survey", actorId: observer.id, durationSeconds: TIME.QUARTER_HOUR
    }).status, "succeeded");
    const interval = sim.world.actions.getSurveyNotes(observer.id).at(-1)?.intervals[0];
    assert.equal(interval?.status, "completed");
    return interval.evidence.filter(evidence => evidence.kind === "sighting").length;
  };

  assert.equal(look(simulation), 4);
  const reload = SimulationCoordinator.fromSnapshot(JSON.parse(world.toJSON()));
  reload.advanceTo(TIME.DAY);
  assert.equal(reload.world.wildlife.getLocalAbundance(estuary.id, "wooper"), 3);
  assert.equal(reload.world.wildlife.getLocalAbundance(pond.id, "wooper"), 1);
  assert.equal(look(reload), 3);
  const evidence = reload.world.actions.getSurveyNotes(observer.id).at(-1)?.intervals[0];
  assert.equal(evidence?.status, "completed");
  assert.ok(evidence.evidence.some(entry => entry.kind === "sign" && entry.speciesId === "wooper"));

  const again = SimulationCoordinator.fromSnapshot(JSON.parse(reload.world.toJSON()));
  again.advanceTo(2 * TIME.DAY);
  assert.equal(look(again), 2);
  assert.equal(again.world.wildlife.getLocalAbundance(pond.id, "wooper"), 2);
  assert.equal(again.world.wildlife.getLocalAbundance(estuary.id, "wooper"), 2);
  assert.equal(again.world.entities.getByType(EntityType.POKEMON).length, individuals.length);
  simulation.advanceTo(TIME.DAY);
  look(simulation);
  simulation.advanceTo(2 * TIME.DAY);
  look(simulation);
  assert.deepEqual(again.checkpoint(), simulation.checkpoint());
});

test("population reviews leave wildlife in place when destinations are crowded or disturbed", () => {
  const { world, estuary, pond, track, simulation } = setup();
  track(3);
  track(3, pond.id);
  world.ecology.scheduleHabitatChange(estuary.id, 0, { unavailableFood: [], cover: [] });
  world.wildlife.schedulePopulationReview("wooper", 0);
  assert.throws(() => world.wildlife.schedulePopulationReview("wooper", 0), /already/);
  simulation.advanceTo(0);

  world.ecology.scheduleHabitatChange(pond.id, TIME.DAY, {
    unavailableFood: [], cover: ["plants", "banks", "reeds"]
  });
  // One space opens on the same day the destination is disturbed.
  world.wildlife.scheduleDisturbance(pond.id, TIME.DAY, TIME.HOUR);
  const results = [0, TIME.DAY].map(at => {
    simulation.advanceTo(at);
    return world.events.getHistory().find(record =>
      record.processedAt === at && record.event.type === "wildlife.population-review"
    );
  });
  assert.ok(results.every(record => record?.outcome === "completed" && record.result === undefined));
});

test("site changes remove food across tide phases and defaults can be restored", () => {
  const { world, estuary, simulation } = setup();
  const unaffected = world.entities.create({
    name: "Other estuary", type: EntityType.HABITAT, habitatProfileId: "estuary", currentTime: 0
  });
  const low = new Date("2027-01-01T12:00:00Z");
  world.ecology.scheduleHabitatChange(estuary.id, 0, {
    unavailableFood: ["shore invertebrates", "aquatic larvae"], cover: ["driftwood"]
  });
  world.ecology.scheduleHabitatChange(estuary.id, TIME.DAY, { unavailableFood: [], cover: null });
  simulation.advanceTo(0);
  assert.deepEqual(world.ecology.getFieldGuide(estuary.id, low)?.availableFood, ["small fish", "algae"]);
  assert.deepEqual(world.ecology.getFieldGuide(estuary.id, low)?.habitat.cover, ["driftwood"]);
  assert.ok(world.ecology.getFieldGuide(unaffected.id, low)?.availableFood.includes("shore invertebrates"));
  simulation.advanceTo(TIME.DAY);
  assert.deepEqual(world.ecology.getFieldGuide(estuary.id, low), world.ecology.getFieldGuide(unaffected.id, low));
});
