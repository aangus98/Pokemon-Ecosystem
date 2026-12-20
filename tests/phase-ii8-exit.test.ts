/** Phase II.8 exit gate: a character earns credentials through requirements;
 * inconclusive studies remain inconclusive; replication changes confidence
 * without rewriting observations. Followed along the roadmap's example path:
 * an independent naturalist is credentialed and hired, runs studies, publishes,
 * and is replicated. */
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

test("Phase II.8 exit gate", () => {
  const world = new WorldState({ name: "Exit II.8", startDate: "2027-04-01T09:00:00Z", seed: 88 });
  const station = world.entities.create({ name: "Coastal Station", type: EntityType.LOCATION, currentTime: 0 }).id;
  const person = (name: string) => world.entities.create({ name, type: EntityType.HUMAN, currentTime: 0, locationId: station }).id;
  const [ada, okafor, lin, gus, hal, ro, sol, cy, dee] = ["Ada", "Dr Okafor", "Registrar Lin", "Director Gus", "Editor Hal", "Ro", "Sol", "Cy", "Dee"].map(person) as string[] as [string, string, string, string, string, string, string, string, string];
  world.setPlayer(ada);
  const until = (t: number) => new SimulationCoordinator(world).advanceTo(t);
  for (const s of world.education.skills()) for (const p of [okafor, ro, sol])
    world.education.background(p, s.id, { practiceHours: 3000, studyHours: 1500, note: "Senior scientist (authored)." });
  world.education.appointRegistrar(lin, "field-naturalist-certificate");

  // 1. Credentials are earned through requirements.
  const naturalist = "field-naturalist-certificate";
  assert.throws(() => world.education.award(ada, naturalist, lin), /Requirements not met/);
  let day = 0, check;
  const learn = (days: number) => {
    for (let i = 0; i < days; i++) {
      until(++day * TIME.DAY);
      for (const skill of ["field-observation", "species-identification"]) { world.education.practise(ada, skill, 4); world.education.study(ada, skill, 2); }
    }
  };
  learn(14);
  while (!(check = world.education.assess({ candidateId: ada, assessorId: okafor, skillId: "species-identification", difficulty: 40 })).passed) learn(7);
  const cert = world.education.award(ada, naturalist, lin);
  assert.ok(cert.evidence.includes(`assessment:${check.id}`), "the credential rests on its evidence");

  // ...and opens a livelihood.
  world.economy.openWallet(gus, 20_000);
  world.careers.registerEmployer(station, { name: "Coastal Station", payerId: gus, managers: [gus] });
  world.careers.postPosition({ id: "field-assistant", employerId: station, title: "Field Assistant", level: 1, wagePerWeek: 300, hoursPerWeek: 30,
    requirements: { credentials: [naturalist], skills: {} }, duties: ["field-observation"] });
  assert.deepEqual(world.careers.apply("field-assistant", cy).reasons, ["Requires Field Naturalist Certificate."]);
  const application = world.careers.apply("field-assistant", ada);
  world.careers.offer(application.id, gus);
  assert.equal(world.careers.respond(application.id, ada, true).contract!.title, "Field Assistant");

  world.institutions.register({ id: "station", name: "Coastal Station", directorId: gus, payerId: gus, members: [ada, cy], editors: [hal] });
  const run = (id: string, investigatorId: string, values: (group: string, i: number) => number) => {
    world.science.plan({ id, investigatorId, question: "Does boat traffic change Wingull counts?", measure: "Wingull seen in a 10-minute scan",
      control: "quiet", treatment: "boats", design: "controlled", sampling: "random", perGroup: 6, margin: 2, hypotheses: HYPOTHESES });
    for (let i = 0; i < 12; i++) {
      const group = world.science.assign(id, `${id}-${i}`);
      world.science.record(id, { observerId: investigatorId, unitId: `${id}-${i}`, group, value: values(group, i) });
    }
    return world.science.conclude(id, investigatorId);
  };
  const publish = (studyId: string, claims: Record<string, "supported" | "contradicted" | "not-distinguished">) => {
    const m = world.institutions.submit({ studyId, venueId: "station", authors: [ada], claims, limitations: world.science.finding(studyId)!.analysis.limitations });
    world.institutions.assignReviewers(m.id, hal, [ro, sol]);
    world.institutions.review(m.id, ro); world.institutions.review(m.id, sol);
    return world.institutions.decideManuscript(m.id, hal) as { id: string; status: string };
  };

  // 2. An inconclusive study remains inconclusive: published as such, closed to more data, and not rescued by replication.
  const spread: Record<string, number[]> = { quiet: [1, 15, 4, 12, 7, 9], boats: [14, 2, 10, 5, 13, 4] };
  const vague = run("vague", ada, g => spread[g]!.shift()!);
  assert.equal(vague.analysis.verdict, "inconclusive");
  assert.equal(world.dissemination.knows(cy, "finding:vague"), null, "a private finding is not public knowledge");
  const honest = publish("vague", { raises: "not-distinguished", lowers: "not-distinguished", "no-effect": "not-distinguished" });
  assert.equal(honest.status, "published", "an honest inconclusive result can be published");
  assert.throws(() => world.science.record("vague", { observerId: ada, unitId: "more", group: "quiet", value: 1 }), /concluded/);
  run("vague-rep", cy, (g, i) => 12 + (g === "boats" ? -6 : 0) + (i % 3));
  world.institutions.registerReplication("vague", "vague-rep");
  assert.equal(world.institutions.confidence("vague").level, "inconclusive");
  assert.deepEqual(world.science.finding("vague"), vague);

  // 3. Replication changes confidence without rewriting observations.
  const effect = (d: number) => (g: string, i: number) => 12 + (g === "boats" ? d : 0) + (i % 3);
  const boats = run("boats", ada, effect(-6));
  const raw = world.science.rawData("boats");
  const pub = publish("boats", { lowers: "supported", raises: "contradicted", "no-effect": "contradicted" });
  assert.equal(pub.status, "published");
  assert.equal(world.institutions.confidence("boats").level, "single study");
  run("boats-cy", cy, effect(-5)); world.institutions.registerReplication("boats", "boats-cy");
  run("boats-dee", dee, effect(-7)); world.institutions.registerReplication("boats", "boats-dee");
  assert.equal(world.institutions.confidence("boats").level, "well replicated");
  assert.deepEqual(world.science.rawData("boats"), raw);
  assert.deepEqual(world.science.finding("boats"), boats);
  assert.ok(world.institutions.standing(ada) > 0 && world.institutions.standing(cy) > 0);

  const copy = WorldState.fromSnapshot(JSON.parse(world.toJSON()));
  assert.deepEqual(copy.institutions.confidence("boats"), world.institutions.confidence("boats"));
  assert.deepEqual(copy.science.finding("vague"), vague);
  assert.deepEqual(copy.education.credentialsOf(ada), world.education.credentialsOf(ada));
});
