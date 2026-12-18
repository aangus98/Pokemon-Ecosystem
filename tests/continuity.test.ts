import assert from "node:assert/strict";
import { test } from "node:test";

import { TIME } from "../engine/clock.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType, SimulationTier } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";

const at = (hh: number, mm = 0) => (hh - 9) * TIME.HOUR + mm * TIME.MINUTE;
const RED_TIDE = "The beach is closing for a red tide.";

function setup() {
  const world = new WorldState({ name: "Continuity", startDate: "2027-04-01T09:00:00Z" });
  const place = (name: string, parent: string | null) => world.entities.create({ name, type: EntityType.LOCATION, currentTime: 0, locationId: parent }).id;
  const sinnoh = place("Sinnoh", null), kanto = place("Kanto", null);
  const sandgem = place("Sandgem", sinnoh), pallet = place("Pallet", kanto);
  const lab = place("Lab", sandgem), shore = place("Pallet shore", pallet), shop = place("Shop", pallet);
  const human = (name: string, where: string) => world.entities.create({ name, type: EntityType.HUMAN, currentTime: 0, locationId: where }).id;
  const player = human("Rowan", lab), elm = human("Elm", lab), fisher = human("Fisher", shore), angler = human("Angler", shore);
  world.setPlayer(player);
  const simulation = new SimulationCoordinator(world);
  const move = (to: string) => assert.equal(simulation.submitAction({ kind: "move", actorId: player, destinationId: to, durationSeconds: 600 }).status, "succeeded");
  return { world, simulation, move, sinnoh, kanto, lab, shore, shop, player, elm, fisher, angler };
}

test("every tier change is fingerprinted, and nothing recorded is ever lost", () => {
  const s = setup();
  const { world, simulation } = s;
  world.social.tie(s.elm, s.fisher, { kind: "acquaintance", closeness: 30 });
  assert.equal(simulation.submitAction({ kind: "dialogue", actorId: s.player, npcId: s.elm, playerWords: "Back by noon.", npcWords: "I'll hold the samples.", durationSeconds: 60 }).status, "succeeded");
  world.psychology.recall(s.elm); // Perceive the conversation before the player leaves.
  world.agency.oblige(s.elm, { activity: "Hold the samples", locationId: s.lab, start: at(11), durationSeconds: TIME.HOUR });
  s.move(s.shop);
  simulation.advanceTo(at(13));
  s.move(s.lab);

  const prints = world.continuity.fingerprintsOf(s.elm);
  const away = prints.find(f => f.from === SimulationTier.ACTIVE && f.to === SimulationTier.GLOBAL)!;
  assert.deepEqual([away.from, away.memories!.count, away.ties, away.commitments.length], [SimulationTier.ACTIVE, 1, [s.fisher], 1]);
  assert.equal(prints.at(-1)!.to, SimulationTier.ACTIVE);
  assert.deepEqual(world.continuity.verify(), []);
  // The promoted person still has their own memory of what was said.
  const last = world.continuity.lastConversation(s.elm, s.player)!;
  assert.deepEqual(last.memory.quotes!.map(q => q.words), ["Back by noon.", "I'll hold the samples."]);
  assert.ok(last.ago >= at(13) - 60);

  // A save that loses history is caught, not repaired.
  const saved = JSON.parse(world.toJSON());
  const elmMind = saved.minds.find((m: { npcId: string }) => m.npcId === s.elm);
  elmMind.memories = elmMind.memories.slice(1);
  saved.social.ties = [];
  const broken = WorldState.fromSnapshot(saved);
  assert.deepEqual([...new Set(broken.continuity.verify(s.elm).map(b => b.what))].sort(), ["memories", "ties"]);
  assert.deepEqual(WorldState.fromSnapshot(JSON.parse(world.toJSON())).continuity.verify(), []);
});

test("far from the player, talk is coarse but continuous; a promoted listener is picked up where the world left them", () => {
  const s = setup();
  const { world, simulation } = s;
  world.knowledge.scheduleObservation(s.fisher, s.shore, at(9, 30), { topic: "shore", text: RED_TIDE });
  world.social.tie(s.fisher, s.angler, { kind: "friend", closeness: 80 });
  world.social.newsworthy("shore");
  assert.equal(world.entities.get(s.angler)!.simulationTier, SimulationTier.GLOBAL);

  simulation.advanceTo(at(18, 59));
  assert.equal(world.social.getTellings().length, 0, "no hour-by-hour gossip in another region");
  simulation.advanceTo(at(19, 1));
  assert.deepEqual(world.social.getTellings().map(t => [world.entities.get(t.by)!.name, t.at]), [["Fisher", at(19)]], "once a day, in the last waking hour");

  s.move(s.shore);
  assert.equal(world.entities.get(s.angler)!.simulationTier, SimulationTier.ACTIVE);
  const recap = world.continuity.recap(s.angler);
  assert.deepEqual(recap.spans.map(x => [x.tier, x.to]), [[SimulationTier.GLOBAL, at(19, 11)]]);
  assert.deepEqual(recap.memories.map(m => m.summary), [`Fisher reported: ${RED_TIDE}`]);
  assert.deepEqual(world.social.accounts(s.angler, "shore")[0]!.chains[0]!.map(x => [x.kind, world.entities.get(x.by!)!.name]), [["told", "Fisher"], ["witnessed", "Fisher"]]);
  assert.deepEqual(world.continuity.verify(), []);
});
