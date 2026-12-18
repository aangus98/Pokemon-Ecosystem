import assert from "node:assert/strict";
import { test } from "node:test";

import { TIME } from "../engine/clock.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";
import type { BiologicalProfile } from "../systems/biology.js";

function setup() {
  const world = new WorldState({ name: "Physiology", startDate: "2027-04-01T09:00:00Z", seed: 3 });
  const room = world.entities.create({ name: "Care room", type: EntityType.LOCATION, currentTime: 0 }).id;
  const estuary = world.entities.create({ name: "South Estuary", type: EntityType.HABITAT, habitatProfileId: "estuary", currentTime: 0 }).id;
  const player = world.entities.create({ name: "Rowan", type: EntityType.HUMAN, currentTime: 0, locationId: room }).id;
  world.setPlayer(player);
  const mon = (name: string, where = room) => world.entities.create({ name, type: EntityType.POKEMON, currentTime: 0, locationId: where }).id;
  const simulation = new SimulationCoordinator(world);
  const until = (t: number) => simulation.advanceTo(t);
  return { world, room, estuary, player, mon, until };
}
const DRY_WARM = { temperatureC: 20, inWater: false, waterAvailable: true };

test("needs fall at the species' own pace, faster with activity, and care restores them", () => {
  const { world, mon, until } = setup();
  const gull = mon("Gull"), crab = mon("Crab"), woop = mon("Woop");
  for (const [id, s] of [[gull, "wingull"], [crab, "krabby"], [woop, "wooper"]] as const) world.physiology.establish(id, s);
  world.physiology.setSurroundings(woop, { temperatureC: 15, inWater: true, waterAvailable: false });
  until(TIME.DAY);
  assert.equal(Math.round(world.physiology.state(gull).nutrition), 55, "a seabird burns through food in days");
  assert.equal(Math.round(world.physiology.state(crab).nutrition), 77, "a crab goes weeks");
  assert.equal(world.physiology.state(woop).hydration, 0, "nothing to drink for a day");
  assert.deepEqual(world.physiology.state(woop).conditions, [], "not yet ill: six hours without water must pass first");

  world.physiology.setActivity(crab, "active");
  until(2 * TIME.DAY);
  assert.equal(Math.round(world.physiology.state(crab).nutrition), 70, "twice as fast when active");
  const dehydration = world.physiology.state(woop).conditions;
  assert.deepEqual(dehydration.map(c => c.name), ["Dehydration"]);
  assert.ok(Math.abs(dehydration[0]!.since - 25.2 * TIME.HOUR) < TIME.MINUTE, "dry from hour 19.2, ill six hours later");

  assert.equal(world.physiology.feed(gull, "algae").accepted, false, "not its food");
  const fed = world.physiology.feed(gull, "small fish", 2);
  assert.ok(fed.accepted);
  assert.equal(Math.round(fed.state.nutrition), 80);
  assert.equal(world.physiology.water(woop).hydration, 100);
});

test("fatigue makes a Pokémon refuse, however willing it is; rest restores it", () => {
  const { world, player, mon, until } = setup();
  const gull = mon("Gull"), tad = mon("Tad");
  world.physiology.establish(gull, "wingull");
  world.physiology.establish(tad, "poliwag");
  world.cognition.establish(gull, "wingull", { ...world.cognition.getSpecies("wingull")!.temperament });
  const ration = world.entities.create({ name: "Ration", type: EntityType.ITEM, currentTime: 0 }).id;
  world.companions.register({ companionId: gull, handlerId: player, rationId: ration, nutrition: 80, energy: 80 });
  world.cognition.impress(gull, { aboutId: player, at: 0, kind: "calmed", valence: 30, sourceRef: "care:1" });
  assert.equal(world.cognition.react(gull, { kind: "command", actorId: player, command: "Scout" }).response, "obey");

  const hard = world.physiology.exert(gull, { intensity: 3, durationMinutes: 120 });
  assert.deepEqual(hard.status === "done" && [hard.fatigue, hard.strained], [100, true], "pushed past exhaustion, it strains a muscle");
  assert.deepEqual(world.physiology.exert(gull, { intensity: 1, durationMinutes: 10 }), { status: "refused", reasons: ["Too tired."] });
  const command = world.cognition.react(gull, { kind: "command", actorId: player, command: "Scout" });
  assert.equal(command.response, "refuse");
  assert.ok(command.reasons.some(r => r.ref === "fatigue" && r.note === "Too tired."));

  until(8 * TIME.HOUR);
  assert.equal(world.physiology.state(gull).fatigue, 20);
  assert.equal(world.physiology.exert(gull, { intensity: 1, durationMinutes: 10 }).status, "done");
  assert.equal(world.cognition.react(gull, { kind: "command", actorId: player, command: "Scout" }).response, "obey");

  // Elemental energy is spent by elemental abilities and recharges at rest.
  const jets = [1, 2, 3, 4].map(() => world.physiology.exert(tad, { intensity: 3, durationMinutes: 1, abilityId: "water-jet" }));
  assert.deepEqual(jets.map(j => j.status), ["done", "done", "done", "refused"]);
  assert.deepEqual(jets[3]!.status === "refused" && jets[3]!.reasons, ["Drained of elemental energy."]);
  assert.deepEqual(world.physiology.exert(tad, { intensity: 1, durationMinutes: 1, abilityId: "soaring" }), { status: "refused", reasons: ["Its body cannot do that."] });
  until(14 * TIME.HOUR);
  assert.equal(world.physiology.exert(tad, { intensity: 3, durationMinutes: 1, abilityId: "water-jet" }).status, "done");
});

test("the wrong surroundings make a body ill; care and treatment heal it", () => {
  const { world, mon, estuary, until } = setup();
  const woop = mon("Woop"), tad = mon("Tad", estuary);
  world.physiology.establish(woop, "wooper");
  world.physiology.establish(tad, "poliwag");
  world.physiology.setSurroundings(woop, DRY_WARM);
  until(12 * TIME.HOUR);
  const dry = world.physiology.state(woop);
  const desiccation = dry.conditions.find(c => c.name === "Desiccation")!;
  assert.equal(desiccation.since, 10 * TIME.HOUR, "dry stress from hour 4, ill six hours later");
  assert.ok(desiccation.severity > 50 && dry.health < 50, "and it worsens while still dry");
  // A pond tadpole in brackish water suffers too: the habitat it is in matters.
  assert.match(world.physiology.state(tad).conditions.map(c => c.name).join(), /Salt stress/);

  world.physiology.water(woop);
  world.physiology.setSurroundings(woop, null);
  world.physiology.treat(woop, desiccation.id);
  until(12 * TIME.HOUR + 4 * TIME.DAY);
  const healed = world.physiology.state(woop);
  assert.deepEqual(healed.conditions, []);
  assert.equal(healed.resolved[0]!.name, "Desiccation");
  assert.equal(healed.health, 100);

  const hurt = world.physiology.injure(woop, { name: "Cut fin", severity: 60, cause: "sharp rocks" });
  assert.deepEqual(world.physiology.exert(woop, { intensity: 1, durationMinutes: 5 }), { status: "refused", reasons: ["Too badly hurt."] });
  until(12 * TIME.HOUR + 6 * TIME.DAY);
  assert.ok(world.physiology.state(woop).conditions.find(c => c.id === hurt.id)!.severity < 60);
});

test("young grow toward their genetic size, and poor feeding leaves them smaller", () => {
  const { world, mon, until } = setup();
  const newt: BiologicalProfile = { speciesId: "test-newt",
    anatomy: { bodyPlan: "amphibian", features: ["limbs", "tail"], respiration: ["lungs"], thermoregulation: "ectotherm", massKg: [1, 2], lengthM: [0.2, 0.3] },
    locomotion: { walk: 40, swim: 60 }, metabolism: { restingEnergyPerDay: 20, maxDaysWithoutFood: 12, maxHoursWithoutDrinking: 48 },
    senses: { vision: 40, hearing: 30, smell: 40, vibration: 50, nightVision: 40 },
    tolerance: { temperatureC: [0, 30], salinity: ["fresh"], waterDependence: "none", maxHoursDry: null },
    reproduction: { maturityDays: 10, lifespanYears: 3, breedingSeasons: ["spring"], offspring: [3, 8], incubationDays: 5, parentalCare: "none" },
    genetics: { size: 0.5 }, abilities: [] };
  world.biology.defineSpecies(newt, { habitats: [], activeHours: [{ start: 8, end: 18 }] });
  const genes = { size: 100, boldness: 50, curiosity: 50, sociability: 50, aggression: 50 };
  const fed = mon("Fed"), hungry = mon("Hungry");
  for (const id of [fed, hungry]) world.physiology.establish(id, "test-newt", { ageDays: 0, genes });
  assert.equal(world.physiology.state(fed).massKg, 0.4, "a fifth of adult size at birth");
  for (let d = 1; d <= 12; d++) { until(d * TIME.DAY); world.physiology.feed(fed, "anything"); }
  const [a, b] = [world.physiology.state(fed), world.physiology.state(hungry)];
  assert.ok(a.mature && b.mature);
  assert.equal(a.massKg, 2, "well fed, it reaches its full genetic size");
  assert.ok(b.massKg < 1.9, `underfed, it stays smaller (${b.massKg} kg)`);
});

test("the same history whether watched hourly, glanced at, or reloaded", () => {
  const run = (style: "straight" | "peek" | "reload") => {
    const s = setup();
    const woop = s.mon("Woop");
    s.world.physiology.establish(woop, "wooper", { genes: { size: 50, boldness: 50, curiosity: 50, sociability: 50, aggression: 50 } });
    s.world.physiology.setSurroundings(woop, DRY_WARM);
    let world = s.world, until = s.until;
    for (let t = 0; t <= 30 * TIME.HOUR; t += 25 * TIME.MINUTE) {
      if (style === "peek") world.physiology.state(woop);
      if (style === "reload" && t === 15 * TIME.HOUR) {
        world = WorldState.fromSnapshot(JSON.parse(world.toJSON()));
        const sim = new SimulationCoordinator(world);
        until = (x: number) => sim.advanceTo(x);
      }
      if (style !== "straight") until(t);
    }
    until(30 * TIME.HOUR);
    const { since: _s, pokemonId: _p, ...body } = world.physiology.state(woop);
    return body;
  };
  const straight = run("straight");
  assert.deepEqual(run("peek"), straight);
  assert.deepEqual(run("reload"), straight);
  assert.equal(straight.conditions[0]!.since, 10 * TIME.HOUR);
});
