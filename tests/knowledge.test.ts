import assert from "node:assert/strict";
import { test } from "node:test";

import { TIME } from "../engine/clock.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityStatus, EntityType } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";

function setup() {
  const world = new WorldState({ name: "Estuary", startDate: "2027-01-01T09:00:00Z" });
  const office = world.entities.create({ name: "Survey office", type: EntityType.LOCATION, currentTime: 0 });
  const estuary = world.entities.create({ name: "Estuary", type: EntityType.HABITAT, currentTime: 0 });
  const human = (name: string, locationId: string) => world.entities.create({
    name, locationId, type: EntityType.HUMAN, currentTime: 0
  }).id;
  const coordinator = human("Coordinator", office.id);
  const player = human("Player", estuary.id);
  const caretaker = human("Caretaker", office.id);
  world.setPlayer(player);
  return { world, simulation: new SimulationCoordinator(world), office, estuary, coordinator, player, caretaker };
}

const topic = "estuary-survey";
const delayed = { topic, text: "The estuary survey has moved from 10 a.m. to noon." };

test("a survey delay reaches only its observer and the addressed recipient at the proper times", () => {
  const { world, simulation, office, coordinator, player, caretaker } = setup();
  const observationTime = 15 * TIME.MINUTE;
  const reportId = world.knowledge.scheduleObservation(coordinator, office.id, observationTime, delayed);

  assert.deepEqual(world.knowledge.getReports(coordinator), []);
  assert.throws(() => world.knowledge.sendNotice(coordinator, player, reportId, TIME.MINUTE), /has not learned/);
  simulation.advanceTo(observationTime);
  assert.deepEqual(world.knowledge.getReports(coordinator, topic), [
    { ...delayed, id: reportId, kind: "observed", locationId: office.id, learnedAt: observationTime }
  ]);
  assert.deepEqual(world.knowledge.getReports(player), []);
  assert.throws(() => world.knowledge.sendNotice(caretaker, player, reportId, TIME.MINUTE), /has not learned/);

  const noticeId = world.knowledge.sendNotice(coordinator, player, reportId, TIME.HOUR);
  const arrival = observationTime + TIME.HOUR;
  simulation.advanceTo(arrival - 1);
  assert.deepEqual(world.knowledge.getReports(player), []);

  const restored = SimulationCoordinator.fromSnapshot(JSON.parse(world.toJSON()));
  assert.deepEqual(restored.world.knowledge.getReports(player), []);
  const delivered = restored.advanceTo(arrival).processed;
  assert.deepEqual(delivered.map(record => record.event.id), [noticeId]);
  assert.deepEqual(restored.world.knowledge.getReports(player, topic), [
    { ...delayed, id: noticeId, kind: "reported", senderId: coordinator, sourceReportId: reportId, learnedAt: arrival }
  ]);
  assert.deepEqual(restored.world.knowledge.getReports(caretaker), []);
  assert.equal(restored.advanceTo(arrival).processed.length, 0);
  assert.equal(restored.world.knowledge.getReports(player).length, 1);
  simulation.advanceTo(arrival);
  assert.deepEqual(restored.checkpoint(), simulation.checkpoint());
});

test("a character absent from the observation site gains no report", () => {
  const { world, simulation, office, estuary, coordinator } = setup();
  world.knowledge.scheduleObservation(coordinator, office.id, TIME.MINUTE, delayed);
  world.entities.move(coordinator, estuary.id, 0);
  const [event] = simulation.advanceTo(TIME.MINUTE).processed;
  assert.equal(event?.outcome, "skipped");
  assert.match(event.reason ?? "", /not present/);
  assert.deepEqual(world.knowledge.getReports(coordinator), []);
});

test("conflicting reports stay separate and a relay records its immediate source", () => {
  const { world, simulation, office, coordinator, caretaker, player } = setup();
  const latest = { topic, text: "The survey is back on for 10 a.m." };
  const first = world.knowledge.scheduleObservation(coordinator, office.id, 0, delayed);
  const second = world.knowledge.scheduleObservation(caretaker, office.id, 0, latest);
  simulation.advanceTo(0);
  const notice = world.knowledge.sendNotice(coordinator, player, first, TIME.MINUTE);
  world.knowledge.sendNotice(caretaker, player, second, 2 * TIME.MINUTE);
  simulation.advanceTo(2 * TIME.MINUTE);
  assert.deepEqual(world.knowledge.getReports(player, topic).map(report => report.text), [
    delayed.text, latest.text
  ]);
  assert.deepEqual(world.knowledge.getReports(player, "other-topic"), []);

  const relay = world.knowledge.sendNotice(player, caretaker, notice, TIME.MINUTE);
  simulation.advanceTo(3 * TIME.MINUTE);
  assert.deepEqual(world.knowledge.getReports(caretaker, topic).at(-1), {
    ...delayed, id: relay, kind: "reported", senderId: player, sourceReportId: notice,
    learnedAt: 3 * TIME.MINUTE
  });
});

test("a notice in transit can fail if its recipient becomes unavailable", () => {
  const { world, simulation, office, coordinator, player } = setup();
  const report = world.knowledge.scheduleObservation(coordinator, office.id, 0, delayed);
  simulation.advanceTo(0);
  assert.throws(() => world.knowledge.sendNotice(coordinator, player, report, 0), /travel time/);
  world.knowledge.sendNotice(coordinator, player, report, TIME.MINUTE);
  world.entities.setStatus(player, EntityStatus.INACTIVE, 0);
  const [event] = simulation.advanceTo(TIME.MINUTE).processed;
  assert.equal(event?.outcome, "skipped");
  assert.deepEqual(world.knowledge.getReports(player), []);
});
