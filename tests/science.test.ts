import assert from "node:assert/strict";
import { test } from "node:test";

import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";

function setup(seed = 83) {
  const world = new WorldState({ name: "Science", startDate: "2027-04-01T09:00:00Z", seed });
  const person = (name: string) => world.entities.create({ name, type: EntityType.HUMAN, currentTime: 0 }).id;
  const ada = person("Ada"), bo = person("Bo"), cy = person("Cy");
  world.setPlayer(ada);
  return { world, ada, bo, cy, until: (t: number) => new SimulationCoordinator(world).advanceTo(t) };
}

const HYPOTHESES = [
  { id: "disturbance-raises", statement: "Boat traffic raises the count (birds flushed into view).", predicts: "higher" as const },
  { id: "disturbance-lowers", statement: "Boat traffic lowers the count (birds leave).", predicts: "lower" as const },
  { id: "no-effect", statement: "Boat traffic makes no meaningful difference.", predicts: "none" as const }
];
const basePlan = (id: string, investigatorId: string, extra: Record<string, unknown> = {}) => ({
  id, investigatorId, question: "Does boat traffic change Wingull counts on the mudflat?", measure: "Wingull seen in a 10-minute scan",
  control: "quiet", treatment: "boats", design: "controlled" as const, sampling: "random" as const, perGroup: 6, margin: 2,
  hypotheses: HYPOTHESES, ...extra
});

test("plans come first, raw data are never rewritten, and controlled studies hold to their random assignment", () => {
  const { world, ada, bo, cy } = setup();
  assert.throws(() => world.science.plan({ ...basePlan("x", ada), hypotheses: HYPOTHESES.slice(0, 1) }), /competing hypotheses/);
  assert.throws(() => world.science.plan({ ...basePlan("x", ada), margin: 0 }), /margin/);
  world.science.plan({ ...basePlan("gulls", ada), team: [bo] });
  const groups = ["u1", "u2", "u3", "u4"].map(u => world.science.assign("gulls", u));
  assert.equal(groups.filter(g => g === "quiet").length, 2, "assignment stays balanced");
  const wrong = groups[0] === "quiet" ? "boats" : "quiet";
  assert.throws(() => world.science.record("gulls", { observerId: ada, unitId: "u1", group: wrong, value: 5 }), /assigned to/);
  assert.throws(() => world.science.record("gulls", { observerId: ada, unitId: "u9", group: "quiet", value: 5 }), /Assign the unit/);
  assert.throws(() => world.science.record("gulls", { observerId: cy, unitId: "u1", group: groups[0]!, value: 5 }), /study team/);

  const r = world.science.record("gulls", { observerId: bo, unitId: "u1", group: groups[0]!, value: 12, conditions: { tide: "low" } });
  assert.deepEqual(r.conditions, { observer: bo, timeOfDay: "morning", tide: "low" });
  assert.throws(() => world.science.correct(r.id, bo, 21, " "), /reason/);
  world.science.correct(r.id, bo, 21, "Transcription error: 21 in the field notebook.");
  const [raw] = world.science.rawData("gulls");
  assert.equal(raw!.record.value, 12, "the original stays as recorded");
  assert.deepEqual(raw!.corrections.map(c => c.value), [21]);
});

test("good evidence matters more than sheer survey counts", () => {
  const { world, ada, bo } = setup();
  // A big survey: Bo counted every boat day, Ada every quiet day, wherever was handy.
  world.science.plan({ ...basePlan("big-survey", ada), team: [bo], design: "observational", sampling: "convenience", perGroup: 30 });
  for (let i = 0; i < 40; i++) {
    world.science.record("big-survey", { observerId: ada, unitId: `q${i}`, group: "quiet", value: 10 + (i % 3) });
    world.science.record("big-survey", { observerId: bo, unitId: `b${i}`, group: "boats", value: 15 + (i % 3) });
  }
  const big = world.science.analyse("big-survey");
  assert.equal(big.verdict, "difference");
  assert.equal(big.attributable, false);
  assert.deepEqual(big.confounds.map(c => c.factor), ["observer"]);
  assert.ok(big.hypotheses.every(h => h.status === "not-distinguished"), "a confounded difference supports nothing");
  assert.equal(big.evidence, "weak");

  // A small controlled study: one observer, units assigned at random.
  world.science.plan(basePlan("trial", ada));
  for (let i = 0; i < 12; i++) {
    const group = world.science.assign("trial", `t${i}`);
    world.science.record("trial", { observerId: ada, unitId: `t${i}`, group, value: (group === "boats" ? 6 : 12) + (i % 3) });
  }
  const trial = world.science.analyse("trial");
  assert.deepEqual([trial.n.control, trial.n.treatment], [6, 6]);
  assert.equal(trial.attributable, true);
  assert.equal(trial.evidence, "strong");
  assert.deepEqual(Object.fromEntries(trial.hypotheses.map(h => [h.id, h.status])),
    { "disturbance-raises": "contradicted", "disturbance-lowers": "supported", "no-effect": "contradicted" });
});

test("an inconclusive study stays inconclusive once concluded", () => {
  const { world, ada } = setup();
  world.science.plan(basePlan("noisy", ada));
  const spread = { quiet: [1, 15, 4, 12, 7, 9], boats: [14, 2, 10, 5, 13, 4] } as Record<string, number[]>;
  for (let i = 0; i < 12; i++) {
    const group = world.science.assign("noisy", `n${i}`);
    world.science.record("noisy", { observerId: ada, unitId: `n${i}`, group, value: spread[group]!.shift()! });
  }
  const a = world.science.analyse("noisy");
  assert.equal(a.verdict, "inconclusive");
  assert.ok(a.hypotheses.every(h => h.status === "not-distinguished"), "neither a difference nor its absence is shown");
  const finding = world.science.conclude("noisy", ada);
  assert.equal(finding.analysis.verdict, "inconclusive");
  assert.throws(() => world.science.record("noisy", { observerId: ada, unitId: "n99", group: "quiet", value: 50 }), /concluded/);
  assert.throws(() => world.science.revise("noisy", ada, "Try again", { margin: 20 }), /concluded/);
  assert.equal(world.science.analyse("noisy").verdict, "inconclusive");
});

test("revision is recorded, and changing course after seeing data is disclosed", () => {
  const { world, ada, bo } = setup();
  world.science.plan(basePlan("revise", ada));
  for (let i = 0; i < 12; i++) {
    const group = world.science.assign("revise", `r${i}`);
    world.science.record("revise", { observerId: ada, unitId: `r${i}`, group, value: 10 + (group === "boats" ? 0.5 : 0) + (i % 2) * 0.2 });
  }
  assert.equal(world.science.analyse("revise").verdict, "no-meaningful-difference");
  assert.throws(() => world.science.revise("revise", bo, "Mine now", { margin: 1 }), /investigator/);
  world.science.revise("revise", ada, "Tighter margin after seeing the spread.", {
    margin: 0.1, addHypotheses: [{ id: "slight-rise", statement: "Boats raise counts slightly.", predicts: "higher" }]
  });
  const after = world.science.analyse("revise");
  assert.equal(after.verdict, "difference");
  assert.equal(after.hypotheses.find(h => h.id === "slight-rise")!.status, "suggested", "exploratory, not supported");
  assert.ok(after.limitations.some(l => /margin was changed after data/.test(l)));
  assert.equal(after.evidence, "moderate", "lower than an unrevised design");

  const s = world.science.revise("revise", ada, "Measure nests instead.", { measure: "Active nests in the plot" });
  assert.deepEqual(s.versions.map(v => v.version), [1, 2, 3]);
  assert.equal(world.science.analyse("revise").verdict, "insufficient-data", "earlier data measured something else, so they are not pooled");
  assert.equal(world.science.rawData("revise").length, 12, "but they are kept");
});

test("counts from the field depend on the observer's skill; studies survive a reload", () => {
  const { world, ada, bo } = setup();
  const estuary = world.entities.create({ name: "Estuary", type: EntityType.HABITAT, habitatProfileId: "estuary", currentTime: 0 }).id;
  world.populations.watch(estuary, { areaHa: 20 });
  world.populations.populate(estuary, "krabby", { adults: 60 });
  world.education.background(ada, "field-observation", { practiceHours: 400, studyHours: 200, note: "Experienced surveyor (authored)." });
  world.science.plan({ ...basePlan("skill", ada), team: [bo], design: "observational", control: "novice", treatment: "expert", margin: 3 });
  for (let i = 0; i < 6; i++) {
    world.science.sampleCensus("skill", { observerId: bo, siteId: estuary, speciesId: "krabby", unitId: `bo${i}`, group: "novice" });
    world.science.sampleCensus("skill", { observerId: ada, siteId: estuary, speciesId: "krabby", unitId: `ada${i}`, group: "expert" });
  }
  const a = world.science.analyse("skill");
  const truth = world.populations.population(estuary, "krabby")!;
  assert.ok(a.means.treatment! > a.means.control!, "the skilled observer misses fewer");
  assert.ok(a.means.treatment! <= truth.adults + truth.young);
  assert.deepEqual(world.science.rawData("skill")[0]!.record.conditions.season, "spring");

  const copy = WorldState.fromSnapshot(JSON.parse(world.toJSON()));
  assert.deepEqual(copy.science.analyse("skill"), a);
  assert.deepEqual(copy.science.rawData("skill"), world.science.rawData("skill"));
  const again = setup();
  const e2 = again.world.entities.create({ name: "Estuary", type: EntityType.HABITAT, habitatProfileId: "estuary", currentTime: 0 }).id;
  again.world.populations.watch(e2, { areaHa: 20 });
  again.world.populations.populate(e2, "krabby", { adults: 60 });
  again.world.science.plan({ ...basePlan("skill", again.ada), team: [again.bo], design: "observational", control: "novice", treatment: "expert" });
  const r = again.world.science.sampleCensus("skill", { observerId: again.bo, siteId: e2, speciesId: "krabby", unitId: "bo0", group: "novice" });
  assert.equal(r.value, world.science.rawData("skill")[0]!.record.value, "the same seed counts the same");
});
