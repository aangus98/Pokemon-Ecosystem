import assert from "node:assert/strict";
import { test } from "node:test";

import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityStatus, EntityType } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";

function setup() {
  const world = new WorldState({ name: "Coastal region", startDate: "2027-01-01", seed: 42 });
  const office = world.entities.create({ name: "Survey Office", type: EntityType.LOCATION, currentTime: 0 });
  const estuary = world.entities.create({ name: "Estuary", type: EntityType.HABITAT, currentTime: 0 });
  const pond = world.entities.create({ name: "Pond", type: EntityType.HABITAT, currentTime: 0 });
  const player = world.entities.create({
    name: "Researcher", type: EntityType.HUMAN, locationId: office.id, currentTime: 0
  });
  world.setPlayer(player.id);
  world.routes.add({ originId: office.id, destinationId: estuary.id, durationSeconds: 1500 });
  world.routes.add({ originId: estuary.id, destinationId: pond.id, durationSeconds: 1800 });
  return { world, office, estuary, pond, player, simulation: new SimulationCoordinator(world) };
}

test("travel follows direct routes and uses the configured times", () => {
  const { world, office, estuary, pond, player, simulation } = setup();
  const before = simulation.checkpoint();
  assert.deepEqual(world.routes.getRoutesFrom(office.id), [
    { originId: office.id, destinationId: estuary.id, durationSeconds: 1500 }
  ]);
  const shortcut = simulation.travelTo(player.id, pond.id);
  assert.equal(shortcut.status, "rejected");
  assert.deepEqual(simulation.checkpoint(), before);

  assert.equal(simulation.travelTo(player.id, estuary.id).status, "succeeded");
  assert.equal(world.getTime(), 1500);
  assert.equal(world.getPlayer()?.locationId, estuary.id);
  assert.equal(simulation.travelTo(player.id, office.id).status, "rejected");
  assert.equal(simulation.travelTo(player.id, pond.id).status, "succeeded");
  assert.equal(world.getTime(), 3300);
  assert.equal(world.getPlayer()?.locationId, pond.id);
  assert.equal(world.random.getDrawCount(), 0);
});

test("regional travel resumes after reload and stops if the destination closes", () => {
  const { world, office, estuary, player, simulation } = setup();
  const notice = world.events.schedule({
    type: "trail-notice", kind: "scheduled", dueAt: 600, priority: 3, requiresPlayer: true
  });
  const trip = simulation.travelTo(player.id, estuary.id);
  assert.equal(trip.status, "interrupted");
  assert.equal(world.getTime(), 600);

  const snapshot = JSON.parse(JSON.stringify(simulation.checkpoint()));
  const restored = SimulationCoordinator.fromSnapshot(snapshot);
  assert.deepEqual(restored.checkpoint(), snapshot);
  restored.registerEventHandler("trail-notice", { execute: () => {} });
  restored.acknowledgeEvent(notice.id);
  assert.equal(restored.resumeAction().status, "succeeded");
  assert.equal(restored.world.getTime(), 1500);
  assert.equal(restored.world.getPlayer()?.locationId, estuary.id);

  const closed = SimulationCoordinator.fromSnapshot(snapshot);
  closed.registerEventHandler("trail-notice", {
    execute: () => closed.world.entities.setStatus(estuary.id, EntityStatus.INACTIVE, closed.world.getTime())
  });
  const decision = closed.acknowledgeEvent(notice.id);
  assert.equal(decision.blockedAction?.status, "blocked");
  assert.equal(decision.blockedAction?.elapsedSeconds, 600);
  assert.equal(closed.world.getPlayer()?.locationId, office.id);
});

test("invalid route definitions leave the network intact and older saves load without routes", () => {
  const { world, office, estuary, player, simulation } = setup();
  const snapshot = simulation.checkpoint();
  const route = { originId: office.id, destinationId: estuary.id, durationSeconds: 1500 };
  assert.throws(() => world.routes.add(route), /already exists/);
  assert.throws(() => world.routes.add({ ...route, originId: player.id }), /distinct locations/);
  assert.throws(() => world.routes.add({ ...route, destinationId: office.id }), /distinct locations/);
  assert.throws(() => world.routes.add({ ...route, durationSeconds: 0 }), /positive duration/);
  assert.deepEqual(simulation.checkpoint(), snapshot);

  delete snapshot.routes;
  const restored = SimulationCoordinator.fromSnapshot(snapshot);
  assert.deepEqual(restored.world.routes.getRoutesFrom(office.id), []);
  assert.equal(restored.submitAction({
    kind: "move", actorId: player.id, destinationId: estuary.id, durationSeconds: 1200
  }).status, "succeeded");
});
