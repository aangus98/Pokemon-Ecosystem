import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";

import { TIME } from "../engine/clock.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType } from "../engine/types.js";
import { GATEWAY_VERSION } from "../engine/gateway/contracts.js";
import { PlayerContextReader } from "../engine/gateway/context.js";
import { inspectSnapshot } from "../saves/persistence/contracts.js";
import { SqliteCampaignRepository } from "../saves/persistence/sqlite-repository.js";
import { WorldState } from "../saves/worldstate.js";

function setup() {
  const world = new WorldState({ name: "Sandgem", startDate: "2027-03-01T09:00:00Z" });
  const lab = world.entities.create({ name: "Lab", type: EntityType.LOCATION, currentTime: 0 });
  const pond = world.entities.create({ name: "Pond", type: EntityType.HABITAT, currentTime: 0 });
  const human = (name: string) => world.entities.create({ name, locationId: lab.id, type: EntityType.HUMAN, currentTime: 0 }).id;
  const player = human("Rowan"), elm = human("Elm"), mara = human("Mara"), gossip = human("Gossip");
  world.setPlayer(player);
  return { world, simulation: new SimulationCoordinator(world), lab, pond, player, elm, mara, gossip };
}
const reload = (world: WorldState) => SimulationCoordinator.fromSnapshot(JSON.parse(world.toJSON()));

test("a conversation is remembered word for word, but words alone win no favor", () => {
  const { world, simulation, player, elm } = setup();
  const said = simulation.submitAction({ kind: "dialogue", actorId: player, npcId: elm, playerWords: "Good morning, Professor!",
    npcWords: "Morning.", durationSeconds: 60 });
  assert.equal(said.status, "succeeded");
  const [memory] = world.psychology.recall(elm, { aboutId: player });
  assert.equal(memory!.kind, "conversation");
  assert.equal(memory!.at, 60);
  assert.deepEqual(memory!.quotes, [{ speakerId: player, words: "Good morning, Professor!" }, { speakerId: elm, words: "Morning." }]);
  // Greetings do not award regard or trust.
  assert.deepEqual(world.psychology.disposition(elm, player), { regard: 0, band: "neutral", encounters: 1, basis: [] });
  assert.deepEqual(world.psychology.emotions(elm), []);
  // The memory survives a save and is not taken in twice.
  const again = reload(world).world;
  assert.equal(again.psychology.recall(elm).length, 1);
  assert.deepEqual(again.psychology.recall(elm), world.psychology.recall(elm));
  assert.equal(world.psychology.recall(player).length, 0, "the player has no NPC mind");
});

test("two people who remember the player differently answer the same request differently", () => {
  const { world, simulation, lab, player, elm, mara } = setup();
  world.psychology.establish(elm, { values: { honesty: 80 } });
  world.psychology.establish(mara, { values: { honesty: 80 } });
  const terms = (description: string) => ({ scope: "fieldwork", description, locationId: lab.id, deadline: TIME.HOUR });
  const toElm = world.relationships.makePromise(player, elm, terms("Bring the pond samples"));
  world.relationships.makePromise(player, mara, terms("Return the field guide"));
  world.relationships.fulfillPromise(toElm.id);
  simulation.advanceTo(TIME.HOUR + 1); // Mara's promise lapses.

  const elmView = world.psychology.disposition(elm, player), maraView = world.psychology.disposition(mara, player);
  assert.equal(elmView.band, "warm");
  assert.equal(maraView.band, "hostile");
  assert.equal(world.psychology.emotions(elm)[0]!.emotion, "gratitude");
  assert.equal(world.psychology.emotions(mara)[0]!.emotion, "anger");
  assert.equal(world.psychology.emotions(mara)[0]!.targetId, player);

  const ask = { requesterId: player, description: "Lend me your notebook for the afternoon", serves: ["knowledge" as const] };
  const yes = world.psychology.consider(elm, ask), no = world.psychology.consider(mara, ask);
  assert.equal(yes.response, "agree");
  assert.equal(no.response, "refuse");
  assert.ok(no.reasons.some(r => r.kind === "regard" && r.weight < 0));
  assert.ok(no.reasons.some(r => r.kind === "emotion" && r.note.includes("anger")));
  // Who they are matters too: someone who cares little for honesty is less angry at the same lapse.
  const careless = setup();
  careless.world.psychology.establish(careless.mara, { values: { honesty: 20 } });
  careless.world.relationships.makePromise(careless.player, careless.mara, { ...terms("Return the field guide"), locationId: careless.lab.id });
  careless.simulation.advanceTo(TIME.HOUR + 1);
  assert.ok(careless.world.psychology.emotions(careless.mara)[0]!.intensity < world.psychology.emotions(mara)[0]!.intensity);
});

test("people believe what they saw over what an untrusted source told them, and act on it", () => {
  const { world, simulation, lab, player, elm, mara, gossip } = setup();
  world.psychology.establish(mara, { beliefs: [{ topic: "pond", text: "The pond is calm.", confidence: 70 }] });
  // Mara remembers the gossip breaking a promise, so she discounts what they tell her.
  world.relationships.makePromise(gossip, mara, { scope: "errand", description: "Fetch the mail", locationId: lab.id, deadline: 60 });
  simulation.advanceTo(61);
  world.knowledge.scheduleObservation(elm, lab.id, 120, { topic: "pond", text: "The pond is flooded." });
  world.knowledge.scheduleObservation(gossip, lab.id, 120, { topic: "pond", text: "The pond is flooded." }, { recipientId: mara, travelSeconds: 60 });
  simulation.advanceTo(TIME.HOUR);

  const elmBelief = world.psychology.belief(elm, "pond")!, maraBelief = world.psychology.belief(mara, "pond")!;
  assert.deepEqual([elmBelief.text, elmBelief.confidence], ["The pond is flooded.", 90]);
  assert.equal(maraBelief.text, "The pond is calm.");
  assert.equal(maraBelief.alternatives[0]!.text, "The pond is flooded.");
  assert.ok(maraBelief.alternatives[0]!.confidence < 60, "a report is weighed by regard for its teller");

  const ask = { requesterId: player, description: "Come and survey the pond with me", premise: { topic: "pond", text: "The pond is calm." } };
  assert.ok(world.psychology.consider(elm, ask).reasons.some(r => r.kind === "belief" && r.note === "Believes otherwise: The pond is flooded."));
  assert.ok(world.psychology.consider(mara, ask).reasons.some(r => r.kind === "belief" && r.weight > 0));
  assert.ok(world.psychology.consider(elm, ask).score < world.psychology.consider(mara, ask).score);
});

test("feelings fade with temperament, memories and regard remain", () => {
  const { world, simulation, lab, player, elm, mara } = setup();
  world.humanRoutines.setProfile(elm, "professor", { emotionalStability: 100 });
  world.humanRoutines.setProfile(mara, "assistant", { emotionalStability: 0 });
  for (const npc of [elm, mara]) world.psychology.establish(npc, { values: { honesty: 90 } });
  for (const npc of [elm, mara]) world.relationships.makePromise(player, npc, { scope: "s", description: "Help", locationId: lab.id, deadline: 60 });
  simulation.advanceTo(61);
  assert.equal(world.psychology.demeanor(mara), "anger");
  simulation.advanceTo(61 + 2 * TIME.DAY);
  assert.deepEqual(world.psychology.emotions(elm), [], "a calm person is over it in a day");
  assert.equal(world.psychology.emotions(mara).length, 1, "a volatile one still feels it");
  simulation.advanceTo(61 + 3 * TIME.DAY);
  assert.deepEqual(world.psychology.emotions(mara), []);
  assert.equal(world.psychology.demeanor(mara), null);
  assert.equal(world.psychology.disposition(mara, player).band, "hostile", "but she has not forgotten");
  assert.equal(world.psychology.recall(mara, { aboutId: player }).filter(m => m.kind === "broken_promise").length, 1);
});

test("pressing needs shape everyday choices, and are met by them", () => {
  const { world, simulation, lab, pond, elm } = setup();
  world.psychology.establish(elm, { needs: { sustenance: { level: 80, decayPerHour: 10 } } });
  world.humanRoutines.setProfile(elm, "professor", { openness: 90, conscientiousness: 10 });
  const options = [
    { id: "explore", activity: "Explore the pond", locationId: pond.id, priority: "discretionary" as const, trait: "openness" as const },
    { id: "lunch", activity: "Eat lunch", locationId: lab.id, priority: "discretionary" as const, trait: "conscientiousness" as const, satisfies: "sustenance" },
  ];
  world.humanRoutines.scheduleDecision(elm, TIME.HOUR, options);
  simulation.advanceTo(TIME.HOUR);
  assert.equal(world.entities.get(elm)!.locationId, pond.id, "not hungry yet: curiosity wins");
  world.humanRoutines.scheduleDecision(elm, 4 * TIME.HOUR, options);
  simulation.advanceTo(4 * TIME.HOUR);
  assert.equal(world.entities.get(elm)!.locationId, lab.id, "hungry: lunch wins");
  assert.equal(world.psychology.need(elm, "sustenance"), 100);
  const decision = world.events.getHistory().at(-1)!.result as Record<string, unknown>;
  assert.deepEqual([decision.optionId, decision.satisfies, decision.needUrgency], ["lunch", "sustenance", 60]);
});

test("goals and authored history inform a reaction; a tampered save is refused", () => {
  const { world, player, elm } = setup();
  world.psychology.establish(elm, { values: { knowledge: 90 }, goals: [{ id: "bidoof-paper", description: "Publish the Bidoof study", serves: "knowledge", priority: 80, deadline: null }] });
  world.psychology.rememberAuthored(elm, { id: "old-quarrel", at: -30 * TIME.DAY, summary: "Rowan mocked the Bidoof study.", participantIds: [player],
    appraisals: [{ value: "knowledge", effect: "violates", agentId: player }] });
  const reaction = world.psychology.consider(elm, { requesterId: player, description: "Co-author the Bidoof paper", serves: ["knowledge"], advancesGoalIds: ["bidoof-paper"] });
  assert.ok(reaction.reasons.some(r => r.kind === "goal" && r.weight === 40));
  assert.ok(reaction.reasons.some(r => r.kind === "regard" && r.weight < 0), "an old quarrel still counts against them");
  assert.throws(() => world.psychology.establish(elm, {}), /already established/);
  assert.throws(() => world.psychology.rememberAuthored(elm, { id: "old-quarrel", at: 0, summary: "Again." }), /already recorded/);

  const saved = JSON.parse(world.toJSON());
  assert.deepEqual(WorldState.fromSnapshot(structuredClone(saved)).psychology.goals(elm), world.psychology.goals(elm));
  saved.minds[0].memories[0].at = TIME.DAY;
  assert.throws(() => WorldState.fromSnapshot(saved), /Invalid saved mind/);
});

test("the player sees only an NPC's outward bearing, never its cause", async () => {
  const { world, simulation, lab, player, elm } = setup();
  world.humanRoutines.setProfile(elm, "professor", { agreeableness: 0 });
  world.psychology.establish(elm, { values: { honesty: 100 } });
  world.relationships.makePromise(player, elm, { scope: "s", description: "SECRET-TERMS", locationId: lab.id, deadline: 60 });
  simulation.advanceTo(61);
  const db = new DatabaseSync(":memory:");
  try {
    const scope = { campaignId: "c", timelineId: "t" };
    const repository = new SqliteCampaignRepository(db);
    await repository.initialize({ ...scope, name: "Minds", snapshot: inspectSnapshot(JSON.stringify(simulation.checkpoint())) });
    const reader = new PlayerContextReader(repository);
    const result = await reader.query({ ...scope, version: GATEWAY_VERSION, kind: "query", requestId: "q", query: { kind: "status" } },
      { ...scope, playerId: player, currentRevision: 0, playerAvailable: true });
    assert.equal(result.status, "available");
    const facts = result.status === "available" ? result.view.facts : [];
    assert.ok(facts.some(f => f.subjectId === elm && f.text === "They seem angry."));
    assert.ok(!JSON.stringify(facts).includes("honesty") && !JSON.stringify(facts).includes("broken_promise"));
  } finally { db.close(); }
});
