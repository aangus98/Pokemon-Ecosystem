import assert from "node:assert/strict";
import { test } from "node:test";

import { TIME } from "../engine/clock.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";
import type { SurveyCitation } from "../systems/research.js";

function setup() {
  const world = new WorldState({ name: "Coastal reserve", startDate: "2027-01-01T06:00:00Z", seed: 42 });
  const site = world.entities.create({ name: "Estuary", type: EntityType.HABITAT, habitatProfileId: "estuary", currentTime: 0 });
  const pond = world.entities.create({ name: "Pond", type: EntityType.HABITAT, habitatProfileId: "freshwater-pond", currentTime: 0 });
  const researcher = world.entities.create({ name: "Researcher", type: EntityType.HUMAN, locationId: site.id, currentTime: 0 });
  const reviewer = world.entities.create({ name: "Reviewer", type: EntityType.HUMAN, locationId: site.id, currentTime: 0 });
  const wooper = world.entities.create({ name: "Wooper", type: EntityType.POKEMON, locationId: site.id, currentTime: 0 });
  world.humanRoutines.setProfile(reviewer.id, "reviewer");
  world.wildlife.track(wooper.id, "wooper", [site.id, pond.id]);
  world.wildlife.scheduleDisturbance(site.id, TIME.HOUR, 2 * TIME.HOUR);
  const simulation = new SimulationCoordinator(world);

  function survey(at: number, durationSeconds: number = TIME.QUARTER_HOUR): SurveyCitation {
    simulation.advanceTo(at);
    const result = simulation.submitAction({ kind: "survey", actorId: researcher.id, durationSeconds });
    assert.equal(result.status, "succeeded");
    if (result.status !== "succeeded") assert.fail("Expected a completed survey.");
    return { actionId: result.action.id, startedAt: at };
  }

  function submit(id: string, citations: SurveyCitation[]) {
    return world.research.submitReport(researcher.id, {
      id, question: "When are Wooper detectable?", hypothesis: "Tide may affect foraging.", citations
    });
  }

  return { world, simulation, researcher, reviewer, survey, submit };
}

test("reports retain sightings, signs, and quiet intervals apart from the hypothesis", () => {
  const { world, simulation, researcher, reviewer, survey, submit } = setup();
  const sighting = survey(0);
  const sign = survey(TIME.HOUR);
  const quiet = survey(3 * TIME.HOUR);
  const report = submit("wooper-notes", [sighting, sign, quiet]);
  assert.equal(report.hypothesis, "Tide may affect foraging.");
  assert.deepEqual(report.observations.map(entry => entry.evidence.map(evidence => evidence.kind)), [
    ["sighting"], ["sign"], []
  ]);
  assert.throws(() => submit("false-evidence", [{ ...quiet, startedAt: quiet.startedAt + 1 }]), /completed interval/);
  assert.throws(() => submit("duplicates", [quiet, quiet]), /completed interval/);

  const reviewed = world.research.reviewReport(report.id, reviewer.id);
  assert.equal(reviewed.outcome, "approved");
  assert.equal(reviewed.earnedMark, true);
  const restored = SimulationCoordinator.fromSnapshot(JSON.parse(JSON.stringify(simulation.checkpoint())));
  assert.deepEqual(restored.world.research.getReport(report.id), world.research.getReport(report.id));
  assert.deepEqual(restored.world.research.reviewReport(report.id, reviewer.id), reviewed);
  assert.equal(restored.world.research.getFieldResearchSkill(researcher.id).experience, 1);
});

test("review asks for more evidence and repeated easy comparisons do not earn additional marks", () => {
  const { world, researcher, reviewer, survey, submit } = setup();
  const high = survey(0);
  const anotherHigh = survey(TIME.QUARTER_HOUR);
  const shortFalling = survey(3 * TIME.HOUR, TIME.MINUTE);
  const falling = survey(3 * TIME.HOUR + TIME.MINUTE);
  const low = survey(6 * TIME.HOUR);
  const rising = survey(9 * TIME.HOUR);

  submit("same-tide", [high, anotherHigh]);
  submit("short-survey", [high, shortFalling]);
  submit("comparison-one", [high, falling]);
  submit("comparison-two", [high, low]);
  submit("comparison-three", [high, rising]);
  for (const id of ["same-tide", "short-survey"]) {
    const review = world.research.reviewReport(id, reviewer.id);
    assert.equal(review.outcome, "needs_revision");
    assert.equal(review.earnedMark, false);
  }
  for (const id of ["comparison-one", "comparison-two", "comparison-three"]) {
    assert.equal(world.research.reviewReport(id, reviewer.id).earnedMark, true);
  }

  const laterHigh = survey(TIME.DAY);
  const laterFalling = survey(TIME.DAY + 3 * TIME.HOUR);
  submit("repeat-next-day", [laterHigh, laterFalling]);
  const repeat = world.research.reviewReport("repeat-next-day", reviewer.id);
  assert.equal(repeat.outcome, "approved");
  assert.equal(repeat.earnedMark, false);
  assert.deepEqual(world.research.getFieldResearchSkill(researcher.id), {
    id: "field-research", name: "Field Research", proficiency: 1, experience: 3
  });
});

test("effort across a tide change stays in the report without qualifying as a comparison", () => {
  const { world, reviewer, survey, submit } = setup();
  const high = survey(0);
  const tideBoundary = survey(3 * TIME.HOUR - TIME.QUARTER_HOUR);
  const report = submit("boundary-survey", [high, tideBoundary]);
  assert.deepEqual(report.observations.map(interval => interval.tide), ["high", "falling"]);
  const review = world.research.reviewReport(report.id, reviewer.id);
  assert.equal(review.outcome, "needs_revision");
  assert.equal(review.earnedMark, false);
});
