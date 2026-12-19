import assert from "node:assert/strict";
import { test } from "node:test";

import { TIME } from "../engine/clock.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";

const HYPOTHESES = [
  { id: "raises", statement: "Boat traffic raises Wingull counts.", predicts: "higher" as const },
  { id: "lowers", statement: "Boat traffic lowers Wingull counts.", predicts: "lower" as const },
  { id: "no-effect", statement: "Boat traffic makes no meaningful difference.", predicts: "none" as const }
];

function setup(seed = 97, reviewerHours = 1500) {
  const world = new WorldState({ name: "Institutions", startDate: "2027-04-01T09:00:00Z", seed });
  const person = (name: string) => world.entities.create({ name, type: EntityType.HUMAN, currentTime: 0 }).id;
  const [ada, bo, cy, dee, eli, fay, gus, hal] = ["Ada", "Bo", "Cy", "Dee", "Eli", "Fay", "Director Gus", "Editor Hal"].map(person) as [string, string, string, string, string, string, string, string];
  world.setPlayer(ada);
  for (const r of [dee, eli]) world.education.background(r, "research-design", { practiceHours: reviewerHours, studyHours: reviewerHours / 2, note: "Senior scientist (authored)." });
  world.economy.openWallet(gus, 5_000);
  world.institutions.register({ id: "coastal-station", name: "Coastal Research Station", directorId: gus, payerId: gus,
    members: [ada, bo, cy], ethicsBoard: [fay, bo], editors: [hal] });
  const plan = (id: string, investigatorId: string, extra: Record<string, unknown> = {}) => world.science.plan({
    id, investigatorId, question: "Does boat traffic change Wingull counts?", measure: "Wingull seen in a 10-minute scan",
    control: "quiet", treatment: "boats", design: "controlled", sampling: "random", perGroup: 6, margin: 2, hypotheses: HYPOTHESES, ...extra
  });
  /** Run and conclude a controlled study whose boat days differ by `effect`. */
  const run = (id: string, investigatorId: string, effect: number | "noise", team: string[] = []) => {
    plan(id, investigatorId, { team });
    const spread: Record<string, number[]> = { quiet: [1, 15, 4, 12, 7, 9], boats: [14, 2, 10, 5, 13, 4] };
    for (let i = 0; i < 12; i++) {
      const group = world.science.assign(id, `${id}-${i}`);
      const value = effect === "noise" ? spread[group]!.shift()! : 12 + (group === "boats" ? effect : 0) + (i % 3);
      world.science.record(id, { observerId: investigatorId, unitId: `${id}-${i}`, group, value });
    }
    return world.science.conclude(id, investigatorId);
  };
  return { world, ada, bo, cy, dee, eli, fay, gus, hal, plan, run, until: (t: number) => new SimulationCoordinator(world).advanceTo(t) };
}

test("a study involving Pokémon collects no data until an independent ethics board approves it", () => {
  const { world, ada, bo, fay, plan } = setup();
  plan("handling", ada, { team: [bo] });
  world.institutions.affiliate("handling", "coastal-station", ada, { involvesPokemon: true, invasive: true, disturbance: "high" });
  world.science.assign("handling", "u1");
  const group = world.science.study("handling")!.assignments["u1"]!;
  assert.throws(() => world.science.record("handling", { observerId: ada, unitId: "u1", group, value: 3 }), /Ethics approval is needed/);
  assert.throws(() => world.institutions.reviewEthics("handling", bo), /study team/);
  assert.equal(world.institutions.reviewEthics("handling", fay).reason, "Invasive work needs welfare measures.");
  assert.throws(() => world.science.record("handling", { observerId: ada, unitId: "u1", group, value: 3 }), /refused/);
  world.institutions.amendEthics("handling", ada, { welfareMeasures: "Handling under five minutes; a veterinary technician present." });
  const approved = world.institutions.reviewEthics("handling", fay);
  assert.equal(approved.status, "approved-with-conditions");
  assert.equal(approved.conditions.length, 2);
  world.science.record("handling", { observerId: ada, unitId: "u1", group, value: 3 });

  plan("tide-tables", ada);
  assert.equal(world.institutions.affiliate("tide-tables", "coastal-station", ada, { involvesPokemon: false }).status, "not-required");
});

test("funding goes to the strongest eligible plans while the institution's real money lasts", () => {
  const { world, ada, bo, cy, gus, plan, until } = setup();
  world.institutions.openCall({ id: "spring-call", institutionId: "coastal-station", budget: 1_000, closesAt: 7 * TIME.DAY }, gus);
  plan("controlled", ada);
  plan("survey", bo, { design: "observational", sampling: "convenience" });
  plan("tagging", cy);
  world.institutions.affiliate("tagging", "coastal-station", cy, { involvesPokemon: true });
  world.institutions.propose({ callId: "spring-call", studyId: "survey", applicantId: bo, amount: 500 });
  world.institutions.propose({ callId: "spring-call", studyId: "controlled", applicantId: ada, amount: 700 });
  world.institutions.propose({ callId: "spring-call", studyId: "tagging", applicantId: cy, amount: 100 });
  assert.throws(() => world.institutions.decideCall("spring-call", gus), /still open/);
  until(7 * TIME.DAY);
  const decided = Object.fromEntries(world.institutions.decideCall("spring-call", gus).map(p => [p.studyId, p.outcome]));
  assert.deepEqual(decided, { controlled: "funded", survey: "declined", tagging: "ineligible" });
  assert.equal(world.economy.getWallet(ada).balance, 700);
  assert.equal(world.economy.getWallet(gus).balance, 4_300, "paid from the institution's funds");
  assert.equal(world.institutions.standing(ada), 1);
});

test("peer review checks claims against the finding; what slips through can be corrected by dispute", () => {
  const { world, ada, bo, dee, eli, hal, run } = setup();
  const finding = run("boats", ada, -6, [bo]);
  assert.equal(finding.analysis.hypotheses.find(h => h.id === "lowers")!.status, "supported");
  const m = world.institutions.submit({ studyId: "boats", venueId: "coastal-station", authors: [ada, bo], claims: { lowers: "supported", "no-effect": "supported" } });
  assert.throws(() => world.institutions.assignReviewers(m.id, hal, [bo, dee]), /independent/);
  world.institutions.assignReviewers(m.id, hal, [dee, eli]);
  const r = world.institutions.review(m.id, dee);
  assert.equal(r.recommendation, "major-revision");
  assert.match(r.issues[0]!, /Claims "no-effect" is supported, but the finding is contradicted/);
  world.institutions.review(m.id, eli);
  assert.equal((world.institutions.decideManuscript(m.id, hal) as { status: string }).status, "revise");
  world.institutions.resubmit(m.id, ada, { claims: { lowers: "supported", "no-effect": "contradicted" }, limitations: [...finding.analysis.limitations] });
  world.institutions.review(m.id, dee);
  world.institutions.review(m.id, eli);
  const pub = world.institutions.decideManuscript(m.id, hal) as { id: string; status: string };
  assert.equal(pub.status, "published");
  assert.equal(world.institutions.standing(ada), 2);
  assert.equal(world.institutions.standing(dee), 1, "two rounds of review");
  const d = world.institutions.dispute({ publicationId: pub.id, raisedBy: eli, kind: "overclaim", grounds: "The no-effect claim is too strong." });
  assert.equal(world.institutions.resolveDispute(d.id, hal).status, "dismissed");

  // Reviewers can miss problems; a later dispute corrects the record without erasing it.
  let slipped: { world: WorldState; pub: string; ada: string; cy: string; hal: string } | undefined;
  for (let seed = 1; seed <= 300 && !slipped; seed++) {
    const s = setup(seed, 180);
    s.run("boats", s.ada, -6);
    const ms = s.world.institutions.submit({ studyId: "boats", venueId: "coastal-station", authors: [s.ada], claims: { lowers: "supported", raises: "supported" } });
    s.world.institutions.assignReviewers(ms.id, s.hal, [s.dee, s.eli]);
    s.world.institutions.review(ms.id, s.dee); s.world.institutions.review(ms.id, s.eli);
    const out = s.world.institutions.decideManuscript(ms.id, s.hal) as { id: string; status: string };
    if (out.status === "published") slipped = { world: s.world, pub: out.id, ada: s.ada, cy: s.cy, hal: s.hal };
  }
  assert.ok(slipped, "a less skilled pair of reviewers sometimes misses an overclaim");
  const w = slipped.world.institutions;
  const before = w.standing(slipped.ada);
  const upheld = w.resolveDispute(w.dispute({ publicationId: slipped.pub, raisedBy: slipped.cy, kind: "overclaim", grounds: "Raises is contradicted." }).id, slipped.hal);
  assert.equal(upheld.status, "upheld");
  const corrected = w.getPublication(slipped.pub)!;
  assert.equal(corrected.status, "corrected");
  assert.deepEqual(corrected.claims, { lowers: "supported", raises: "contradicted" });
  assert.deepEqual(corrected.history[1]!.previousClaims, { lowers: "supported", raises: "supported" }, "the original claims stay on record");
  assert.ok(w.standing(slipped.ada) < before);
  assert.equal(w.standing(slipped.cy), 1);
});

test("replication changes confidence without rewriting observations", () => {
  const { world, ada, bo, cy, dee, eli, hal, run } = setup();
  run("original", ada, -6, [bo]);
  const raw = world.science.rawData("original"), finding = world.science.finding("original");
  assert.equal(world.institutions.confidence("original").level, "single study");

  run("rep-own", bo, -6);
  assert.equal(world.institutions.registerReplication("original", "rep-own").independent, false);
  assert.equal(world.institutions.confidence("original").level, "single study", "a replication by the same team counts for half");
  run("rep-cy", cy, -5);
  world.institutions.registerReplication("original", "rep-cy");
  assert.equal(world.institutions.confidence("original").level, "replicated");
  run("rep-dee", dee, -7);
  world.institutions.registerReplication("original", "rep-dee");
  assert.equal(world.institutions.confidence("original").level, "well replicated");
  assert.deepEqual(world.science.rawData("original"), raw, "observations are unchanged");
  assert.deepEqual(world.science.finding("original"), finding, "the finding is unchanged");

  // A finding that fails to replicate, and an inconclusive one that replication cannot rescue.
  run("claim", ada, 6);
  const m = world.institutions.submit({ studyId: "claim", venueId: "coastal-station", authors: [ada], claims: { raises: "supported" } });
  world.institutions.assignReviewers(m.id, hal, [dee, eli]);
  world.institutions.review(m.id, dee); world.institutions.review(m.id, eli);
  const pub = world.institutions.decideManuscript(m.id, hal) as { id: string };
  run("claim-rep-1", cy, -6); world.institutions.registerReplication("claim", "claim-rep-1");
  run("claim-rep-2", eli, 0); world.institutions.registerReplication("claim", "claim-rep-2");
  assert.equal(world.institutions.confidence("claim").level, "failed to replicate");
  const d = world.institutions.resolveDispute(world.institutions.dispute({ publicationId: pub.id, raisedBy: cy, kind: "replication", grounds: "Two replications disagree." }).id, hal);
  assert.equal(d.status, "upheld");
  assert.equal(world.institutions.getPublication(pub.id)!.status, "contested");
  assert.equal(world.science.finding("claim")!.analysis.verdict, "difference", "the original finding still reads as it was recorded");

  run("vague", ada, "noise");
  run("vague-rep", cy, -6); world.institutions.registerReplication("vague", "vague-rep");
  assert.equal(world.institutions.confidence("vague").level, "inconclusive");
  assert.equal(world.science.finding("vague")!.analysis.verdict, "inconclusive");

  const copy = WorldState.fromSnapshot(JSON.parse(world.toJSON()));
  assert.deepEqual(copy.institutions.confidence("original"), world.institutions.confidence("original"));
  assert.deepEqual(copy.institutions.getPublication(pub.id), world.institutions.getPublication(pub.id));
  assert.equal(copy.institutions.standing(cy), world.institutions.standing(cy));
});
