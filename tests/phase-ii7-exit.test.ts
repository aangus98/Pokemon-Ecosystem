/** Phase II.7 exit gate: "Fatigue can cause a refusal; evolution meets known biological conditions;
 * relocation counts once; tactical results respond to terrain and injury without forced involvement." */
import assert from "node:assert/strict";
import { test } from "node:test";

import { TIME } from "../engine/clock.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";
import type { BiologicalProfile } from "../systems/biology.js";

const GENES = { size: 100, boldness: 50, curiosity: 50, sociability: 50, aggression: 50 };

test("Phase II.7 exit gate", () => {
  const world = new WorldState({ name: "Exit II.7", startDate: "2027-04-01T09:00:00Z", seed: 77 });
  const shore = world.entities.create({ name: "Shore", type: EntityType.LOCATION, currentTime: 0 }).id;
  const estuary = world.entities.create({ name: "South Estuary", type: EntityType.HABITAT, habitatProfileId: "estuary", currentTime: 0 }).id;
  const pond = world.entities.create({ name: "Mill Pond", type: EntityType.HABITAT, habitatProfileId: "freshwater-pond", currentTime: 0 }).id;
  const rowan = world.entities.create({ name: "Rowan", type: EntityType.HUMAN, currentTime: 0, locationId: shore }).id;
  world.setPlayer(rowan);
  const mon = (name: string, species: string, where = shore, traits?: Record<string, number>) => {
    const id = world.entities.create({ name, type: EntityType.POKEMON, currentTime: 0, locationId: where }).id;
    world.physiology.establish(id, species, { genes: { ...GENES, size: 50 } });
    if (world.cognition.getSpecies(species)) world.cognition.establish(id, species, traits ?? { ...world.cognition.getSpecies(species)!.temperament });
    return id;
  };
  const simulation = new SimulationCoordinator(world);

  // 1. Fatigue can cause a refusal — even of a trusted handler.
  const pinch = mon("Pinch", "krabby");
  world.welfare.takeIntoCustody(pinch, { custodianId: rowan, basis: "rescue" });
  for (let i = 0; i < 8; i++) world.welfare.care(pinch, { byId: rowan, kind: "feed", food: "algae" });
  world.cognition.impress(pinch, { aboutId: rowan, at: 0, kind: "calmed", valence: 40, sourceRef: "exit:calm" });
  const ask = () => world.welfare.request(pinch, { handlerId: rowan, task: "Carry the line", intensity: 2, durationMinutes: 30, risk: "low" });
  assert.equal(ask().decision, "cooperate");
  while (world.physiology.state(pinch).fatigue < 80) world.physiology.exert(pinch, { intensity: 3, durationMinutes: 30 });
  assert.deepEqual(ask().reasons, ["Too tired."]);

  // 2. Evolution meets known biological conditions (synthetic species and process, not canon).
  const profile = (speciesId: string, massKg: [number, number], maturityDays: number): BiologicalProfile => ({ speciesId,
    anatomy: { bodyPlan: "amphibian", features: ["limbs", "tail"], respiration: ["lungs"], thermoregulation: "ectotherm", massKg, lengthM: [0.2, 0.4] },
    locomotion: { walk: 40, swim: 60 }, metabolism: { restingEnergyPerDay: 20 * (massKg[1] / 2) ** 0.75, maxDaysWithoutFood: 12, maxHoursWithoutDrinking: 48 },
    senses: { vision: 40, hearing: 30, smell: 40, vibration: 50, nightVision: 40 },
    tolerance: { temperatureC: [0, 30], salinity: ["fresh"], waterDependence: "none", maxHoursDry: null },
    reproduction: { maturityDays, lifespanYears: 3, breedingSeasons: ["spring"], offspring: [3, 8], incubationDays: 5, parentalCare: "none" },
    genetics: { size: 0.5 }, abilities: [] });
  const link = { habitats: [], activeHours: [{ start: 8, end: 18 }] };
  world.biology.defineSpecies(profile("test-newt", [1, 2], 2), link);
  world.biology.defineSpecies(profile("test-eft", [3, 6], 10), link);
  world.evolution.defineProcess({ id: "newt-change", speciesId: "test-newt", kind: "metamorphosis", into: "test-eft", description: "Grown and practised, in mild water.",
    requires: { maturity: 1, grown: 0.9, experience: 50, health: 60, nutrition: 30, environment: { inWater: true, temperatureC: [10, 25] } }, trigger: { kind: "sustained", hours: 6 }, durationHours: 6 });
  const newt = world.entities.create({ name: "Newt", type: EntityType.POKEMON, currentTime: 0, locationId: shore }).id;
  world.physiology.establish(newt, "test-newt", { ageDays: 0, genes: GENES });
  world.physiology.setSurroundings(newt, { temperatureC: 18, inWater: true, waterAvailable: true });
  world.evolution.recordExperience(newt, 50, "foraging");
  for (let d = 1; d <= 3; d++) { simulation.advanceTo(d * TIME.DAY); world.physiology.feed(newt, "anything"); }
  const [evolved] = world.evolution.history(newt);
  assert.equal(world.physiology.state(newt).speciesId, "test-eft");
  assert.ok(evolved!.evidence.every(c => c.met), "every condition was met when it began");
  assert.ok(evolved!.startedAt >= 2 * TIME.DAY, "not before maturity");

  // 3. Relocation counts once.
  world.populations.watch(estuary, { areaHa: 20 });
  world.populations.watch(pond, { areaHa: 10 });
  world.populations.populate(estuary, "wooper", { adults: 30 });
  const woop = mon("Woop", "wooper", estuary);
  for (let i = 0; i < 3; i++) world.welfare.relocate(woop, { to: pond, byId: rowan, reason: "Dredging", ref: "relocation-1" });
  assert.equal(world.welfare.record(woop)!.relocations.length, 1);
  assert.equal(world.populations.adjustments().filter(a => a.ref === "relocation-1").length, 2, "one out, one in");
  const total = world.populations.census().filter(e => e.speciesId === "wooper").reduce((a, e) => a + world.populations.population(e.siteId, "wooper")!.adults, 0);
  assert.ok(Math.abs(total - 30) < 1, `still about 30 (${total})`);

  // 4. Tactical results respond to terrain and injury, without forced involvement.
  const bold = { aggression: 70, boldness: 60 };
  const fight = (id: string, terrain: string[], attackerHurt: boolean) => {
    const a = mon(`${id} attacker`, "krabby", shore, bold), t = mon(`${id} target`, "krabby", shore, bold);
    if (attackerHurt) world.physiology.injure(a, { name: "Bruise", severity: 40, cause: "exit" });
    world.tactics.begin({ id, terrain, risk: "low", participants: [{ pokemonId: a, side: "a", x: 0, y: 0 }, { pokemonId: t, side: "b", x: 1, y: 0 }] });
    return world.tactics.round(id, { [a]: { kind: "ability", abilityId: "pincer-grip", targetId: t }, [t]: { kind: "hold" } }).find(e => e.actorId === a)!.chance!;
  };
  const open = fight("open", ["....", "...."], false), reeds = fight("reeds", [".r..", "...."], false), hurt = fight("hurt", ["....", "...."], true);
  assert.ok(reeds < open && hurt < open, `open ${open}, reeds ${reeds}, hurt ${hurt}`);
  const timid = mon("Timid", "wooper", shore, { aggression: 10, boldness: 20 }), bully = mon("Bully", "krabby", shore, bold);
  const e = world.tactics.begin({ id: "unforced", terrain: ["....", "...."], risk: "high", participants: [{ pokemonId: timid, side: "a", x: 0, y: 0 }, { pokemonId: bully, side: "b", x: 3, y: 1 }] });
  assert.equal(e.participants.find(p => p.pokemonId === timid)!.status, "declined");
  assert.equal(world.physiology.state(timid).conditions.length, 0, "it was never made to fight");
});
