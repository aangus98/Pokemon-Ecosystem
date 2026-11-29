import assert from "node:assert/strict";
import { test } from "node:test";

import { TIME } from "../engine/clock.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityStatus, EntityType } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";

function setup(startDate = "2027-01-01T06:00:00Z") {
  const world = new WorldState({ name: "Coastal Reserve", startDate, seed: 42 });
  const estuary = world.entities.create({
    name: "South Estuary", type: EntityType.HABITAT, habitatProfileId: "estuary", currentTime: 0
  });
  const pond = world.entities.create({
    name: "Inland Pond", type: EntityType.HABITAT, habitatProfileId: "freshwater-pond", currentTime: 0
  });
  function pokemon(name: string, locationId = estuary.id) {
    return world.entities.create({ name, locationId, type: EntityType.POKEMON, currentTime: world.getTime() });
  }
  return { world, estuary, pond, pokemon, simulation: new SimulationCoordinator(world) };
}

test("wildlife uses activity hours and tide-dependent food as time advances", () => {
  const { world, estuary, pond, pokemon, simulation } = setup();
  const wooper = pokemon("Wooper");
  const krabby = pokemon("Krabby");
  world.wildlife.track(wooper.id, "wooper", [estuary.id, pond.id]);
  world.wildlife.track(krabby.id, "krabby", [estuary.id]);
  const random = world.random.exportSnapshot();

  simulation.advanceTo(0);
  assert.deepEqual(world.wildlife.getLastBehavior(wooper.id), {
    at: 0, speciesId: "wooper", kind: "foraging", locationId: estuary.id, food: ["aquatic larvae"]
  });
  simulation.advanceTo(TIME.HOUR);
  assert.equal(world.wildlife.getLastBehavior(wooper.id)?.kind, "resting");
  assert.equal(world.wildlife.getLastBehavior(krabby.id)?.kind, "resting");

  simulation.advanceTo(3 * TIME.HOUR);
  assert.deepEqual(world.wildlife.getLastBehavior(krabby.id), {
    at: 3 * TIME.HOUR, speciesId: "krabby", kind: "foraging", locationId: estuary.id, food: ["shore invertebrates"]
  });
  assert.deepEqual(world.random.exportSnapshot(), random);
});

test("a disturbance moves wildlife into quiet refuge or makes it shelter until expiry", () => {
  const { world, estuary, pond, pokemon, simulation } = setup("2027-01-01T17:00:00Z");
  const wooper = pokemon("Wooper");
  const krabby = pokemon("Krabby");
  world.wildlife.track(wooper.id, "wooper", [estuary.id, pond.id]);
  world.wildlife.track(krabby.id, "krabby", [estuary.id]);
  world.wildlife.scheduleDisturbance(estuary.id, TIME.HOUR, TIME.HOUR);
  simulation.advanceTo(0);
  assert.equal(world.wildlife.getLastBehavior(wooper.id)?.kind, "foraging");

  const reload = SimulationCoordinator.fromSnapshot(JSON.parse(JSON.stringify(simulation.checkpoint())));
  reload.advanceTo(TIME.HOUR);
  assert.equal(reload.world.entities.get(wooper.id)?.locationId, pond.id);
  assert.deepEqual(reload.world.wildlife.getLastBehavior(wooper.id), {
    at: TIME.HOUR, speciesId: "wooper", kind: "moving", locationId: pond.id, fromLocationId: estuary.id, reason: "disturbance"
  });
  assert.deepEqual(reload.world.wildlife.getLastBehavior(krabby.id), {
    at: TIME.HOUR, speciesId: "krabby", kind: "sheltering", locationId: estuary.id, cover: ["reed beds", "rock crevices"]
  });

  reload.advanceTo(2 * TIME.HOUR);
  assert.equal(reload.world.wildlife.getLastBehavior(wooper.id)?.kind, "foraging");
  assert.equal(reload.world.wildlife.getLastBehavior(krabby.id)?.kind, "resting");
  simulation.advanceTo(2 * TIME.HOUR);
  assert.deepEqual(reload.checkpoint(), simulation.checkpoint());
});

test("wildlife moves for better food, then leaves when its destination closes", () => {
  const { world, estuary, pond, pokemon, simulation } = setup("2027-01-01T00:00:00Z");
  const wooper = pokemon("Wooper", pond.id);
  world.wildlife.track(wooper.id, "wooper", [pond.id, estuary.id]);

  simulation.advanceTo(0);
  assert.deepEqual(world.wildlife.getLastBehavior(wooper.id), {
    at: 0, speciesId: "wooper", kind: "moving", locationId: estuary.id, fromLocationId: pond.id, reason: "food"
  });
  world.entities.setStatus(estuary.id, EntityStatus.INACTIVE, world.getTime());
  simulation.advanceTo(TIME.HOUR);
  assert.deepEqual(world.wildlife.getLastBehavior(wooper.id), {
    at: TIME.HOUR, speciesId: "wooper", kind: "moving", locationId: pond.id, fromLocationId: estuary.id, reason: "site-unavailable"
  });

  world.entities.setStatus(wooper.id, EntityStatus.DECEASED, world.getTime());
  assert.equal(simulation.advanceTo(2 * TIME.HOUR).processed[0]?.outcome, "skipped");
  assert.equal(world.wildlife.getLastBehavior(wooper.id)?.at, TIME.HOUR);
  assert.deepEqual(world.events.getPending(), []);
});

test("invalid wildlife registrations and disturbance windows leave the queue unchanged", () => {
  const { world, estuary, pond, pokemon, simulation } = setup();
  const krabby = pokemon("Krabby");
  const initial = simulation.checkpoint();
  assert.throws(() => world.wildlife.track(krabby.id, "missing", [estuary.id]), /species/);
  assert.throws(() => world.wildlife.track(krabby.id, "krabby", [estuary.id, pond.id]), /habitats/);
  assert.throws(() => world.wildlife.track(krabby.id, "krabby", [estuary.id, estuary.id]), /habitats/);
  assert.throws(() => world.wildlife.scheduleDisturbance(estuary.id, 0, 0), /duration/);
  assert.deepEqual(simulation.checkpoint(), initial);

  world.wildlife.track(krabby.id, "krabby", [estuary.id]);
  assert.throws(() => world.wildlife.track(krabby.id, "krabby", [estuary.id]), /already tracked/);
  assert.equal(world.events.getPending().length, 1);
});

test("wildlife relocates on its next behavior check when seasonal food disappears", () => {
  const { world, estuary, pond, pokemon, simulation } = setup("2027-05-31T23:00:00Z");
  const wooper = pokemon("Wooper", pond.id);
  world.wildlife.track(wooper.id, "wooper", [pond.id, estuary.id]);
  simulation.advanceTo(0);
  assert.deepEqual(world.wildlife.getLastBehavior(wooper.id), {
    at: 0, speciesId: "wooper", kind: "foraging", locationId: pond.id,
    food: ["aquatic larvae", "freshwater snails"]
  });

  const restored = SimulationCoordinator.fromSnapshot(simulation.checkpoint());
  restored.advanceTo(2 * TIME.HOUR);
  assert.equal(restored.world.entities.get(wooper.id)?.locationId, estuary.id);
  assert.equal(restored.world.wildlife.getLastBehavior(wooper.id)?.kind, "foraging");
  assert.ok(restored.world.events.getHistory().some(record =>
    record.processedAt === TIME.HOUR && record.event.entityIds[0] === wooper.id &&
    typeof record.result === "object" && record.result !== null &&
    !Array.isArray(record.result) && record.result.kind === "moving" && record.result.reason === "food"
  ));
  simulation.advanceTo(2 * TIME.HOUR);
  assert.deepEqual(restored.checkpoint(), simulation.checkpoint());
});
