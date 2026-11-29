import assert from "node:assert/strict";
import { test } from "node:test";

import { TIME } from "../engine/clock.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";

function setup() {
  const world = new WorldState({ name: "Estuary", startDate: "2027-01-01T09:00:00Z" });
  const office = world.entities.create({ name: "Survey office", type: EntityType.LOCATION, currentTime: 0 });
  const estuary = world.entities.create({ name: "Estuary", type: EntityType.HABITAT, currentTime: 0 });
  const human = (name: string) => world.entities.create({
    name, locationId: office.id, type: EntityType.HUMAN, currentTime: 0
  }).id;
  const player = human("Researcher");
  const caretaker = human("Caretaker");
  const reviewer = human("Reviewer");
  world.setPlayer(player);
  const terms = {
    scope: "companion care", description: "Help prepare the companion's meal",
    locationId: estuary.id, deadline: TIME.HOUR
  };
  return { world, simulation: new SimulationCoordinator(world), office, estuary, player, caretaker, reviewer, terms };
}

test("keeping a promise on its deadline improves reliability only for its recipient and scope", () => {
  const { world, simulation, estuary, player, caretaker, reviewer, terms } = setup();
  const promise = world.relationships.makePromise(player, caretaker, terms);
  assert.equal(world.relationships.getRelationship(caretaker, player, terms.scope).reliability, "neutral");
  assert.throws(() => world.relationships.fulfillPromise(promise.id), /agreed location/);
  world.humanRoutines.scheduleDaily(caretaker, [
    { timeOfDay: 10 * TIME.HOUR, locationId: estuary.id, activity: "Meet the researcher" }
  ]);
  const arrival = simulation.submitAction({
    kind: "move", actorId: player, destinationId: estuary.id, durationSeconds: terms.deadline
  });
  assert.equal(arrival.status, "succeeded");
  assert.equal(world.relationships.getPromise(promise.id)?.status, "pending");
  const kept = world.relationships.fulfillPromise(promise.id);
  assert.equal(kept.status, "kept");
  assert.equal(kept.resolvedAt, terms.deadline);

  const restored = SimulationCoordinator.fromSnapshot(JSON.parse(world.toJSON()));
  restored.advanceTo(terms.deadline + 1);
  assert.deepEqual(restored.world.relationships.fulfillPromise(promise.id), kept);
  const trust = restored.world.relationships.getRelationship(caretaker, player, terms.scope);
  assert.equal(trust.reliability, "reliable");
  assert.equal(trust.rapport, "neutral");
  assert.deepEqual(trust.promises, [kept]);
  assert.equal(restored.world.relationships.getRelationship(caretaker, player, "field research").reliability, "neutral");
  assert.equal(restored.world.relationships.getRelationship(player, caretaker, terms.scope).reliability, "neutral");
  assert.equal(restored.world.relationships.getRelationship(reviewer, player, terms.scope).reliability, "neutral");
});

test("a pending promise expires once after reload and stays in history after a new agreement", () => {
  const { world, simulation, office, caretaker, player, terms } = setup();
  const agreement = { ...terms, locationId: office.id };
  const promise = world.relationships.makePromise(caretaker, player, agreement);
  world.humanRoutines.scheduleUrgentCare(caretaker, {
    dueAt: TIME.HOUR / 2, durationSeconds: TIME.HOUR,
    locationId: office.id, activity: "Attend to another animal"
  });
  simulation.advanceTo(terms.deadline);

  const restored = SimulationCoordinator.fromSnapshot(JSON.parse(world.toJSON()));
  const timedOut = restored.advanceTo(terms.deadline + 1);
  assert.equal(timedOut.processed[0]?.event.id, promise.id);
  assert.deepEqual(timedOut.processed[0]?.result, { promiseId: promise.id, status: "missed" });
  assert.equal(restored.world.relationships.getPromise(promise.id)?.resolvedAt, terms.deadline + 1);
  assert.equal(restored.advanceTo(terms.deadline + 1).processed.length, 0);
  assert.throws(() => restored.world.relationships.fulfillPromise(promise.id), /deadline has passed/);
  assert.equal(restored.world.relationships.getRelationship(player, caretaker, terms.scope).reliability, "uncertain");

  const replacement = restored.world.relationships.makePromise(caretaker, player, {
    ...agreement, deadline: 2 * TIME.HOUR
  });
  restored.advanceTo(2 * TIME.HOUR);
  restored.world.relationships.fulfillPromise(replacement.id);
  const trust = restored.world.relationships.getRelationship(player, caretaker, terms.scope);
  assert.deepEqual(trust.promises.map(entry => entry.status), ["missed", "kept"]);
  assert.equal(trust.reliability, "neutral");
});

test("a witnessed favor builds rapport once without counting as a kept promise", () => {
  const { world, simulation, player, caretaker } = setup();
  const favor = { sourceId: "deliver-feed", scope: "companion care", description: "Brought feed to the office" };
  const recorded = world.relationships.recordFavor(caretaker, player, favor);
  assert.deepEqual(world.relationships.recordFavor(caretaker, player, favor), recorded);
  const restored = SimulationCoordinator.fromSnapshot(simulation.checkpoint());
  assert.deepEqual(restored.world.relationships.recordFavor(caretaker, player, favor), recorded);
  assert.deepEqual(restored.world.relationships.getRelationship(caretaker, player, favor.scope), {
    reliability: "neutral", rapport: "warm", promises: [], favors: [recorded]
  });
  assert.throws(() => restored.world.relationships.recordFavor(caretaker, player, {
    ...favor, scope: "research"
  }), /already been recorded/);
});

test("invalid agreements leave the queue unchanged and older saves start with no relationship evidence", () => {
  const { world, simulation, estuary, player, caretaker, terms } = setup();
  const before = simulation.checkpoint();
  assert.throws(() => world.relationships.makePromise(player, caretaker, { ...terms, deadline: -1 }), /deadline/);
  assert.throws(() => world.relationships.makePromise(player, player, terms), /different active humans/);
  assert.deepEqual(simulation.checkpoint(), before);
  delete before.relationships;
  const legacy = SimulationCoordinator.fromSnapshot(before);
  assert.equal(legacy.world.relationships.getRelationship(caretaker, player, terms.scope).reliability, "neutral");

  legacy.world.entities.move(player, estuary.id, 0);
  assert.throws(() => legacy.world.relationships.makePromise(player, caretaker, terms), /must be together/);
  assert.equal(legacy.world.events.getPending().length, 0);
});
