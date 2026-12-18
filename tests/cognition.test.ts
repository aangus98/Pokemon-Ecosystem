import assert from "node:assert/strict";
import { test } from "node:test";

import { TIME } from "../engine/clock.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";
import type { Situation, SpeciesCognition } from "../systems/cognition.js";

function setup(seed: number | string = 42) {
  const world = new WorldState({ name: "Cognition", startDate: "2027-04-01T09:00:00Z", seed });
  const shore = world.entities.create({ name: "Shore", type: EntityType.LOCATION, currentTime: 0 }).id;
  const human = (name: string) => world.entities.create({ name, type: EntityType.HUMAN, currentTime: 0, locationId: shore }).id;
  const player = human("Rowan"), stranger = human("Stranger");
  world.setPlayer(player);
  const mon = (name: string) => world.entities.create({ name, type: EntityType.POKEMON, currentTime: 0, locationId: shore }).id;
  return { world, shore, player, stranger, mon };
}
const baseline = (world: WorldState, speciesId: string) => ({ ...world.cognition.getSpecies(speciesId)!.temperament });

test("species meet the same stranger differently", () => {
  const { world, stranger, mon } = setup();
  for (const id of ["wingull", "wooper", "krabby", "poliwag"]) assert.equal(world.cognition.getSpecies(id)?.diet.join(), world.ecology.getSpeciesProfile(id)!.diet.join(), `${id} has a profile matching its ecology`);
  const kinds = ["wingull", "poliwag", "krabby", "wooper"] as const;
  const ids = kinds.map(k => { const id = mon(k); world.cognition.establish(id, k, baseline(world, k)); return id; });
  assert.deepEqual(ids.map(id => world.cognition.react(id, { kind: "approach", actorId: stranger }).response), ["ignore", "wary", "defend", "ignore"]);
  // Following a command takes a grasp of human cues, and then trust.
  assert.equal(world.cognition.react(ids[3]!, { kind: "command", actorId: stranger, command: "Sit" }).response, "confused");
  const refused = world.cognition.react(ids[0]!, { kind: "command", actorId: stranger, command: "Sit" });
  assert.equal(refused.response, "refuse");
  assert.equal(world.cognition.react(ids[2]!, { kind: "threaten", actorId: stranger }).response, "defend");
  assert.equal(world.cognition.react(ids[3]!, { kind: "threaten", actorId: stranger }).response, "flee");
  assert.deepEqual(world.cognition.react(ids[1]!, { kind: "offer-food", actorId: stranger, food: "algae" }).response, "accept");
  assert.deepEqual(world.cognition.react(ids[1]!, { kind: "offer-food", actorId: stranger, food: "small fish" }).reasons.find(r => r.ref === "food")!.note, "Does not eat small fish.");
});

test("individuals vary around their species, the same way on every load", () => {
  const a = setup("seed-a"), b = setup("seed-a"), c = setup("seed-b");
  const traits = (s: ReturnType<typeof setup>, ids: string[]) => ids.map(id => s.world.cognition.getMind(id)!.traits);
  const make = (s: ReturnType<typeof setup>) => ["Gull 1", "Gull 2", "Gull 3"].map(n => { const id = s.mon(n); s.world.cognition.establish(id, "wingull"); return id; });
  const [ia, ib, ic] = [make(a), make(b), make(c)];
  const base = baseline(a.world, "wingull");
  for (const t of traits(a, ia)) for (const [k, v] of Object.entries(t)) assert.ok(Math.abs(v - base[k as keyof typeof base]) <= 20);
  assert.notDeepEqual(traits(a, ia)[0], traits(a, ia)[1], "siblings differ");
  // Entity ids are random per world, so compare a restored world with its original.
  const restored = WorldState.fromSnapshot(JSON.parse(a.world.toJSON()));
  assert.deepEqual(ia.map(id => restored.cognition.getMind(id)!.traits), traits(a, ia));
  assert.equal(a.world.random.getDrawCount(), 0, "variation draws nothing from the world's random stream");
  assert.ok(ib.length === 3 && ic.length === 3);
  const authored = a.mon("Brave gull");
  assert.equal(a.world.cognition.establish(authored, "wingull", { boldness: 95 }).traits.boldness, 95);
});

test("Pokémon remember individuals for as long as their species does, and calm down with experience", () => {
  const { world, player, stranger, mon, shore } = setup();
  const tad = mon("Tad");
  world.cognition.establish(tad, "poliwag", baseline(world, "poliwag"));
  const responses: string[] = [];
  for (let i = 0; i < 6; i++) responses.push(world.cognition.react(tad, { kind: "approach", actorId: stranger }).response);
  assert.deepEqual(responses, ["wary", "wary", "wary", "wary", "wary", "ignore"], "habituates at the species' learning rate");
  assert.equal(world.cognition.react(tad, { kind: "approach", actorId: player }).response, "wary", "a different person is still a stranger");
  assert.equal(world.cognition.react(tad, { kind: "offer-food", actorId: stranger, food: "algae" }).response, "accept");
  assert.equal(world.cognition.regard(tad, stranger).familiarity, 7);
  // Poliwag remember for 18 days.
  new SimulationCoordinator(world).advanceTo(world.getTime() + 19 * TIME.DAY);
  assert.deepEqual(world.cognition.regard(tad, stranger), { trust: 0, familiarity: 0, bond: false });

  // A companion starts out trusting its handler, and a calming hand goes further.
  const ration = world.entities.create({ name: "Ration", type: EntityType.ITEM, currentTime: 0 }).id;
  const gull = mon("Gull");
  world.cognition.establish(gull, "wingull", baseline(world, "wingull"));
  world.companions.register({ companionId: gull, handlerId: player, rationId: ration, nutrition: 80, energy: 80 });
  assert.equal(world.cognition.react(gull, { kind: "command", actorId: player, command: "Scout" }).response, "refuse");
  world.cognition.impress(gull, { aboutId: player, at: world.getTime(), kind: "calmed", valence: 20, sourceRef: "care:1" });
  assert.equal(world.cognition.react(gull, { kind: "command", actorId: player, command: "Scout" }).response, "obey");
  assert.ok(shore);
});

test("social species raise the alarm and learn whom to fear from each other", () => {
  const { world, player, stranger, mon } = setup();
  const gulls = ["A", "B", "C"].map(n => { const id = mon(`Gull ${n}`); world.cognition.establish(id, "wingull", baseline(world, "wingull")); return id; });
  const crab = mon("Crab");
  world.cognition.establish(crab, "krabby", baseline(world, "krabby"));
  assert.deepEqual(world.cognition.groupmates(gulls[0]!).length, 2);
  assert.deepEqual(world.cognition.groupmates(crab), [], "Krabby live alone");
  const fled = world.cognition.react(gulls[0]!, { kind: "threaten", actorId: stranger });
  assert.equal(fled.response, "flee");
  assert.deepEqual([...fled.alarmed].sort(), [gulls[1]!, gulls[2]!].sort());
  assert.equal(world.cognition.getMind(gulls[1]!)!.impressions[0]!.kind, "alarm");
  assert.equal(world.cognition.react(gulls[1]!, { kind: "approach", actorId: stranger }).response, "wary", "never met them, but learned to fear them");
  assert.equal(world.cognition.react(gulls[2]!, { kind: "approach", actorId: player }).response, "ignore");
});

test("only novel situations for species able to plan go to the reasoner, within a budget", () => {
  const { world, mon } = setup();
  const thinker: SpeciesCognition = { speciesId: "test-thinker", socialStructure: "group", capacities: { memory: 80, learning: 80, communication: 70, social: 60, planning: 85 },
    temperament: { boldness: 50, curiosity: 70, sociability: 50, aggression: 20 }, territorial: false, alarmCall: true, diet: ["berries"] };
  world.cognition.defineSpecies(thinker);
  const smart = mon("Thinker"), gull = mon("Gull");
  world.cognition.establish(smart, "test-thinker", thinker.temperament);
  world.cognition.establish(gull, "wingull", baseline(world, "wingull"));
  const puzzle: Situation = { id: "latched-box", description: "Berries inside a latched box beside a sleeping trainer.", novelty: 80, options: [
    { id: "wait", description: "Wait at a distance", appeal: { safety: 80 } },
    { id: "lift-latch", description: "Work the latch open", appeal: { food: 70, novelty: 60 } },
    { id: "wake-trainer", description: "Nudge the trainer awake", appeal: { company: 60, food: 40 } }] };

  assert.deepEqual(world.cognition.deliberate(gull, puzzle).by, "rules", "a gull does not plan, novel or not");
  assert.equal(world.cognition.deliberate(gull, puzzle).deferred, false);
  const unaided = world.cognition.deliberate(smart, puzzle);
  assert.deepEqual([unaided.by, unaided.deferred, unaided.optionId], ["rules", true, "lift-latch"]);

  const calls: string[] = [];
  world.cognition.setReasoner(context => { calls.push(context.situation.id); return { optionId: "wake-trainer", rationale: "The trainer opened it last time." }; });
  assert.deepEqual(world.cognition.deliberate(smart, { ...puzzle, id: "routine", novelty: 10 }).by, "rules");
  assert.deepEqual(calls, [], "routine choices never reach the reasoner");
  const reasoned = world.cognition.deliberate(smart, puzzle);
  assert.deepEqual([reasoned.by, reasoned.optionId, reasoned.rationale], ["reasoner", "wake-trainer", "The trainer opened it last time."]);
  world.cognition.setReasoner(() => ({ optionId: "teleport", rationale: "Not an option." }));
  assert.deepEqual(world.cognition.deliberate(smart, puzzle).by, "rules", "invented options are refused");
  world.cognition.setReasoner(() => ({ optionId: "wait", rationale: "Patience." }));
  assert.equal(world.cognition.deliberate(smart, puzzle).by, "reasoner");
  assert.equal(world.cognition.deliberate(smart, puzzle).by, "reasoner");
  const overBudget = world.cognition.deliberate(smart, puzzle);
  assert.deepEqual([overBudget.by, overBudget.deferred], ["rules", true], "three reasoned choices a day");
  new SimulationCoordinator(world).advanceTo(world.getTime() + TIME.DAY);
  assert.equal(world.cognition.deliberate(smart, puzzle).by, "reasoner");

  // Defined species, minds and deliberations survive a reload; the reasoner does not.
  const restored = WorldState.fromSnapshot(JSON.parse(world.toJSON()));
  assert.deepEqual(restored.cognition.getSpecies("test-thinker"), thinker);
  assert.deepEqual(restored.cognition.getMind(smart), world.cognition.getMind(smart));
  assert.deepEqual(restored.cognition.deliberate(smart, puzzle).deferred, true);
  const saved = JSON.parse(world.toJSON());
  saved.cognition.minds[0].traits.boldness = 101;
  assert.throws(() => WorldState.fromSnapshot(saved), /Invalid saved Pokémon mind/);
});
