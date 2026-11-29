import assert from "node:assert/strict";
import { test } from "node:test";

import { TIME } from "../engine/clock.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { WorldState } from "../saves/worldstate.js";
import { Expedition, TRAIL_NOTICE_TOPIC } from "../scenarios/expedition.js";

const MINUTE = TIME.MINUTE;
const QUESTION = "Does the tide change which wildlife we see at the estuary?";
const HYPOTHESIS = "Low tide exposes food that attracts more foraging wildlife.";

function reload(expedition: Expedition): Expedition {
  const snapshot = JSON.parse(expedition.world.toJSON());
  const restored = Expedition.fromSnapshot(snapshot);
  assert.deepEqual(restored.simulation.checkpoint(), snapshot);
  return restored;
}

function advance(expedition: Expedition, date: string): void {
  const { world, simulation } = expedition;
  const at = world.getTime() + (Date.parse(date) - world.getCurrentDate().getTime()) / 1000;
  const result = simulation.advanceTo(at);
  assert.equal(result.interruptedBy, null);
  assert.equal(result.processed.at(-1)?.outcome === "failed", false);
  assert.equal(result.reachedTime, at);
}

function acknowledge(expedition: Expedition, id: string): void {
  assert.equal(expedition.simulation.acknowledgeEvent(id).events.processed[0]?.outcome, "completed");
}

test("the paid route pays once and a delivered storm notice pauses travel before the trail closes", () => {
  let expedition = Expedition.start();
  expedition.acceptDelivery();
  assert.equal(expedition.travel("office").status, "succeeded");
  assert.equal(expedition.world.entities.get(expedition.companionId)?.locationId, expedition.stops.office);
  assert.equal(expedition.deliver().status, "delivered");
  expedition = reload(expedition);
  expedition.deliver();
  assert.equal(expedition.world.economy.getWallet(expedition.playerId).balance, 36);

  advance(expedition, "2027-05-30T09:06:00Z");
  assert.equal(expedition.world.knowledge.getReports(expedition.reviewerId, TRAIL_NOTICE_TOPIC).length, 1);
  assert.deepEqual(expedition.world.knowledge.getReports(expedition.playerId, TRAIL_NOTICE_TOPIC), []);
  const trip = expedition.travel("estuary");
  assert.equal(trip.status, "interrupted");
  assert.equal(expedition.world.getTime(), 80 * MINUTE);
  const [notice] = expedition.world.knowledge.getReports(expedition.playerId, TRAIL_NOTICE_TOPIC);
  assert.equal(notice?.learnedAt, 80 * MINUTE);
  assert.equal(expedition.world.entities.get(expedition.reviewerId)?.locationId, expedition.stops.pond);
  assert.equal(expedition.world.getPlayer()?.locationId, expedition.stops.office);

  expedition = reload(expedition);
  acknowledge(expedition, trip.event.id);
  const detour = reload(expedition);
  assert.equal(detour.simulation.cancelAction().status, "cancelled");
  assert.equal(detour.travel("pond").status, "succeeded");
  assert.equal(detour.travel("estuary").status, "succeeded");

  const blocked = expedition.simulation.resumeAction();
  assert.equal(blocked.status, "blocked");
  assert.equal(expedition.world.getTime(), 85 * MINUTE);
  assert.equal(expedition.world.entities.get(expedition.companionId)?.locationId, expedition.stops.office);
  expedition = reload(expedition);
  assert.equal(expedition.travel("estuary").status, "rejected");
  assert.equal(expedition.world.routes.getDuration(expedition.stops.estuary, expedition.stops.office), undefined);
  assert.equal(expedition.world.knowledge.getReports(expedition.playerId).length, 1);
  advance(expedition, "2027-05-31T08:00:00Z");
  assert.equal(expedition.travel("estuary").status, "succeeded");
  assert.equal(expedition.world.routes.getDuration(expedition.stops.estuary, expedition.stops.office), 55 * MINUTE);
});

test("care, a missed delivery, both report outcomes, and the summer migration persist through a multi-day skip", () => {
  let expedition = Expedition.start();
  const { playerId, companionId, rationId, stops } = expedition;
  expedition.acceptDelivery();
  expedition.buyRations(1);
  assert.equal(expedition.simulation.careFor(playerId, companionId, "feed").status, "succeeded");
  assert.equal(expedition.simulation.careFor(playerId, companionId, "rest").status, "succeeded");
  assert.equal(expedition.travel("pond").status, "succeeded");
  const earlyTrail = expedition.travel("estuary");
  assert.equal(earlyTrail.status, "interrupted");
  acknowledge(expedition, earlyTrail.event.id);
  assert.equal(expedition.simulation.resumeAction().status, "succeeded");
  assert.equal(expedition.delivery?.status, "expired");
  assert.throws(() => expedition.deliver(), /deadline has passed/);

  assert.equal(expedition.survey(15).status, "succeeded");
  assert.equal(expedition.travel("pond").status, "succeeded");
  assert.equal(expedition.travel("office").status, "succeeded");
  assert.throws(() => expedition.submitReport(QUESTION, HYPOTHESIS), /Meet Mara/);
  advance(expedition, "2027-05-30T12:00:00Z");
  const revision = expedition.submitReport(QUESTION, HYPOTHESIS);
  assert.equal(revision.outcome, "needs_revision");
  assert.equal(expedition.travel("pond").status, "succeeded");

  function countWooperSightings() {
    assert.equal(expedition.survey(15).status, "succeeded");
    const interval = expedition.world.actions.getSurveyNotes(playerId).at(-1)?.intervals[0];
    assert.equal(interval?.status, "completed");
    return interval.evidence.filter(entry => entry.kind === "sighting" && entry.speciesId === "wooper").length;
  }

  advance(expedition, "2027-05-30T18:00:00Z");
  assert.equal(countWooperSightings(), 3);
  advance(expedition, "2027-05-31T12:00:00Z");
  assert.equal(expedition.travel("estuary").status, "succeeded");
  assert.equal(expedition.survey(15).status, "succeeded");
  assert.equal(expedition.travel("office").status, "succeeded");
  const approval = expedition.submitReport(QUESTION, HYPOTHESIS);
  assert.equal(approval.outcome, "approved");
  assert.equal(approval.earnedMark, true);
  assert.equal(expedition.world.wildlife.getMonthlyPopulationReviews().length, 0);
  const stepped = reload(expedition);
  expedition = reload(expedition);

  // A single skip crosses two midnights. Compare it to smaller advances from the same save.
  advance(expedition, "2027-06-02T17:00:00Z");
  for (const day of [1, 2]) advance(stepped, `2027-06-0${day}T17:00:00Z`);
  assert.deepEqual(expedition.simulation.checkpoint(), stepped.simulation.checkpoint());
  expedition = reload(expedition);

  assert.equal(expedition.delivery?.status, "expired");
  assert.equal(expedition.world.economy.getWallet(playerId).balance, 4);
  assert.equal(expedition.world.economy.getItemQuantity(playerId, rationId), 1);
  assert.equal(expedition.world.economy.getStock(expedition.shopId)[0]?.quantity, 4);
  const companion = expedition.world.companions.getCondition(companionId);
  assert.equal(companion?.energy, 65);
  assert.equal(companion.nutrition, 60);
  assert.deepEqual(expedition.world.research.getReport("expedition-report-1")?.review, revision);
  assert.deepEqual(expedition.world.research.getReport("expedition-report-2")?.review, approval);
  assert.equal(expedition.world.research.getFieldResearchSkill(playerId).experience, 1);

  const reviews = expedition.world.wildlife.getMonthlyPopulationReviews("wooper");
  assert.equal(reviews.length, 1);
  const [review] = reviews;
  assert.equal(review?.date, "2027-06-01T00:00:00.000Z");
  assert.equal(review.season, "summer");
  assert.deepEqual(review.sites.find(site => site.habitatId === stops.pond), {
    habitatId: stops.pond, capacity: 0, before: 3, after: 0
  });
  assert.equal(review.movements.length, 3);
  assert.equal(expedition.world.wildlife.getLocalAbundance(stops.estuary, "wooper"), 3);
  assert.equal(expedition.travel("pond").status, "succeeded");
  advance(expedition, "2027-06-02T18:00:00Z");
  assert.equal(countWooperSightings(), 0);
});

test("a multi-day wait stops at an urgent notice and resumes through reload without redelivery", () => {
  let expedition = Expedition.start();
  const result = expedition.simulation.submitAction({
    kind: "wait", actorId: expedition.playerId, durationSeconds: 3 * TIME.DAY
  });
  assert.equal(result.status, "interrupted");
  expedition = reload(expedition);
  acknowledge(expedition, result.event.id);
  assert.equal(expedition.simulation.resumeAction().status, "succeeded");
  assert.equal(expedition.world.getTime(), 3 * TIME.DAY);
  assert.equal(expedition.world.knowledge.getReports(expedition.playerId).length, 1);
  assert.equal(expedition.world.wildlife.getMonthlyPopulationReviews().length, 1);
});

test("monthly reviews follow UTC month boundaries through a year change and a leap February", () => {
  const world = new WorldState({ name: "Calendar", startDate: "2031-12-31T23:59:59Z", seed: 42 });
  const january = world.wildlife.scheduleMonthlyPopulationReview("wooper");
  assert.equal(january.dueAt, 1);
  assert.throws(() => world.wildlife.scheduleMonthlyPopulationReview("wooper"), /already/);
  assert.throws(() => world.wildlife.schedulePopulationReview("wooper", TIME.DAY), /already/);

  const simulation = new SimulationCoordinator(world);
  simulation.advanceTo(1);
  const restored = SimulationCoordinator.fromSnapshot(simulation.checkpoint());
  restored.advanceTo(1 + 91 * TIME.DAY);
  assert.deepEqual(restored.world.wildlife.getMonthlyPopulationReviews().map(review => review.date), [
    "2032-01-01T00:00:00.000Z",
    "2032-02-01T00:00:00.000Z",
    "2032-03-01T00:00:00.000Z",
    "2032-04-01T00:00:00.000Z"
  ]);
  assert.equal(restored.world.events.getPending().length, 1);
});

test("prioritizing fieldwork leaves time for a complete falling-tide observation after the storm notice", () => {
  const expedition = Expedition.start();
  assert.equal(expedition.travel("pond").status, "succeeded");
  assert.equal(expedition.travel("estuary").status, "succeeded");
  assert.equal(expedition.world.getCurrentDate().toISOString(), "2027-05-30T09:10:00.000Z");

  const survey = expedition.survey(15);
  assert.equal(survey.status, "interrupted");
  acknowledge(expedition, survey.event.id);
  assert.equal(expedition.simulation.resumeAction().status, "succeeded");
  assert.equal(expedition.survey(15).status, "succeeded");
  const notes = expedition.world.actions.getSurveyNotes(expedition.playerId);
  assert.equal(notes[0]?.intervals[0]?.status, "interrupted");
  const interval = notes.at(-1)?.intervals[0];
  assert.equal(interval?.status, "completed");
  assert.equal(interval.tide, "falling");
  assert.equal(interval.endedAt - interval.startedAt, 15 * MINUTE);
  assert.equal(expedition.world.getCurrentDate().toISOString(), "2027-05-30T09:40:00.000Z");
  assert.equal(expedition.delivery, undefined);
});
