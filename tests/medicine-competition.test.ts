import assert from "node:assert/strict";
import { test } from "node:test";

import { TIME } from "../engine/clock.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";
import type { Rules } from "../systems/competition.js";

const GENES = { size: 50, boldness: 50, curiosity: 50, sociability: 50, aggression: 50 };
const FOOD: Record<string, string> = { krabby: "algae", wooper: "freshwater snails", wingull: "small fish", poliwag: "algae" };

function setup(seed = 31) {
  const world = new WorldState({ name: "Medicine", startDate: "2027-04-01T09:00:00Z", seed });
  const place = (name: string) => world.entities.create({ name, type: EntityType.LOCATION, currentTime: 0 }).id;
  const harbour = place("Harbour"), street = place("High Street");
  const person = (name: string, where = harbour) => world.entities.create({ name, type: EntityType.HUMAN, currentTime: 0, locationId: where }).id;
  const rowan = person("Rowan"), vale = person("Dr Vale"), sam = person("Sam"), judge = person("Judge Moss");
  world.setPlayer(rowan);
  world.medicine.registerClinic(harbour, { name: "Harbour Clinic", vetIds: [vale] });
  const mon = (name: string, species: string, custodian?: string) => {
    const id = world.entities.create({ name, type: EntityType.POKEMON, currentTime: 0, locationId: harbour }).id;
    world.physiology.establish(id, species, { genes: GENES });
    world.cognition.establish(id, species, { ...world.cognition.getSpecies(species)!.temperament });
    if (custodian) world.welfare.takeIntoCustody(id, { custodianId: custodian, basis: "rescue" });
    return id;
  };
  /** Days of care and a calm history make it willing. */
  const bond = (id: string, person: string) => {
    const species = world.physiology.state(id).speciesId;
    for (let i = 0; i < 8; i++) world.welfare.care(id, { byId: person, kind: "feed", food: FOOD[species]! });
    world.cognition.impress(id, { aboutId: person, at: world.getTime(), kind: "calmed", valence: 40, sourceRef: `test:bond:${id}` });
  };
  const simulation = new SimulationCoordinator(world);
  return { world, harbour, street, rowan, vale, sam, judge, mon, bond, until: (t: number) => simulation.advanceTo(t) };
}

test("a vet examines, treats and keeps private records, with the custodian's consent or as an emergency", () => {
  const { world, street, rowan, vale, sam, mon } = setup();
  const pinch = mon("Pinch", "krabby", rowan), stray = mon("Stray", "wooper");
  const cut = world.physiology.injure(pinch, { name: "Cracked shell", severity: 35, cause: "rockfall" });
  world.entities.move(rowan, street, 0);
  assert.throws(() => world.medicine.examine(pinch, { vetId: vale }), /custodian must be present/);
  world.entities.move(rowan, world.entities.get(pinch)!.locationId!, 0);

  const exam = world.medicine.examine(pinch, { vetId: vale });
  assert.equal(exam.consent, "custodian");
  assert.deepEqual(exam.findings.map(f => [f.name, f.severity]), [["Cracked shell", 35]]);
  assert.deepEqual(exam.plan, [`Treat cracked shell (${cut.id}).`, "Rest; begin rehabilitation."]);
  assert.deepEqual([exam.fit, exam.unfitBecause], [false, ["An unhealed condition.", "Health below 80."]]);
  world.medicine.treat(pinch, { vetId: vale, conditionId: cut.id });
  assert.equal(world.physiology.state(pinch).conditions[0]!.treated, true);

  world.physiology.injure(stray, { name: "Hook wound", severity: 15, cause: "fishing line" });
  assert.equal(world.medicine.examine(stray, { vetId: vale }).consent, "emergency", "a wild Pokémon can be helped");
  assert.equal(world.medicine.giveFluids(stray, { vetId: vale }).kind, "fluids");

  assert.equal(world.medicine.records(pinch, rowan).treatments.length, 1);
  assert.equal(world.medicine.records(pinch, vale).exams.length, 1);
  assert.throws(() => world.medicine.records(pinch, sam), /private/);
});

test("rehabilitation moves from rest to conditioning to clearance, as the body allows", () => {
  const { world, rowan, vale, mon, until } = setup();
  const pinch = mon("Pinch", "krabby", rowan);
  const cut = world.physiology.injure(pinch, { name: "Torn claw", severity: 45, cause: "fight" });
  world.medicine.startRehabilitation(pinch, { vetId: vale, goal: "return" });
  world.medicine.treat(pinch, { vetId: vale, conditionId: cut.id });
  assert.equal(world.medicine.stage(pinch), "rest");
  assert.deepEqual(world.medicine.conditioning(pinch, { vetId: vale }), { done: false, reasons: ["Still needs rest."] });

  let day = 0;
  while (world.medicine.stage(pinch) === "rest") until(++day * TIME.DAY);
  assert.equal(world.medicine.stage(pinch), "conditioning");
  assert.equal(day, 1, "treated and resting, a day takes it below the line");
  while (world.medicine.stage(pinch) === "conditioning") {
    assert.equal(world.medicine.conditioning(pinch, { vetId: vale }).done, true);
    until(++day * TIME.DAY);
    world.medicine.nutritionSupport(pinch, { vetId: vale });
  }
  assert.equal(world.medicine.stage(pinch), "ready");
  assert.equal(world.medicine.records(pinch, rowan).rehabilitation!.sessions >= 3, true);
  const exam = world.medicine.examine(pinch, { vetId: vale });
  assert.equal(exam.fit, true, exam.unfitBecause.join(" "));
  assert.equal(world.medicine.stage(pinch), "cleared");
  assert.equal(world.medicine.lastClearance(pinch), exam.at);
});

test("competitions must be safe to run, and entry needs clearance, freshness and the Pokémon's own agreement", () => {
  const { world, harbour, rowan, vale, sam, judge, mon, bond } = setup();
  const safe: Rules = { clearanceDays: 7, minHealth: 80, maxFatigue: 40, stopHealth: 60, maxRounds: 10 };
  assert.throws(() => world.competition.define({ id: "brawl", kind: "bout", venueId: harbour, officialId: judge, rules: { ...safe, stopHealth: 20 } }), /stop a bout before health falls below 50/);
  assert.throws(() => world.competition.define({ id: "marathon", kind: "bout", venueId: harbour, officialId: judge, rules: { ...safe, maxRounds: 99 } }), /1 to 20 rounds/);
  assert.throws(() => world.competition.define({ id: "claws", kind: "skills", venueId: harbour, officialId: judge, rules: { ...safe, events: [{ id: "grip", abilityId: "pincer-grip" }] } }), /noncombat/);
  world.competition.define({ id: "spring-bouts", kind: "bout", venueId: harbour, officialId: judge, rules: safe });

  const pinch = mon("Pinch", "krabby", rowan);
  assert.deepEqual(world.competition.enter("spring-bouts", { pokemonId: pinch, handlerId: sam }).reasons.slice(0, 2), ["Only its custodian can enter it.", "Needs a veterinary clearance from the last 7 days."]);
  world.medicine.examine(pinch, { vetId: vale });
  const unwilling = world.competition.enter("spring-bouts", { pokemonId: pinch, handlerId: rowan });
  assert.deepEqual([unwilling.status, unwilling.reasons], ["rejected", ["Not willing yet."]], "cleared, but it does not yet trust its custodian");
  bond(pinch, rowan);
  for (let i = 0; i < 3; i++) world.physiology.exert(pinch, { intensity: 2, durationMinutes: 30 });
  assert.match(world.competition.enter("spring-bouts", { pokemonId: pinch, handlerId: rowan }).reasons.join(" "), /Too tired to compete/);
});

test("a refereed bout stops before anyone is badly hurt, and the result joins each companion's record", () => {
  const { world, harbour, rowan, vale, sam, judge, mon, bond } = setup();
  world.competition.define({ id: "spring-bouts", kind: "bout", venueId: harbour, officialId: judge, rules: { clearanceDays: 7, minHealth: 80, maxFatigue: 40, stopHealth: 70, maxRounds: 12 } });
  const pinch = mon("Pinch", "krabby", rowan), snap = mon("Snap", "krabby", sam);
  for (const [id, who] of [[pinch, rowan], [snap, sam]] as const) {
    bond(id, who);
    world.medicine.examine(id, { vetId: vale });
    world.cognition.impress(id, { aboutId: who, at: world.getTime(), kind: "calmed", valence: 30, sourceRef: `test:more:${id}` });
    assert.equal(world.competition.enter("spring-bouts", { pokemonId: id, handlerId: who }).status, "accepted");
  }
  const r = world.competition.bout("spring-bouts", pinch, snap);
  assert.ok(["referee", "points", "retreat"].includes(r.stoppedBy!), r.stoppedBy);
  assert.ok([pinch, snap].every(id => world.physiology.state(id).health >= 40), "the referee stops it within a blow of the limit");
  assert.equal(world.tactics.encounter(r.encounterId!)!.status, "ended");
  assert.deepEqual(world.competition.resultsFor(pinch).map(x => x.competitionId), ["spring-bouts"]);
  assert.equal(world.competition.resultsFor(snap).length, 1);
});

test("skills contests test noncombat abilities and movement; practice helps, and a spent Pokémon is scratched", () => {
  const { world, harbour, rowan, vale, sam, judge, mon, bond } = setup();
  world.competition.define({ id: "shore-games", kind: "skills", venueId: harbour, officialId: judge,
    rules: { clearanceDays: 7, minHealth: 80, maxFatigue: 50, events: [{ id: "swim", mode: "swim" }, { id: "burrow", abilityId: "mud-burrow" }] } });
  const woop = mon("Woop", "wooper", rowan), pol = mon("Pol", "poliwag", sam), gull = mon("Gull", "wingull", sam);
  for (const [id, who] of [[woop, rowan], [pol, sam], [gull, sam]] as const) {
    bond(id, who);
    world.medicine.examine(id, { vetId: vale });
    assert.equal(world.competition.enter("shore-games", { pokemonId: id, handlerId: who }).status, "accepted");
  }
  for (let i = 0; i < 5; i++) assert.equal(world.competition.train(woop, { handlerId: rowan, abilityId: "mud-burrow" }).done, true);
  assert.equal(world.competition.practised(woop, "ability:mud-burrow"), 10);
  assert.throws(() => world.competition.train(woop, { handlerId: rowan, abilityId: "pincer-grip" }), /noncombat/);
  while (world.physiology.state(gull).fatigue < 80) world.physiology.exert(gull, { intensity: 3, durationMinutes: 30 });

  const r = world.competition.skills("shore-games");
  const of = (id: string) => r.placings.find(p => p.pokemonId === id)!;
  assert.equal(of(woop).place, 1, "the only burrower, and practised");
  assert.match(of(gull).note, /swim: scratched \(Too tired\.\)/);
  assert.match(of(pol).note, /burrow: cannot\./);
  assert.ok(of(pol).score > 60, "a strong swimmer");
});

test("medical and competition records survive a reload", () => {
  const { world, harbour, rowan, vale, judge, mon } = setup();
  const pinch = mon("Pinch", "krabby", rowan);
  world.physiology.injure(pinch, { name: "Scrape", severity: 25, cause: "rocks" });
  world.medicine.startRehabilitation(pinch, { vetId: vale, goal: "release" });
  world.medicine.examine(pinch, { vetId: vale });
  world.competition.define({ id: "games", kind: "skills", venueId: harbour, officialId: judge, rules: { clearanceDays: 3, minHealth: 80, maxFatigue: 50, events: [{ id: "walk", mode: "walk" }] } });
  const copy = WorldState.fromSnapshot(JSON.parse(world.toJSON()));
  assert.deepEqual(copy.medicine.records(pinch, rowan), world.medicine.records(pinch, rowan));
  assert.deepEqual(copy.medicine.stage(pinch), world.medicine.stage(pinch));
  assert.deepEqual(copy.competition.competition("games"), world.competition.competition("games"));
});
