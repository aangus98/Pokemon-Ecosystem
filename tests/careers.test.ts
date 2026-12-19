import assert from "node:assert/strict";
import { test } from "node:test";

import { TIME } from "../engine/clock.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";

const PAYDAY = 15 * TIME.HOUR; // the first midnight after a week from 09:00

function setup(seed = 53) {
  const world = new WorldState({ name: "Careers", startDate: "2027-04-01T09:00:00Z", seed });
  const station = world.entities.create({ name: "Coastal Research Station", type: EntityType.LOCATION, currentTime: 0 }).id;
  const person = (name: string) => world.entities.create({ name, type: EntityType.HUMAN, currentTime: 0, locationId: station }).id;
  const ada = person("Ada"), bo = person("Bo"), hale = person("Director Hale"), okafor = person("Dr Okafor"), lin = person("Registrar Lin");
  world.setPlayer(ada);
  const edu = world.education;
  for (const s of edu.skills()) edu.background(okafor, s.id, { practiceHours: 3000, studyHours: 1500, note: "Station veteran (authored)." });
  for (const s of ["field-observation", "species-identification", "specimen-handling", "data-recording"])
    edu.background(ada, s, { practiceHours: 300, studyHours: 150, note: "Years as an independent naturalist (authored)." });
  edu.appointRegistrar(lin, "field-naturalist-certificate");
  edu.appointRegistrar(lin, "laboratory-assistant-certificate");
  edu.assess({ candidateId: ada, assessorId: okafor, skillId: "species-identification", difficulty: 40 });
  edu.award(ada, "field-naturalist-certificate", lin);

  world.economy.openWallet(hale, 10_000);
  world.careers.registerEmployer(station, { name: "Coastal Research Station", payerId: hale, managers: [hale] });
  world.careers.postPosition({ id: "field-assistant", employerId: station, title: "Field Assistant", level: 1, wagePerWeek: 300, hoursPerWeek: 30,
    requirements: { credentials: ["field-naturalist-certificate"], skills: {} }, duties: ["field-observation", "data-recording"] });
  world.careers.postPosition({ id: "lab-assistant", employerId: station, title: "Laboratory Assistant", level: 2, wagePerWeek: 450, hoursPerWeek: 35,
    requirements: { credentials: ["laboratory-assistant-certificate"], skills: { "specimen-handling": 50 } }, duties: ["specimen-handling", "data-recording"] });
  const simulation = new SimulationCoordinator(world);
  const until = (t: number) => simulation.advanceTo(t);
  const hire = () => {
    const a = world.careers.apply("field-assistant", ada);
    world.careers.offer(a.id, hale);
    return world.careers.respond(a.id, ada, true).contract!;
  };
  /** A working week of five days at `hours` a day, starting the day after the week's boundary. */
  const workWeek = (contractId: string, week: number, hours: number) => {
    for (let d = 1; d <= 5; d++) { until((7 * week + d) * TIME.DAY); world.careers.logWork(contractId, hours); }
    until(7 * (week + 1) * TIME.DAY + PAYDAY);
  };
  return { world, station, ada, bo, hale, okafor, lin, until, hire, workWeek };
}

test("applications are screened against requirements, and a job offer is the applicant's to accept", () => {
  const { world, ada, bo, hale } = setup();
  assert.deepEqual(world.careers.apply("field-assistant", bo).reasons, ["Requires Field Naturalist Certificate."]);
  assert.deepEqual(world.careers.apply("lab-assistant", ada).reasons, ["Requires Laboratory Assistant Certificate."]);
  const a = world.careers.apply("field-assistant", ada);
  assert.equal(a.status, "shortlisted");
  assert.throws(() => world.careers.offer(a.id, bo), /Only a manager/);
  world.careers.offer(a.id, hale);
  assert.equal(world.careers.respond(a.id, ada, false).application.status, "declined", "free to say no");
  const again = world.careers.apply("field-assistant", ada);
  world.careers.offer(again.id, hale);
  const { contract } = world.careers.respond(again.id, ada, true);
  assert.deepEqual([contract!.title, contract!.wagePerWeek, contract!.hoursPerWeek], ["Field Assistant", 300, 30]);
  assert.deepEqual(world.careers.apply("field-assistant", bo).reasons, ["The position is closed."]);
});

test("wages come from the employer's funds, follow hours worked, and are owed when the employer cannot pay", () => {
  const { world, ada, hale, hire, workWeek } = setup();
  const c = hire();
  const before = world.education.hours(ada, "data-recording").practice;
  workWeek(c.id, 0, 6);
  assert.equal(world.economy.getWallet(ada).balance, 300, "a full week");
  assert.equal(world.economy.getWallet(hale).balance, 9_700, "paid out of the employer's own funds");
  assert.ok(world.education.hours(ada, "data-recording").practice > before, "work is practice");
  assert.throws(() => world.careers.logWork(c.id, 13), /12 hours/);

  workWeek(c.id, 1, 2.4);
  assert.equal(world.economy.getWallet(ada).balance, 300 + 120, "twelve of thirty hours, pro rata");

  world.economy.debit(hale, world.economy.getWallet(hale).balance);
  workWeek(c.id, 2, 6);
  assert.equal(world.careers.getContract(c.id)!.arrears, 300, "owed, not conjured");
  world.economy.credit(hale, 1_000);
  workWeek(c.id, 3, 6);
  assert.equal(world.careers.getContract(c.id)!.arrears, 0);
  assert.equal(world.economy.getWallet(ada).balance, 420 + 600, "arrears settled first, then the week");
});

test("promotion is earned by credentials and a record of good weeks; leaving is always the person's choice", () => {
  const { world, ada, bo, hale, okafor, lin, until, hire, workWeek } = setup();
  const c = hire();
  for (let w = 0; w < 3; w++) workWeek(c.id, w, 6);
  assert.throws(() => world.careers.promote(c.id, "lab-assistant", hale), /Requires Laboratory Assistant Certificate\. Needs 8 good weeks in the current role \(has 3\)\./);

  for (let w = 3; w < 8; w++) workWeek(c.id, w, 6);
  // Supervised practice and a check earn the next credential.
  for (let d = 0; d < 2; d++) { until((57 + d) * TIME.DAY); world.education.mentor({ mentorId: okafor, learnerId: ada, skillId: "specimen-handling", hours: 10 }); }
  world.education.assess({ candidateId: ada, assessorId: okafor, skillId: "specimen-handling", difficulty: 50 });
  world.education.award(ada, "laboratory-assistant-certificate", lin);
  const lab = world.careers.promote(c.id, "lab-assistant", hale);
  assert.equal(lab.title, "Laboratory Assistant");
  assert.equal(world.careers.getContract(c.id)!.endReason, "promoted");
  assert.equal(world.careers.getPosition("field-assistant")!.open, true, "the old role is open again");

  assert.throws(() => world.careers.dismiss(lab.id, hale, " "), /reason/);
  assert.throws(() => world.careers.resign(lab.id, bo), /Invalid resignation/);
  world.careers.resign(lab.id, ada, 14);
  assert.equal(world.careers.getContract(lab.id)!.status, "ending");
  until(59 * TIME.DAY + 14 * TIME.DAY + PAYDAY);
  assert.equal(world.careers.getContract(lab.id)!.status, "ended");
  const history = world.careers.career(ada);
  assert.deepEqual(history.map(h => [h.title, h.endReason]), [["Field Assistant", "promoted"], ["Laboratory Assistant", "resigned"]]);
  assert.ok(history[0]!.earned >= 8 * 300);
});

test("contracted hours are capped across jobs, and careers survive a reload", () => {
  const { world, station, ada, hale, hire } = setup();
  const c = hire();
  world.careers.postPosition({ id: "night-watch", employerId: station, title: "Night Watch", level: 1, wagePerWeek: 200, hoursPerWeek: 35,
    requirements: { credentials: [], skills: {} }, duties: ["field-observation"] });
  const a = world.careers.apply("night-watch", ada);
  world.careers.offer(a.id, hale);
  assert.throws(() => world.careers.respond(a.id, ada, true), /60 contracted hours/);
  world.careers.logWork(c.id, 5);
  const copy = WorldState.fromSnapshot(JSON.parse(world.toJSON()));
  assert.deepEqual(copy.careers.contractsOf(ada), world.careers.contractsOf(ada));
  assert.deepEqual(copy.careers.career(ada), world.careers.career(ada));
});
