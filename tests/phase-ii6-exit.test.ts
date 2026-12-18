/** Phase II.6 exit gate, in one synthetic world:
 *  - two NPCs learn different accounts and respond differently;
 *  - an official remains high-tier without player contact;
 *  - a promoted NPC remembers prior dialogue;
 *  - greetings do not automatically award trust.
 * Scope note: a supervisor handles a funding proposal, meets colleagues and
 * considers applications independently before the player visits. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { TIME } from "../engine/clock.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType, SimulationTier } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";

const at = (hh: number, mm = 0) => (hh - 9) * TIME.HOUR + mm * TIME.MINUTE;
const RED_TIDE = "The beach is closing for a red tide.", FILM = "The beach is closing for a film shoot.";

test("Phase II.6 exit gate", () => {
  const world = new WorldState({ name: "Exit gate", startDate: "2027-04-01T09:00:00Z" });
  const place = (name: string, parent: string | null) => world.entities.create({ name, type: EntityType.LOCATION, currentTime: 0, locationId: parent }).id;
  const sinnoh = place("Sinnoh", null), kanto = place("Kanto", null);
  const sandgem = place("Sandgem", sinnoh), jubilife = place("Jubilife", sinnoh), pallet = place("Pallet", kanto);
  const lab = place("Lab", sandgem), cafe = place("Cafe", sandgem), office = place("Regional office", jubilife), shop = place("Shop", pallet);
  const human = (name: string, where: string) => world.entities.create({ name, type: EntityType.HUMAN, currentTime: 0, locationId: where }).id;
  const player = human("Rowan", lab), elm = human("Elm", lab), barista = human("Barista", cafe);
  const supervisor = human("Supervisor", office), colleague = human("Colleague", office), applicant = human("Applicant", office);
  world.setPlayer(player);
  const simulation = new SimulationCoordinator(world);
  const move = (to: string) => assert.equal(simulation.submitAction({ kind: "move", actorId: player, destinationId: to, durationSeconds: 600 }).status, "succeeded");

  world.psychology.establish(barista, { beliefs: [{ topic: "beach", text: FILM, confidence: 55 }] });
  world.psychology.establish(supervisor, { values: { knowledge: 90, fairness: 80 } });
  world.tiers.assign({ id: "fieldwork-office", holderId: supervisor, title: "Regional fieldwork supervisor", jurisdictionId: sinnoh, postId: office,
    minimumTier: SimulationTier.LOCAL, workingTier: SimulationTier.LOCAL, sessions: [10 * TIME.HOUR] });
  const supervisorTransitions = world.tiers.history(supervisor).length;

  // Greetings do not award trust.
  assert.equal(simulation.submitAction({ kind: "dialogue", actorId: player, npcId: elm, playerWords: "Good morning, Professor!", npcWords: "Morning! Off to Kanto?", durationSeconds: 60 }).status, "succeeded");
  const greeted = world.psychology.disposition(elm, player);
  assert.deepEqual([greeted.regard, greeted.band, greeted.encounters], [0, "neutral", 1]);

  // The player leaves the region entirely.
  move(shop);
  assert.equal(world.entities.get(elm)!.simulationTier, SimulationTier.GLOBAL);

  // Elm sees the red tide notice for themself; the barista holds another account.
  world.knowledge.scheduleObservation(elm, lab, at(9, 30), { topic: "beach", text: RED_TIDE });

  // The supervisor works with no player contact: a proposal and an application go to the office, and a colleague asks for a meeting.
  world.tiers.submitMatter({ id: "bidoof-funding", responsibilityId: "fieldwork-office", submittedBy: colleague, description: "Fund the Bidoof burrow survey", serves: ["knowledge"] });
  world.tiers.submitMatter({ id: "permit-application", responsibilityId: "fieldwork-office", submittedBy: applicant, description: "Grant a survey permit, skipping the queue", offends: ["fairness"] });
  const meeting = world.agency.propose(supervisor, colleague, { description: "Review the survey design together", serves: ["knowledge"], locationId: office, start: at(11), durationSeconds: TIME.HOUR });
  assert.equal(meeting.status, "agreed");
  simulation.advanceTo(at(12, 30));

  assert.equal(world.tiers.getMatter("bidoof-funding")!.status, "approved");
  assert.equal(world.tiers.getMatter("permit-application")!.status, "declined");
  assert.equal(world.agency.getCommitment(meeting.commitmentId!)!.status, "done");
  assert.equal(world.entities.get(supervisor)!.simulationTier, SimulationTier.LOCAL, "an official remains high-tier");
  assert.equal(world.tiers.history(supervisor).length, supervisorTransitions, "without any contact with the player");
  assert.ok(world.psychology.recall(supervisor).filter(m => m.kind === "decision").length >= 3);

  // Two NPCs with different accounts answer the same request differently.
  const request = { requesterId: player, description: "Help me warn swimmers about the red tide", serves: ["security" as const], premise: { topic: "beach", text: RED_TIDE } };
  assert.equal(world.psychology.belief(elm, "beach")!.text, RED_TIDE);
  assert.equal(world.psychology.belief(barista, "beach")!.text, FILM);
  const [elmAnswer, baristaAnswer] = [world.psychology.consider(elm, request), world.psychology.consider(barista, request)];
  assert.deepEqual([elmAnswer.response, baristaAnswer.response], ["agree", "refuse"]);
  assert.ok(baristaAnswer.reasons.some(r => r.kind === "belief" && r.weight < 0 && r.note === `Believes otherwise: ${FILM}`));

  // On the player's return Elm is promoted and remembers what was said before.
  move(lab);
  assert.equal(world.entities.get(elm)!.simulationTier, SimulationTier.ACTIVE);
  assert.deepEqual(world.continuity.lastConversation(elm, player)!.memory.quotes!.map(q => q.words), ["Good morning, Professor!", "Morning! Off to Kanto?"]);
  assert.deepEqual(world.continuity.recap(elm).memories.map(m => m.summary), [RED_TIDE]);
  assert.deepEqual(world.continuity.verify(), []);
  assert.deepEqual(world.psychology.disposition(elm, player).regard, 0, "still no unearned trust");

  // And all of it survives a reload.
  const restored = WorldState.fromSnapshot(JSON.parse(world.toJSON()));
  assert.deepEqual(restored.continuity.verify(), []);
  assert.deepEqual(restored.continuity.lastConversation(elm, player)!.memory, world.continuity.lastConversation(elm, player)!.memory);
});
