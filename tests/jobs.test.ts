import assert from "node:assert/strict";
import { test } from "node:test";

import type { ActionCheck } from "../engine/actions.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";

function setup(deadline = 120, startingBalance = 60) {
  const world = new WorldState({ name: "Coastal town", startDate: "2027-01-01", seed: 42 });
  const pickup = world.entities.create({ name: "General Store", type: EntityType.LOCATION, currentTime: 0 });
  const office = world.entities.create({ name: "Survey Office", type: EntityType.LOCATION, currentTime: 0 });
  const courier = world.entities.create({
    name: "Courier", type: EntityType.HUMAN, locationId: pickup.id, currentTime: 0
  });
  const recipient = world.entities.create({
    name: "Coordinator", type: EntityType.HUMAN, locationId: office.id, currentTime: 0
  });
  world.setPlayer(courier.id);
  world.economy.openWallet(courier.id, startingBalance);
  world.routes.add({ originId: pickup.id, destinationId: office.id, durationSeconds: 120 });
  const terms = { id: "office-parcel", pickupId: pickup.id, destinationId: office.id, recipientId: recipient.id, deadline, payout: 30 };
  const job = world.jobs.acceptDelivery(courier.id, terms);
  return { world, simulation: new SimulationCoordinator(world), pickup, office, courier, recipient, terms, job };
}

test("an interrupted delivery can finish at the deadline after reload and pay only once", () => {
  const { world, simulation, office, courier, terms, job } = setup();
  assert.throws(() => world.jobs.acceptDelivery(courier.id, terms), /already accepted/);
  const notice = world.events.schedule({
    type: "road-notice", kind: "scheduled", dueAt: 40, priority: 3, requiresPlayer: true
  });
  const trip = simulation.travelTo(courier.id, office.id);
  assert.equal(trip.status, "interrupted");
  assert.equal(world.economy.getWallet(courier.id).balance, 60);

  const saved = JSON.parse(JSON.stringify(simulation.checkpoint()));
  const restored = SimulationCoordinator.fromSnapshot(saved);
  assert.deepEqual(restored.checkpoint(), saved);
  restored.registerEventHandler("road-notice", { execute: () => {} });
  restored.acknowledgeEvent(notice.id);
  assert.equal(restored.resumeAction().status, "succeeded");
  assert.equal(restored.world.getTime(), terms.deadline);
  const completed = restored.world.jobs.completeDelivery(courier.id, job.id);
  assert.equal(completed.status, "delivered");
  assert.equal(completed.resolvedAt, terms.deadline);
  assert.equal(restored.world.economy.getWallet(courier.id).balance, 90);
  assert.equal(restored.world.random.getDrawCount(), 0);

  const replay = SimulationCoordinator.fromSnapshot(restored.checkpoint());
  assert.deepEqual(replay.world.jobs.completeDelivery(courier.id, job.id), completed);
  replay.advanceTo(121);
  assert.equal(replay.world.economy.getWallet(courier.id).balance, 90);
});

test("a failed travel check leaves the delivery unpaid and the deadline can expire", () => {
  const { world, simulation, office, courier, job } = setup(180);
  const check: ActionCheck = {
    attribute: "dexterity", attributeModifier: 0, skill: { id: "trailcraft", rank: 0 },
    circumstances: [], difficulty: 21, stakes: { success: "Reach the office.", failure: "Turn back." }
  };
  const trip = simulation.travelTo(courier.id, office.id, check);
  assert.equal(trip.status, "failed");
  if (trip.status !== "failed") assert.fail("Expected the risky trip to fail.");
  assert.equal(trip.roll?.rolls.length, 1);
  assert.throws(() => world.jobs.completeDelivery(courier.id, job.id), /must meet/);
  assert.equal(world.jobs.getDelivery(job.id)?.status, "accepted");

  simulation.advanceTo(181);
  const restored = SimulationCoordinator.fromSnapshot(simulation.checkpoint());
  assert.equal(restored.world.jobs.getDelivery(job.id)?.status, "expired");
  assert.throws(() => restored.world.jobs.completeDelivery(courier.id, job.id), /deadline has passed/);
  assert.equal(restored.world.economy.getWallet(courier.id).balance, 60);
});

test("handoff requires the named recipient and a payout that fits in the wallet", () => {
  const { world, simulation, pickup, office, courier, recipient, job } = setup(120, Number.MAX_SAFE_INTEGER);
  assert.equal(simulation.travelTo(courier.id, office.id).status, "succeeded");
  world.entities.move(recipient.id, pickup.id, world.getTime());
  const absent = simulation.checkpoint();
  assert.throws(() => world.jobs.completeDelivery(courier.id, job.id), /must meet/);
  assert.deepEqual(simulation.checkpoint(), absent);

  world.entities.move(recipient.id, office.id, world.getTime());
  const before = simulation.checkpoint();
  assert.throws(() => world.jobs.completeDelivery(courier.id, job.id), /overflow/);
  assert.deepEqual(simulation.checkpoint(), before);
});

test("arriving after the deadline leaves the job expired even if the recipient is present", () => {
  const { world, simulation, office, courier, terms, job } = setup(60);
  assert.equal(simulation.travelTo(courier.id, office.id).status, "succeeded");
  assert.equal(world.getTime(), 120);
  assert.equal(world.jobs.getDelivery(job.id)?.resolvedAt, 61);
  assert.throws(() => world.jobs.completeDelivery(courier.id, job.id), /deadline has passed/);
  assert.throws(() => world.jobs.acceptDelivery(courier.id, {
    ...terms, id: "second-parcel", deadline: 180
  }), /collect the parcel/);
  assert.equal(world.economy.getWallet(courier.id).balance, 60);
});
