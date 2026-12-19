import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { TIME } from "../engine/clock.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";
import type { BiologicalProfile } from "../systems/biology.js";
import type { EvolutionProcess } from "../systems/evolution.js";

const json = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));

// Synthetic species and processes (test fixtures, not canon).
const species = (speciesId: string, massKg: [number, number], maturityDays: number): BiologicalProfile => ({ speciesId,
  anatomy: { bodyPlan: "amphibian", features: ["limbs", "tail"], respiration: ["lungs"], thermoregulation: "ectotherm", massKg, lengthM: [0.2, 0.4] },
  locomotion: { walk: 40, swim: 60 }, metabolism: { restingEnergyPerDay: 20 * (massKg[1] / 2) ** 0.75, maxDaysWithoutFood: 12, maxHoursWithoutDrinking: 48 },
  senses: { vision: 40, hearing: 30, smell: 40, vibration: 50, nightVision: 40 },
  tolerance: { temperatureC: [0, 30], salinity: ["fresh", "brackish"], waterDependence: "none", maxHoursDry: null },
  reproduction: { maturityDays, lifespanYears: 3, breedingSeasons: ["spring"], offspring: [3, 8], incubationDays: 5, parentalCare: "none" },
  genetics: { size: 0.5 }, abilities: [] });
const newtToEft: EvolutionProcess = { id: "test-newt-change", speciesId: "test-newt", kind: "metamorphosis", into: "test-eft",
  description: "A grown, practised newt kept in mild water changes over half a day.",
  requires: { maturity: 1, grown: 0.95, experience: 100, health: 60, nutrition: 40, environment: { inWater: true, temperatureC: [10, 25] } },
  trigger: { kind: "sustained", hours: 24 }, durationHours: 12 };
const GENES = { size: 100, boldness: 50, curiosity: 50, sociability: 50, aggression: 50 };
const WET = { temperatureC: 18, inWater: true, waterAvailable: true };
const DRY = { temperatureC: 18, inWater: false, waterAvailable: true };

function setup(seed = 5) {
  const world = new WorldState({ name: "Evolution", startDate: "2027-04-01T09:00:00Z", seed });
  const room = world.entities.create({ name: "Care room", type: EntityType.LOCATION, currentTime: 0 }).id;
  const estuary = world.entities.create({ name: "South Estuary", type: EntityType.HABITAT, habitatProfileId: "estuary", currentTime: 0 }).id;
  const mon = (name: string, where = room) => world.entities.create({ name, type: EntityType.POKEMON, currentTime: 0, locationId: where }).id;
  const simulation = new SimulationCoordinator(world);
  const link = { habitats: [], activeHours: [{ start: 8, end: 18 }] };
  world.biology.defineSpecies(species("test-newt", [1, 2], 10), link);
  world.biology.defineSpecies(species("test-eft", [3, 6], 30), link);
  return { world, room, estuary, mon, until: (t: number) => simulation.advanceTo(t) };
}
/** A newt raised from birth, fed daily and practised, ready in every way but its surroundings by day 12. */
function raise(s: ReturnType<typeof setup>, process: EvolutionProcess = newtToEft) {
  s.world.evolution.defineProcess(process);
  const newt = s.mon("Newt");
  s.world.physiology.establish(newt, "test-newt", { ageDays: 0, genes: GENES });
  s.world.physiology.setSurroundings(newt, DRY);
  return newt;
}
const feedDaily = (s: ReturnType<typeof setup>, id: string, from: number, to: number) => { for (let d = from; d <= to; d++) { s.until(d * TIME.DAY); s.world.physiology.feed(id, "anything"); } };

test("bundled processes are documented design and never say what a species becomes without verified evidence", () => {
  const { world, estuary, mon, until } = setup();
  const data = json("../data/evolution.json");
  assert.deepEqual(data.sourceIds, ["living-world-design-register"]);
  assert.ok(data.processes.every((p: EvolutionProcess) => p.into === null && p.description), "no bundled process names an outcome");
  assert.equal(json("../data/canon-source-register.json").claims.length, 0);
  for (const p of data.processes) {
    assert.deepEqual(world.evolution.checkProcess(p), [], `${p.id} fits its species' biology`);
    assert.equal(world.evolution.outcomeOf(p.id).status, "unresolved");
  }
  // Processes must fit the body: water the species cannot bear, or a stray outcome, is refused.
  assert.match(world.evolution.checkProcess({ ...newtToEft, requires: { ...newtToEft.requires, environment: { salinity: ["marine"] } } }).join(" "), /tolerates/);
  assert.match(world.evolution.checkProcess({ ...newtToEft, into: "no-such-species" }).join(" "), /outcome/);
  assert.match(world.evolution.checkProcess({ ...newtToEft, description: "" }).join(" "), /documented/);

  // A Wooper meeting every condition becomes ready, but cannot complete what no verified source establishes.
  const woop = mon("Woop", estuary);
  world.physiology.establish(woop, "wooper", { genes: { ...GENES, size: 50 } });
  world.evolution.recordExperience(woop, 600, "foraging");
  for (let d = 1; d <= 4; d++) { until(d * TIME.DAY); world.physiology.feed(woop, json("../data/species.json").find((x: { id: string }) => x.id === "wooper").diet[0]); }
  const [r] = world.evolution.readiness(woop);
  assert.ok(r!.ready, JSON.stringify(r!.conditions.filter(c => !c.met)));
  assert.equal(r!.heldHours, 72, "held for the whole span");
  assert.equal(world.evolution.transformation(woop), null);
  assert.equal(world.physiology.state(woop).speciesId, "wooper");

  // A verified, uncontested official claim resolves the outcome. (Synthetic values.)
  const source = { id: "pinned-game", title: "Pinned edition", medium: "game", creator: "Publisher", locator: "archive:pinned", review: "verified", contentDigest: "a".repeat(64) };
  const claim = { id: "woop-dev", subject: "species:wooper", predicate: "development.evolves-into", value: "test-eft", category: "official", sourceIds: ["pinned-game"] };
  world.evolution.useRegister({ version: 1, sources: [source], claims: [claim, { ...claim, id: "woop-dev-2", value: "test-newt" }] } as never);
  assert.equal(world.evolution.outcomeOf("wooper-development").status, "unresolved", "contested claims settle nothing");
  world.evolution.useRegister({ version: 1, sources: [source], claims: [claim] } as never);
  assert.deepEqual(world.evolution.outcomeOf("wooper-development"), { status: "official", into: "test-eft", sourceIds: ["pinned-game"] });
  until(4 * TIME.DAY + TIME.HOUR);
  assert.equal(world.evolution.transformation(woop)?.into, "test-eft");
  until(6 * TIME.DAY + TIME.HOUR);
  assert.equal(world.physiology.state(woop).speciesId, "test-eft");
  assert.deepEqual(world.evolution.history(woop)[0]!.outcome.sourceIds, ["pinned-game"]);
});

test("evolution waits for maturity, growth, experience and surroundings, then takes time and is recorded with its evidence", () => {
  const s = setup(), { world, until } = s;
  const newt = raise(s);
  feedDaily(s, newt, 1, 5);
  const early = world.evolution.readiness(newt)[0]!;
  assert.deepEqual(early.conditions.filter(c => !c.met).map(c => c.id), ["maturity", "grown", "experience", "water"]);

  // Practice builds experience through its body.
  for (let i = 0; i < 2; i++) assert.equal(world.physiology.exert(newt, { intensity: 2, durationMinutes: 30 }).status, "done");
  assert.equal(world.evolution.experience(newt), 120);
  feedDaily(s, newt, 6, 12);
  assert.deepEqual(world.evolution.readiness(newt)[0]!.conditions.filter(c => !c.met).map(c => c.id), ["water"], "only its surroundings are missing");
  assert.equal(world.evolution.transformation(newt), null, "dry, it does not change however long it waits");

  // Kept in mild water, every condition holds hour after hour; after a day the change begins.
  world.physiology.setSurroundings(newt, WET);
  until(12 * TIME.DAY + 23 * TIME.HOUR);
  assert.equal(world.evolution.readiness(newt)[0]!.heldHours, 23);
  assert.equal(world.evolution.transformation(newt), null);
  until(13 * TIME.DAY);
  const x = world.evolution.transformation(newt)!;
  assert.equal(x.startedAt, 13 * TIME.DAY);
  assert.ok(x.evidence.every(c => c.met));
  assert.deepEqual(world.physiology.exert(newt, { intensity: 1, durationMinutes: 10 }), { status: "refused", reasons: ["Transforming."] });

  until(13 * TIME.DAY + 11 * TIME.HOUR);
  assert.equal(world.physiology.state(newt).speciesId, "test-newt");
  until(13 * TIME.DAY + 12 * TIME.HOUR);
  const after = world.physiology.state(newt);
  assert.equal(after.speciesId, "test-eft");
  assert.equal(after.massKg, 6, "a fully grown newt becomes an eft at its full genetic size");
  assert.equal(after.ageDays, 13, "the same individual, the same age");
  const [h] = world.evolution.history(newt);
  assert.deepEqual({ processId: h!.processId, from: h!.from, into: h!.into, startedAt: h!.startedAt, completedAt: h!.completedAt, outcome: h!.outcome.status },
    { processId: "test-newt-change", from: "test-newt", into: "test-eft", startedAt: 13 * TIME.DAY, completedAt: 13 * TIME.DAY + 12 * TIME.HOUR, outcome: "scenario" });
  assert.deepEqual(h!.evidence.map(c => c.id), ["maturity", "grown", "experience", "health", "nutrition", "water", "temperature"]);
  assert.deepEqual(world.evolution.readiness(newt), [], "the new species has no further process");
  assert.equal(world.physiology.exert(newt, { intensity: 1, durationMinutes: 10 }).status, "done");
});

test("lapsed conditions pause a transformation instead of ending it, and a poorly raised body never becomes ready", () => {
  const s = setup(), { world, until } = s;
  const newt = raise(s), runt = s.mon("Runt");
  world.physiology.establish(runt, "test-newt", { ageDays: 0, genes: GENES });
  world.physiology.setSurroundings(runt, WET);
  world.evolution.recordExperience(newt, 100, "training");
  world.evolution.recordExperience(runt, 100, "training");
  feedDaily(s, newt, 1, 12);
  world.physiology.setSurroundings(newt, WET);
  until(13 * TIME.DAY + 4 * TIME.HOUR);
  assert.equal(world.evolution.transformation(newt)!.hoursDone, 4);

  // A cold snap: it stalls, safe, and picks up again when warmth returns.
  world.physiology.setSurroundings(newt, { ...WET, temperatureC: 5 });
  until(13 * TIME.DAY + 10 * TIME.HOUR);
  assert.deepEqual([world.evolution.transformation(newt)!.hoursDone, world.evolution.transformation(newt)!.paused], [4, true]);
  world.physiology.setSurroundings(newt, WET);
  until(13 * TIME.DAY + 17 * TIME.HOUR);
  assert.equal(world.physiology.state(newt).speciesId, "test-newt", "an hour still to go");
  until(13 * TIME.DAY + 18 * TIME.HOUR);
  assert.equal(world.physiology.state(newt).speciesId, "test-eft");
  assert.equal(world.evolution.history(newt)[0]!.completedAt, 13 * TIME.DAY + 18 * TIME.HOUR, "twelve hours of change plus six paused");

  // Never fed, the runt is old enough and practised but stays too small to change.
  const runtReady = world.evolution.readiness(runt)[0]!;
  assert.ok(!runtReady.ready);
  assert.deepEqual(runtReady.conditions.filter(c => !c.met).map(c => c.id), ["grown", "health", "nutrition"], "stunted, starved and ill");
  assert.equal(world.evolution.transformation(runt), null);
});

test("a stimulus starts a process only when every condition already holds", () => {
  const s = setup(), { world } = s;
  const newt = raise(s, { ...newtToEft, id: "test-newt-spark", trigger: { kind: "stimulus", stimulus: "test-spark" }, requires: { ...newtToEft.requires, environment: undefined } });
  assert.deepEqual(world.evolution.expose(newt, "something-else"), { started: false, unmet: ["Nothing in its biology answers that stimulus."] });
  const young = world.evolution.expose(newt, "test-spark");
  assert.equal(young.started, false);
  assert.ok(young.unmet.some(u => u.startsWith("Age 0 of 10")), young.unmet.join(" "));
  world.evolution.recordExperience(newt, 150, "training");
  feedDaily(s, newt, 1, 12);
  assert.equal(world.evolution.transformation(newt), null, "no stimulus, no change, however ready");
  assert.deepEqual(world.evolution.expose(newt, "test-spark"), { started: true, processId: "test-newt-spark", unmet: [] });
  s.until(12 * TIME.DAY + 12 * TIME.HOUR);
  assert.equal(world.physiology.state(newt).speciesId, "test-eft");
});

test("the same development whether watched, glanced at, or reloaded", () => {
  const run = (style: "straight" | "peek" | "reload") => {
    let s = setup(9);
    const newt = raise(s);
    s.world.evolution.recordExperience(newt, 100, "training");
    for (let d = 1; d <= 14; d++) {
      for (let h = 0; h < 24; h += 5) {
        s.until((d - 1) * TIME.DAY + h * TIME.HOUR);
        if (style === "peek") { s.world.evolution.readiness(newt); s.world.physiology.state(newt); }
      }
      if (style === "reload" && d === 12) {
        const world = WorldState.fromSnapshot(JSON.parse(s.world.toJSON()));
        const simulation = new SimulationCoordinator(world);
        s = { ...s, world, until: (t: number) => simulation.advanceTo(t) };
      }
      s.until(d * TIME.DAY);
      s.world.physiology.feed(newt, "anything");
      if (d === 12) s.world.physiology.setSurroundings(newt, WET);
    }
    const { pokemonId: _p, ...body } = s.world.physiology.state(newt);
    const history = s.world.evolution.history(newt);
    return { body, history };
  };
  const straight = run("straight");
  assert.equal(straight.history.length, 1);
  assert.deepEqual(run("peek"), straight);
  assert.deepEqual(run("reload"), straight);
});
