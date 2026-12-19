import assert from "node:assert/strict";
import { test } from "node:test";

import { TIME } from "../engine/clock.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";

function setup(seed = 41) {
  const world = new WorldState({ name: "Education", startDate: "2027-04-01T09:00:00Z", seed });
  const station = world.entities.create({ name: "Field Station", type: EntityType.LOCATION, currentTime: 0 }).id;
  const town = world.entities.create({ name: "Town", type: EntityType.LOCATION, currentTime: 0 }).id;
  const person = (name: string, where = station) => world.entities.create({ name, type: EntityType.HUMAN, currentTime: 0, locationId: where }).id;
  const ada = person("Ada"), okafor = person("Dr Okafor"), registrar = person("Registrar Lin", town), novice = person("Novice Bo");
  world.setPlayer(ada);
  // An authored expert, recorded as background rather than achievement.
  for (const s of world.education.skills()) world.education.background(okafor, s.id, { practiceHours: 3000, studyHours: 1500, note: "Thirty years at the station (authored)." });
  world.education.appointRegistrar(registrar, "field-naturalist-certificate");
  world.education.appointRegistrar(registrar, "laboratory-assistant-certificate");
  const simulation = new SimulationCoordinator(world);
  return { world, station, town, ada, okafor, registrar, novice, until: (t: number) => simulation.advanceTo(t) };
}

test("skills need both practice and understanding, with diminishing returns and only so many hours in a day", () => {
  const { world, ada, novice, until } = setup();
  const marks: number[] = [];
  for (let d = 0; d < 20; d++) {
    until(d * TIME.DAY); world.education.study(ada, "field-observation", 12); world.education.practise(novice, "field-observation", 12);
    if (d === 4 || d === 9) marks.push(world.education.proficiency(novice, "field-observation"));
  }
  marks.push(world.education.proficiency(novice, "field-observation"));
  assert.ok(marks[1]! - marks[0]! > marks[2]! - marks[1]!, `diminishing returns ${marks}`);
  assert.ok(world.education.proficiency(ada, "field-observation") <= 30, "books alone");
  assert.ok(world.education.proficiency(novice, "field-observation") <= 70, "practice alone");
  const before = world.education.proficiency(novice, "field-observation");
  until(20 * TIME.DAY);
  world.education.study(novice, "field-observation", 12);
  assert.ok(world.education.proficiency(novice, "field-observation") - before >= 5, "a day of study adds what practice could not");
  assert.throws(() => world.education.practise(novice, "field-observation", 5), /16 hours/);
});

test("mentors must know the skill and be present; supervised hours count toward both sides of a skill", () => {
  const { world, town, ada, okafor, novice } = setup();
  assert.throws(() => world.education.mentor({ mentorId: novice, learnerId: ada, skillId: "specimen-handling", hours: 2 }), /proficiency 60/);
  world.entities.move(ada, town, 0);
  assert.throws(() => world.education.mentor({ mentorId: okafor, learnerId: ada, skillId: "specimen-handling", hours: 2 }), /there with the learner/);
  world.entities.move(ada, world.entities.get(okafor)!.locationId!, 0);
  world.education.mentor({ mentorId: okafor, learnerId: ada, skillId: "specimen-handling", hours: 8 });
  assert.deepEqual(world.education.hours(ada, "specimen-handling"), { practice: 0, study: 0, mentored: 8, background: 0 });
  assert.ok(world.education.proficiency(ada, "specimen-handling") > 0);
  assert.deepEqual(world.education.history(okafor).every(e => e.kind === "background"), true, "the mentor's expertise is authored background");
  assert.throws(() => world.education.background(ada, "data-analysis", { practiceHours: 100, studyHours: 0, note: "Backfilled." }), /before play/, "no backfilling achievements once play has begun");
});

test("credentials come only from meeting every requirement, are issued by those entitled to, and rest on evidence", () => {
  const { world, ada, okafor, registrar, novice, until } = setup();
  const naturalist = "field-naturalist-certificate";
  assert.throws(() => world.education.award(ada, naturalist, registrar), /Requirements not met: Field observation 40; Species identification 40; Passed Species identification check at 40/);

  let day = 0;
  const learnDay = () => {
    until(++day * TIME.DAY);
    world.education.practise(ada, "field-observation", 4); world.education.practise(ada, "species-identification", 4);
    world.education.study(ada, "field-observation", 2); world.education.study(ada, "species-identification", 2);
  };
  while (day < 14) learnDay();
  assert.throws(() => world.education.assess({ candidateId: ada, assessorId: novice, skillId: "species-identification", difficulty: 40 }), /mastered/);
  assert.throws(() => world.education.assess({ candidateId: ada, assessorId: ada, skillId: "species-identification", difficulty: 40 }), /someone else/);
  let check = world.education.assess({ candidateId: ada, assessorId: okafor, skillId: "species-identification", difficulty: 40 });
  assert.ok(Math.abs(check.score - check.proficiency) <= 10);
  while (!check.passed) {
    assert.throws(() => world.education.assess({ candidateId: ada, assessorId: okafor, skillId: "species-identification", difficulty: 40 }), /seven days/);
    for (let i = 0; i < 7; i++) learnDay();
    check = world.education.assess({ candidateId: ada, assessorId: okafor, skillId: "species-identification", difficulty: 40 });
  }
  assert.throws(() => world.education.award(ada, naturalist, novice), /registrar or another holder/);
  assert.throws(() => world.education.award(ada, naturalist, ada), /registrar or another holder/);
  const cert = world.education.award(ada, naturalist, registrar);
  assert.ok(cert.evidence.includes(`assessment:${check.id}`));
  assert.ok(cert.evidence.some(e => e.startsWith("proficiency:field-observation:")));
  assert.deepEqual(world.education.verify(cert.id).assessments.map(a => a.id), [check.id]);
  assert.equal(world.education.verify(cert.id).valid, true);

  // The next step needs the first, plus supervised practice.
  const lab = world.education.progress(ada, "laboratory-assistant-certificate");
  assert.deepEqual(lab.requirements.filter(r => r.met).map(r => r.requirement), ["Holds Field Naturalist Certificate"]);
  assert.ok(lab.requirements.some(r => r.requirement === "20 supervised hours of Specimen handling" && !r.met));

  world.education.revoke(cert.id, "Assessment irregularity.");
  assert.equal(world.education.verify(cert.id).valid, false);
  assert.equal(world.education.progress(ada, "laboratory-assistant-certificate").requirements[0]!.met, false, "a revoked credential satisfies nothing");
});

test("education survives a reload", () => {
  const { world, ada, okafor, until } = setup();
  until(TIME.DAY);
  world.education.mentor({ mentorId: okafor, learnerId: ada, skillId: "data-recording", hours: 6 });
  world.education.assess({ candidateId: ada, assessorId: okafor, skillId: "data-recording", difficulty: 10 });
  const copy = WorldState.fromSnapshot(JSON.parse(world.toJSON()));
  assert.equal(copy.education.proficiency(ada, "data-recording"), world.education.proficiency(ada, "data-recording"));
  assert.deepEqual(copy.education.assessmentsOf(ada), world.education.assessmentsOf(ada));
  assert.deepEqual(copy.education.progress(ada, "field-naturalist-certificate"), world.education.progress(ada, "field-naturalist-certificate"));
});
