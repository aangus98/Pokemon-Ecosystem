import assert from "node:assert/strict";
import { test } from "node:test";

import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";

const BOLD = { aggression: 70, boldness: 60 }, TIMID = { aggression: 20, boldness: 20 };
const GENES = { size: 50, boldness: 50, curiosity: 50, sociability: 50, aggression: 50 };

function setup(seed = 17) {
  const world = new WorldState({ name: "Tactics", startDate: "2027-04-01T09:00:00Z", seed });
  const shore = world.entities.create({ name: "Shore", type: EntityType.LOCATION, currentTime: 0 }).id;
  const rowan = world.entities.create({ name: "Rowan", type: EntityType.HUMAN, currentTime: 0, locationId: shore }).id;
  world.setPlayer(rowan);
  const mon = (name: string, species: string, traits: Record<string, number> = BOLD) => {
    const id = world.entities.create({ name, type: EntityType.POKEMON, currentTime: 0, locationId: shore }).id;
    world.physiology.establish(id, species, { genes: GENES });
    world.cognition.establish(id, species, traits);
    return id;
  };
  const simulation = new SimulationCoordinator(world);
  return { world, shore, rowan, mon, simulation };
}
const OPEN = ["......", "......", "......"];
const name = (world: WorldState, id?: string) => id && world.entities.get(id)!.name;

test("every ability its body allows is usable, with no fixed number, and use builds proficiency", () => {
  const { world, mon } = setup();
  const crab = mon("Crab", "krabby"), pol = mon("Pol", "poliwag"), gull = mon("Gull", "wingull"), woop = mon("Woop", "wooper");
  assert.deepEqual(world.tactics.abilitiesOf(crab), ["strike", "pincer-grip", "froth-shield"]);
  assert.deepEqual(world.tactics.abilitiesOf(pol), ["strike", "water-jet"]);
  assert.deepEqual(world.tactics.abilitiesOf(gull), ["strike", "plunge-dive"]);
  assert.deepEqual(world.tactics.abilitiesOf(woop), ["strike", "mud-burrow"]);

  world.tactics.begin({ id: "spar", terrain: OPEN, risk: "low", participants: [{ pokemonId: crab, side: "a", x: 1, y: 1 }, { pokemonId: woop, side: "b", x: 2, y: 1 }] });
  const [first] = world.tactics.round("spar", { [crab]: { kind: "ability", abilityId: "pincer-grip", targetId: woop }, [woop]: { kind: "hold" } }).filter(e => e.actorId === crab);
  assert.equal(first!.chance, 75, "its own accuracy, unpractised, at close range in the open");
  assert.equal(world.tactics.proficiency(crab, "pincer-grip"), 2);
  assert.equal(world.tactics.proficiency(crab, "strike"), 0);
});

test("terrain shapes movement, reach and the chance to hit", () => {
  const { world, mon } = setup();
  // A swimmer covers far more water than land in a round.
  const polA = mon("Pol A", "poliwag"), polB = mon("Pol B", "poliwag"), crabA = mon("Crab A", "krabby"), crabB = mon("Crab B", "krabby");
  world.tactics.begin({ id: "water", terrain: ["wwwwwwwwww", "wwwwwwwwww"], risk: "low", participants: [{ pokemonId: polA, side: "a", x: 0, y: 0 }, { pokemonId: crabA, side: "b", x: 9, y: 1 }] });
  world.tactics.begin({ id: "land", terrain: ["s.........", ".........."], risk: "low", participants: [{ pokemonId: polB, side: "a", x: 0, y: 0 }, { pokemonId: crabB, side: "b", x: 9, y: 1 }] });
  const water = world.tactics.round("water", { [polA]: { kind: "move", x: 9, y: 0 }, [crabA]: { kind: "hold" } }).find(e => e.actorId === polA)!;
  const land = world.tactics.round("land", { [polB]: { kind: "move", x: 9, y: 0 }, [crabB]: { kind: "hold" } }).find(e => e.actorId === polB)!;
  assert.equal(water.to![0], 4, "three moves' worth of swimming");
  assert.equal(land.to![0], 1, "on land it can barely shift");

  // Reeds give cover; rock blocks sight; a water jet needs water to draw on.
  const reedsCrab = mon("Reed Crab", "krabby"), openCrab = mon("Open Crab", "krabby"), attacker1 = mon("Biter 1", "krabby"), attacker2 = mon("Biter 2", "krabby");
  world.tactics.begin({ id: "reeds", terrain: ["..r...", "......"], risk: "low", participants: [{ pokemonId: attacker1, side: "a", x: 1, y: 0 }, { pokemonId: reedsCrab, side: "b", x: 2, y: 0 }] });
  world.tactics.begin({ id: "open", terrain: ["......", "......"], risk: "low", participants: [{ pokemonId: attacker2, side: "a", x: 1, y: 0 }, { pokemonId: openCrab, side: "b", x: 2, y: 0 }] });
  const hold = (id: string) => ({ [id]: { kind: "hold" as const } });
  const inReeds = world.tactics.round("reeds", { [attacker1]: { kind: "ability", abilityId: "pincer-grip", targetId: reedsCrab }, ...hold(reedsCrab) }).find(e => e.actorId === attacker1)!;
  const inOpen = world.tactics.round("open", { [attacker2]: { kind: "ability", abilityId: "pincer-grip", targetId: openCrab }, ...hold(openCrab) }).find(e => e.actorId === attacker2)!;
  assert.deepEqual([inOpen.chance, inReeds.chance], [75, 45]);

  const jetter = mon("Jetter", "poliwag"), behindRock = mon("Behind rock", "krabby"), dryJetter = mon("Dry jetter", "poliwag"), mark = mon("Mark", "krabby");
  world.tactics.begin({ id: "rock", terrain: ["w.#.", "w.#."], risk: "low", participants: [{ pokemonId: jetter, side: "a", x: 0, y: 0 }, { pokemonId: behindRock, side: "b", x: 3, y: 0 }] });
  assert.equal(world.tactics.round("rock", { [jetter]: { kind: "ability", abilityId: "water-jet", targetId: behindRock }, ...hold(behindRock) }).find(e => e.actorId === jetter)!.detail, "Out of reach.");
  world.tactics.begin({ id: "dry", terrain: ["s...", "...."], risk: "low", participants: [{ pokemonId: dryJetter, side: "a", x: 1, y: 0 }, { pokemonId: mark, side: "b", x: 3, y: 0 }] });
  assert.equal(world.tactics.round("dry", { [dryJetter]: { kind: "ability", abilityId: "water-jet", targetId: mark }, ...hold(mark) }).find(e => e.actorId === dryJetter)!.detail, "Out of reach.", "no water under it to draw on");
});

test("injury weakens an attacker, and a badly hurt Pokémon retreats on its own", () => {
  const { world, mon } = setup();
  const fresh = mon("Fresh", "krabby"), hurt = mon("Hurt", "krabby"), t1 = mon("Target 1", "wooper"), t2 = mon("Target 2", "wooper");
  world.physiology.injure(hurt, { name: "Old wound", severity: 40, cause: "test" });
  const fight = (id: string, a: string, t: string) => {
    world.tactics.begin({ id, terrain: OPEN, risk: "low", participants: [{ pokemonId: a, side: "a", x: 1, y: 1 }, { pokemonId: t, side: "b", x: 2, y: 1 }] });
    return world.tactics.round(id, { [a]: { kind: "ability", abilityId: "pincer-grip", targetId: t }, [t]: { kind: "hold" } }).find(e => e.actorId === a)!;
  };
  const f = fight("fresh", fresh, t1), h = fight("hurt", hurt, t2);
  assert.equal(f.chance! - h.chance!, 10, "a quarter of its lost health off its accuracy");

  // Left to itself, a Pokémon below its limit makes for the edge and leaves.
  const beaten = mon("Beaten", "wooper"), bully = mon("Bully", "krabby");
  world.physiology.injure(beaten, { name: "Gash", severity: 45, cause: "test" });
  world.physiology.injure(beaten, { name: "Bruise", severity: 20, cause: "test" });
  world.tactics.begin({ id: "rout", terrain: ["......", "......", "......", "......", "......"], risk: "high", participants: [{ pokemonId: beaten, side: "a", x: 2, y: 2 }, { pokemonId: bully, side: "b", x: 4, y: 2 }] });
  const end = world.tactics.resolve("rout");
  const first = end.log.find(e => e.actorId === beaten)!;
  assert.equal(first.action, "retreat");
  assert.equal(end.participants.find(p => p.pokemonId === beaten)!.status, "retreated");
  assert.equal(end.winner, "b");
});

test("nobody is forced in: companions are asked, wild Pokémon choose, and orders can be refused", () => {
  const { world, rowan, mon } = setup();
  const pet = mon("Pet", "krabby"), shy = mon("Shy", "wooper", TIMID), spent = mon("Spent", "wooper"), rival = mon("Rival", "krabby");
  world.welfare.takeIntoCustody(pet, { custodianId: rowan, basis: "rescue" });
  for (let i = 0; i < 6; i++) world.physiology.exert(spent, { intensity: 3, durationMinutes: 30 });
  const e = world.tactics.begin({ id: "ambush", terrain: OPEN, risk: "high", participants: [
    { pokemonId: pet, side: "rowan", x: 0, y: 0, handlerId: rowan }, { pokemonId: shy, side: "wild", x: 5, y: 0 }, { pokemonId: spent, side: "wild", x: 5, y: 2 }, { pokemonId: rival, side: "wild", x: 4, y: 1 }] });
  const why = (id: string) => e.participants.find(p => p.pokemonId === id)!;
  assert.deepEqual([why(pet).status, why(pet).reasons], ["declined", ["Does not trust them enough for something risky.", "Not willing yet."]]);
  assert.deepEqual([why(shy).status, why(shy).reasons], ["declined", ["Avoids the fight."]]);
  assert.deepEqual([why(spent).status, why(spent).reasons], ["declined", ["Too tired."]]);
  assert.deepEqual([e.status, e.winner], ["ended", "wild"], "with no one willing on the other side, there is no fight");

  // Earned trust brings a companion in; once spent, it refuses its handler's order.
  for (let d = 1; d <= 8; d++) world.welfare.care(pet, { byId: rowan, kind: "feed", food: "algae" });
  world.cognition.impress(pet, { aboutId: rowan, at: world.getTime(), kind: "calmed", valence: 40, sourceRef: "test:calm" });
  const spar = world.tactics.begin({ id: "spar", terrain: OPEN, risk: "low", participants: [{ pokemonId: pet, side: "rowan", x: 0, y: 1, handlerId: rowan }, { pokemonId: rival, side: "wild", x: 1, y: 1 }] });
  assert.equal(spar.participants.find(p => p.pokemonId === pet)!.status, "active");
  for (let i = 0; i < 6; i++) world.physiology.exert(pet, { intensity: 3, durationMinutes: 30 });
  const refused = world.tactics.round("spar", { [pet]: { kind: "ability", abilityId: "pincer-grip", targetId: rival }, [rival]: { kind: "hold" } }).find(x => x.actorId === pet)!;
  assert.deepEqual([refused.action, refused.detail], ["refused", "Too tired."]);
  const away = world.tactics.round("spar", { [pet]: { kind: "retreat" }, [rival]: { kind: "hold" } }).find(x => x.actorId === pet)!;
  assert.deepEqual([away.action, away.detail], ["retreat", "Leaves the field."], "retreat is always allowed");
});

test("type interactions apply only from verified claims", () => {
  const { world, mon } = setup();
  const crab = mon("Crab", "krabby"), woop = mon("Woop", "wooper");
  assert.deepEqual(world.tactics.typeMultiplier("pincer-grip", "wooper"), { multiplier: 1, status: "unresolved" });
  // Synthetic fixture values, not canon.
  const source = { id: "pinned-game", title: "Pinned edition", medium: "game", creator: "Publisher", locator: "archive:pinned", review: "verified", contentDigest: "a".repeat(64) };
  const claim = (id: string, subject: string, predicate: string, value: string) => ({ id, subject, predicate, value, category: "official", sourceIds: ["pinned-game"] });
  world.tactics.useRegister({ version: 1, sources: [source], claims: [claim("c1", "ability:pincer-grip", "combat.element", "alpha"), claim("c2", "species:wooper", "biology.elemental-types", "beta"),
    claim("c3", "element:alpha", "combat.effectiveness:beta", "2")] } as never);
  assert.deepEqual(world.tactics.typeMultiplier("pincer-grip", "wooper"), { multiplier: 2, status: "official" });
  world.tactics.begin({ id: "typed", terrain: OPEN, risk: "low", participants: [{ pokemonId: crab, side: "a", x: 1, y: 1 }, { pokemonId: woop, side: "b", x: 2, y: 1 }] });
  let entry;
  for (let r = 0; r < 10 && !entry?.hit; r++) entry = world.tactics.round("typed", { [crab]: { kind: "ability", abilityId: "pincer-grip", targetId: woop }, [woop]: { kind: "hold" } }).find(e => e.actorId === crab);
  assert.equal(entry!.types, "official");
  assert.ok(entry!.severity! >= 48, `doubled force (${entry!.severity})`);
});

test("the same fight from the same orders, straight through or reloaded mid-way", () => {
  const run = (reload: boolean) => {
    let s = setup(23);
    const a = s.mon("A", "krabby"), b = s.mon("B", "wooper"), c = s.mon("C", "poliwag");
    s.world.tactics.begin({ id: "melee", terrain: ["ww..rr", "ww....", "....mm", "..#.mm"], risk: "high", participants: [{ pokemonId: a, side: "x", x: 3, y: 0 }, { pokemonId: b, side: "y", x: 5, y: 3 }, { pokemonId: c, side: "y", x: 0, y: 1 }] });
    for (let r = 0; r < 2; r++) s.world.tactics.round("melee");
    assert.equal(s.world.tactics.encounter("melee")!.status, "active", "reloaded mid-fight");
    if (reload) {
      const world = WorldState.fromSnapshot(JSON.parse(s.world.toJSON()));
      s = { ...s, world };
    }
    const end = s.world.tactics.resolve("melee");
    return { winner: end.winner, rounds: end.round, log: end.log.map(e => ({ ...e, actorId: name(s.world, e.actorId), targetId: name(s.world, e.targetId) })) };
  };
  const straight = run(false);
  assert.ok(straight.log.some(e => e.hit), "blows land");
  assert.deepEqual(run(true), straight);
});
