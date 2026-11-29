import assert from "node:assert/strict";
import { test } from "node:test";
import { TIME } from "../engine/clock.js";
import { Expedition } from "../scenarios/expedition.js";
import { STUDY_PAYOUT } from "../scenarios/field-campaign.js";

function advance(expedition: Expedition, iso: string): void {
  const { simulation, world } = expedition;
  const target = world.getTime() + (Date.parse(iso) - world.getCurrentDate().getTime()) / 1000;
  let result = simulation.advanceTo(target);
  while (result.interruptedBy) {
    assert.equal(simulation.acknowledgeEvent(result.interruptedBy.id).events.processed[0]?.outcome, "completed");
    result = simulation.advanceTo(target);
  }
  assert.equal(result.reachedTime, target);
  assert.ok(result.processed.every(event => event.outcome !== "failed"));
}

function reload(expedition: Expedition): Expedition {
  const snapshot = JSON.parse(JSON.stringify(expedition.checkpoint()));
  const restored = Expedition.fromSnapshot(snapshot);
  assert.deepEqual(restored.checkpoint(), snapshot);
  return restored;
}

function atOfficeAfterStorm(): Expedition {
  const expedition = Expedition.start();
  assert.equal(expedition.travel("office").status, "succeeded");
  assert.throws(() => expedition.campaign.accept(), /noon after the storm/);
  advance(expedition, "2027-05-30T12:00:00Z");
  return expedition;
}

function returnToOffice(expedition: Expedition): void {
  assert.equal(expedition.travel("office").status, "succeeded");
  if (expedition.world.entities.get(expedition.reviewerId)?.locationId !== expedition.stops.office) {
    const date = expedition.world.getCurrentDate().toISOString().slice(0, 10);
    advance(expedition, `${date}T12:00:00Z`);
  }
}

test("the follow-up records a comparable Wooper contrast across a save and pays once", () => {
  let expedition = atOfficeAfterStorm();
  const assignment = expedition.campaign.accept();
  expedition.campaign.changePlan("Wooper feeding may expose food for Wingull.", "Both species may favor the same tide.");
  const before = expedition.checkpoint();
  assert.throws(() => expedition.campaign.submit(), /two complete/);
  assert.deepEqual(expedition.checkpoint(), before);
  assert.equal(expedition.campaign.requestPermit().kind, "supervised");
  assert.equal(expedition.travel("pond").status, "succeeded");
  assert.equal(expedition.travel("estuary").status, "succeeded");
  assert.throws(() => expedition.campaign.surveyBlind(), /supervised appointment/);
  advance(expedition, "2027-05-31T06:00:00Z");
  assert.equal(expedition.survey(15).status, "succeeded");

  expedition = reload(expedition);
  assert.equal(expedition.campaign.assignment?.plan.interaction, "Wooper feeding may expose food for Wingull.");
  assert.equal(expedition.campaign.assignment?.promise.id, assignment.id);
  advance(expedition, "2027-05-31T09:30:00Z");
  assert.equal(expedition.campaign.surveyBlind().status, "succeeded");
  assert.equal(expedition.campaign.samples.at(-1)?.station, "blind");

  advance(expedition, "2027-06-01T06:00:00Z");
  assert.equal(expedition.survey(15).status, "succeeded");
  returnToOffice(expedition);
  const finding = expedition.campaign.submit();
  assert.equal(finding.outcome, "pattern_observed");
  assert.deepEqual(finding.samples.map(sample => [sample.date, sample.wingull, sample.wooper]), [
    ["2027-05-31", 1, 0],
    ["2027-06-01", 1, 3]
  ]);
  assert.match(finding.feedback, /season changed/);
  assert.equal(expedition.campaign.assignment?.promise.status, "kept");
  assert.equal(expedition.campaign.reliability, "reliable");
  assert.equal(expedition.campaign.requestPermit().kind, "independent");

  expedition = reload(expedition);
  assert.deepEqual(expedition.campaign.submit(), finding);
  assert.equal(expedition.world.economy.getWallet(expedition.playerId).balance, 12 + STUDY_PAYOUT);
  assert.equal(expedition.travel("estuary").status, "succeeded");
  assert.notEqual(expedition.world.entities.get(expedition.reviewerId)?.locationId, expedition.stops.estuary);
  assert.equal(expedition.campaign.surveyBlind().status, "succeeded");
});

test("equal effort at different survey times is rejected and a matched inconclusive result is still paid", () => {
  let expedition = atOfficeAfterStorm();
  expedition.campaign.accept();
  assert.equal(expedition.travel("pond").status, "succeeded");
  assert.equal(expedition.travel("estuary").status, "succeeded");
  advance(expedition, "2027-05-31T13:00:00Z");
  assert.equal(expedition.survey(15).status, "succeeded");
  advance(expedition, "2027-06-01T12:15:00Z");
  assert.equal(expedition.survey(15).status, "succeeded");

  const unmatched = reload(expedition);
  returnToOffice(unmatched);
  assert.throws(() => unmatched.campaign.submit(), /same UTC time/);
  assert.equal(unmatched.world.economy.getWallet(unmatched.playerId).balance, 12);

  advance(expedition, "2027-06-01T13:00:00Z");
  assert.equal(expedition.survey(15).status, "succeeded");
  returnToOffice(expedition);
  const finding = expedition.campaign.submit();
  assert.equal(finding.outcome, "inconclusive");
  assert.match(finding.feedback, /same Wooper foraging status/);
  expedition = reload(expedition);
  assert.deepEqual(expedition.campaign.assignment?.finding, finding);
  assert.equal(expedition.world.economy.getWallet(expedition.playerId).balance, 12 + STUDY_PAYOUT);
});

test("an extended deadline expires only once and a kept check-in restores supervised access", () => {
  let expedition = atOfficeAfterStorm();
  const assignment = expedition.campaign.accept();
  const extended = expedition.campaign.extend();
  assert.equal(extended.id, assignment.id);
  assert.equal(extended.deadline, assignment.deadline + TIME.DAY);
  assert.throws(() => expedition.campaign.extend(), /already granted/);
  expedition = reload(expedition);

  advance(expedition, "2027-06-02T18:00:00Z");
  assert.equal(expedition.campaign.assignment?.promise.status, "pending");
  assert.equal(expedition.campaign.reliability, "neutral");
  advance(expedition, "2027-06-03T16:00:01Z");
  assert.equal(expedition.campaign.assignment?.promise.status, "missed");
  assert.equal(expedition.campaign.reliability, "uncertain");
  assert.throws(() => expedition.campaign.submit(), /deadline has passed/);
  assert.throws(() => expedition.campaign.requestPermit(), /kept check-in/);
  assert.equal(expedition.world.economy.getWallet(expedition.playerId).balance, 12);

  expedition.campaign.bookCheckIn();
  assert.throws(() => expedition.campaign.attendCheckIn(), /scheduled check-in window/);
  expedition = reload(expedition);
  advance(expedition, "2027-06-04T12:00:00Z");
  assert.equal(expedition.campaign.attendCheckIn().status, "kept");
  assert.equal(expedition.campaign.reliability, "neutral");
  assert.equal(expedition.campaign.requestPermit().kind, "supervised");
  assert.equal(expedition.campaign.assignment?.promise.status, "missed");
  assert.equal(expedition.world.economy.getWallet(expedition.playerId).balance, 12);
});

test("companion tracking reveals recorded older signs, spends energy once, and stops when tired", () => {
  let expedition = atOfficeAfterStorm();
  const { playerId, companionId, rationId } = expedition;
  assert.equal(expedition.travel("pond").status, "succeeded");
  const refusal = expedition.survey(15, true);
  assert.equal(refusal.status, "rejected");
  assert.match(refusal.issue.message, /hungry/);
  assert.equal(expedition.simulation.careFor(playerId, companionId, "feed").status, "succeeded");
  assert.equal(expedition.simulation.careFor(playerId, companionId, "rest").status, "succeeded");

  advance(expedition, "2027-06-01T01:00:00Z");
  const alone = reload(expedition);
  assert.equal(alone.survey(15).status, "succeeded");
  const quiet = alone.world.actions.getSurveyNotes(playerId).at(-1)?.intervals[0];
  assert.equal(quiet?.status, "completed");
  assert.deepEqual(quiet.evidence, []);

  const search = expedition.survey(45, true);
  assert.equal(search.status, "blocked");
  assert.equal(search.elapsedSeconds, 30 * TIME.MINUTE);
  assert.match(search.reason ?? "", /needs to rest/);
  const intervals = expedition.world.actions.getSurveyNotes(playerId).at(-1)?.intervals;
  assert.equal(intervals?.filter(interval => interval.status === "completed").length, 2);
  assert.ok(intervals?.some(interval => interval.status === "completed" && interval.evidence.some(entry =>
    entry.kind === "sign" && entry.speciesId === "wooper" && entry.detectedBy === "companion"
  )));
  expedition = reload(expedition);
  assert.deepEqual(expedition.world.actions.advance(search.action.id), search);
  assert.equal(expedition.world.companions.getCondition(companionId)?.energy, 35);
  assert.deepEqual(expedition.world.companions.getCondition(companionId)?.trackPractice, ["2027-06-01"]);
  assert.equal(expedition.world.economy.getItemQuantity(playerId, rationId), 0);
});

test("Phase 5 saves acquire the campaign without changing earlier notes or losing pending events", () => {
  const expedition = atOfficeAfterStorm();
  const oldSnapshot = expedition.simulation.checkpoint();
  const wingull = oldSnapshot.entities.find(entity => entity.name === "Wild Wingull")!;
  oldSnapshot.entities = oldSnapshot.entities.filter(entity => entity.id !== wingull.id);
  oldSnapshot.events.pending = oldSnapshot.events.pending.filter(event => !event.entityIds.includes(wingull.id));
  oldSnapshot.events.history = oldSnapshot.events.history.filter(record => !record.event.entityIds.includes(wingull.id));

  const resumed = Expedition.fromSnapshot(oldSnapshot);
  assert.equal(resumed.world.getTime(), oldSnapshot.clock.currentTime);
  assert.deepEqual(resumed.world.actions.exportSnapshot(), oldSnapshot.actions);
  assert.equal(resumed.campaign.offerReady, true);
  assert.equal(resumed.campaign.accept().status, "pending");
  assert.equal(resumed.world.wildlife.getLocalAbundance(resumed.stops.estuary, "wingull"), 1);
  assert.deepEqual(reload(resumed).campaign.assignment, resumed.campaign.assignment);
});

test("practice advances on distinct days and disturbance can interrupt a companion search", () => {
  const expedition = atOfficeAfterStorm();
  const { world, simulation, playerId, companionId, stops } = expedition;
  assert.equal(expedition.travel("pond").status, "succeeded");
  assert.equal(simulation.careFor(playerId, companionId, "feed").status, "succeeded");
  for (const day of [1, 2, 3]) {
    advance(expedition, `2027-06-0${day}T12:00:00Z`);
    assert.equal(simulation.careFor(playerId, companionId, "rest").status, "succeeded");
    assert.equal(expedition.survey(15, true).status, "succeeded");
  }
  assert.equal(world.companions.getTrackDetectionWindow(companionId), 3 * TIME.HOUR);
  const before = world.companions.getCondition(companionId);
  world.wildlife.scheduleDisturbance(stops.pond, world.getTime() + TIME.MINUTE, TIME.HOUR);
  const result = expedition.survey(15, true);
  assert.equal(result.status, "blocked");
  assert.match(result.reason ?? "", /withdraws from the disturbance/);
  assert.deepEqual(world.companions.getCondition(companionId), before);
  assert.equal(reload(expedition).world.companions.getTrackDetectionWindow(companionId), 3 * TIME.HOUR);
});
