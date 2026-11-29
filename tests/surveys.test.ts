import assert from "node:assert/strict";
import { test } from "node:test";

import { TIME } from "../engine/clock.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityStatus, EntityType } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";

function setup() {
  const world = new WorldState({ name: "Coastal Reserve", startDate: "2027-01-01T06:00:00Z", seed: 42 });
  const site = world.entities.create({
    name: "Estuary", type: EntityType.HABITAT, habitatProfileId: "estuary", currentTime: 0
  });
  const pond = world.entities.create({
    name: "Pond", type: EntityType.HABITAT, habitatProfileId: "freshwater-pond", currentTime: 0
  });
  const actor = world.entities.create({
    name: "Observer", type: EntityType.HUMAN, locationId: site.id, currentTime: 0
  });
  world.setPlayer(actor.id);
  const simulation = new SimulationCoordinator(world);
  function survey(durationSeconds: number) {
    return { kind: "survey", actorId: actor.id, durationSeconds };
  }
  return { world, site, pond, actor, simulation, survey };
}

test("repeated surveys log sightings, departure tracks, and completed quiet intervals", () => {
  const { world, site, pond, actor, simulation, survey } = setup();
  const wooper = world.entities.create({
    name: "Wooper", type: EntityType.POKEMON, locationId: site.id, currentTime: 0
  });
  world.wildlife.track(wooper.id, "wooper", [site.id, pond.id]);
  world.wildlife.scheduleDisturbance(site.id, TIME.HOUR, TIME.HOUR);

  assert.equal(simulation.submitAction(survey(TIME.QUARTER_HOUR)).status, "succeeded");
  simulation.advanceTo(TIME.HOUR);
  assert.equal(simulation.submitAction(survey(TIME.QUARTER_HOUR)).status, "succeeded");
  simulation.advanceTo(2 * TIME.HOUR);
  assert.equal(simulation.submitAction(survey(20 * TIME.MINUTE)).status, "succeeded");

  const notes = world.actions.getSurveyNotes(actor.id);
  assert.equal(notes.length, 3);
  assert.deepEqual(notes.map(note => note.intervals.flatMap(interval =>
    interval.status === "completed" ? interval.evidence : []
  )), [
    [{ kind: "sighting", speciesId: "wooper", behavior: "foraging" }],
    [{ kind: "sign", speciesId: "wooper", sign: "tracks" }],
    []
  ]);
  assert.deepEqual(notes[2]?.intervals, [
    { status: "completed", startedAt: 7200, endedAt: 8100, tide: "high", evidence: [] },
    { status: "completed", startedAt: 8100, endedAt: 8400, tide: "high", evidence: [] }
  ]);
  assert.equal(world.random.getDrawCount(), 0);
  assert.equal(world.getTurn(), 3);
  assert.deepEqual(world.actions.getSurveyNotes(wooper.id), []);
  const restored = SimulationCoordinator.fromSnapshot(JSON.parse(world.toJSON()));
  assert.deepEqual(restored.world.actions.getSurveyNotes(actor.id), notes);
});

test("paused surveys retain notes through reload and record an urgent event only once", () => {
  const { world, actor, simulation, survey } = setup();
  const event = world.events.schedule({
    kind: "scheduled", type: "survey-notice", dueAt: 20 * TIME.MINUTE, priority: 3, requiresPlayer: true
  });
  assert.equal(simulation.submitAction(survey(40 * TIME.MINUTE)).status, "interrupted");

  const reload = SimulationCoordinator.fromSnapshot(JSON.parse(world.toJSON()));
  const notesBefore = reload.world.actions.getSurveyNotes(actor.id);
  assert.equal(reload.resumeAction().status, "interrupted");
  assert.deepEqual(reload.world.actions.getSurveyNotes(actor.id), notesBefore);
  assert.deepEqual(notesBefore[0]?.intervals, [
    { status: "completed", startedAt: 0, endedAt: 900, tide: "high", evidence: [] },
    { status: "interrupted", startedAt: 900, endedAt: 1200, reason: "Paused for survey-notice.", eventId: event.id }
  ]);

  reload.registerEventHandler("survey-notice", { execute: () => {} });
  reload.acknowledgeEvent(event.id);
  const finished = reload.resumeAction();
  assert.equal(finished.status, "succeeded");
  assert.equal(finished.elapsedSeconds, 40 * TIME.MINUTE);
  assert.deepEqual(reload.world.actions.getSurveyNotes(actor.id)[0]?.intervals.slice(2), [
    { status: "completed", startedAt: 1200, endedAt: 2100, tide: "high", evidence: [] },
    { status: "completed", startedAt: 2100, endedAt: 2400, tide: "high", evidence: [] }
  ]);
});

test("closing a habitat stops a survey at the closure without recording a quiet interval", () => {
  const { world, site, actor, simulation, survey } = setup();
  assert.equal(simulation.submitAction(survey(0)).status, "rejected");
  const closeAt = 20 * TIME.MINUTE;
  world.events.schedule({ kind: "scheduled", type: "close-survey-site", dueAt: closeAt });
  simulation.registerEventHandler("close-survey-site", {
    execute: () => world.entities.setStatus(site.id, EntityStatus.INACTIVE, world.getTime())
  });
  const result = simulation.submitAction(survey(30 * TIME.MINUTE));
  assert.equal(result.status, "blocked");
  assert.equal(world.getTime(), closeAt);
  const notes = world.actions.getSurveyNotes(actor.id)[0];
  assert.equal(notes?.status, "blocked");
  assert.deepEqual(notes?.intervals.map(interval => [interval.status, interval.endedAt]), [
    ["completed", TIME.QUARTER_HOUR], ["interrupted", closeAt]
  ]);
  assert.equal(simulation.submitAction(survey(TIME.MINUTE)).status, "rejected");
});

test("cancelling at an interruption keeps elapsed notes and leaves the urgent event pending", () => {
  const { world, actor, simulation, survey } = setup();
  const event = world.events.schedule({
    kind: "scheduled", type: "notice", dueAt: TIME.QUARTER_HOUR, priority: 3, requiresPlayer: true
  });
  assert.equal(simulation.submitAction(survey(TIME.QUARTER_HOUR)).status, "interrupted");
  assert.equal(simulation.cancelAction().status, "cancelled");
  const notes = world.actions.getSurveyNotes(actor.id);
  assert.equal(notes[0]?.status, "cancelled");
  assert.equal(notes[0]?.intervals.length, 1);
  assert.equal(notes[0]?.intervals[0]?.status, "interrupted");
  assert.equal(world.events.getPending()[0]?.id, event.id);
  assert.equal(world.getTurn(), 0);
});

test("restoring rejects survey progress that skips elapsed time", () => {
  const { simulation, survey } = setup();
  assert.equal(simulation.submitAction(survey(TIME.QUARTER_HOUR)).status, "succeeded");
  const snapshot = simulation.checkpoint();
  snapshot.actions!.history[0]!.action.surveyIntervals![0]!.startedAt = 1;
  assert.throws(() => SimulationCoordinator.fromSnapshot(snapshot), /survey interval timing/);
});
