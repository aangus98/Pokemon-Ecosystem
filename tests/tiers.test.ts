import assert from "node:assert/strict";
import { test } from "node:test";

import { TIME } from "../engine/clock.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType, SimulationTier } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";

const { ACTIVE, LOCAL, REGIONAL, GLOBAL } = SimulationTier;

function setup() {
  const world = new WorldState({ name: "Tiers", startDate: "2027-04-01T09:00:00Z" });
  const place = (name: string, parent: string | null) => world.entities.create({ name, type: EntityType.LOCATION, currentTime: 0, locationId: parent }).id;
  const sinnoh = place("Sinnoh", null), kanto = place("Kanto", null);
  const sandgem = place("Sandgem", sinnoh), jubilife = place("Jubilife", sinnoh), pallet = place("Pallet", kanto);
  const lab = place("Lab", sandgem), beach = place("Beach", sandgem), office = place("Regional office", jubilife), shop = place("Shop", pallet);
  const human = (name: string, at: string) => world.entities.create({ name, type: EntityType.HUMAN, currentTime: 0, locationId: at }).id;
  const player = human("Rowan", lab);
  const elm = human("Elm", lab), lifeguard = human("Lifeguard", beach), supervisor = human("Supervisor", office);
  const colleague = human("Colleague", office), shopkeeper = human("Shopkeeper", shop);
  world.setPlayer(player);
  return { world, simulation: new SimulationCoordinator(world), sinnoh, sandgem, jubilife, pallet, lab, beach, office, shop,
    player, elm, lifeguard, supervisor, colleague, shopkeeper };
}
const tierOf = (world: WorldState, id: string) => world.entities.get(id)!.simulationTier;
const move = (s: ReturnType<typeof setup>, to: string, seconds = 600) =>
  assert.equal(s.simulation.submitAction({ kind: "move", actorId: s.player, destinationId: to, durationSeconds: seconds }).status, "succeeded");

test("detail follows the player: with them, nearby, in the region, or elsewhere", () => {
  const s = setup();
  const { world } = s;
  assert.deepEqual([s.player, s.elm, s.lifeguard, s.supervisor, s.shopkeeper].map(id => tierOf(world, id)), [ACTIVE, ACTIVE, LOCAL, REGIONAL, GLOBAL]);
  move(s, s.office);
  assert.deepEqual([s.elm, s.lifeguard, s.supervisor, s.colleague].map(id => tierOf(world, id)), [REGIONAL, REGIONAL, ACTIVE, ACTIVE]);
  // Every change is logged with when and why, and changes nothing else about the person.
  const elmHistory = world.tiers.history(s.elm);
  assert.deepEqual(elmHistory.at(-1), { entityId: s.elm, from: ACTIVE, to: REGIONAL, at: 600, reason: "proximity" });
  assert.equal(world.entities.get(s.elm)!.updatedAt, 0, "a tier change is bookkeeping, not an event in the world");
});

test("an official keeps their detail and does the job while the player is far away", () => {
  const s = setup();
  const { world, simulation } = s;
  move(s, s.shop); // The player is in another region, nowhere near the office.
  world.psychology.establish(s.supervisor, { values: { knowledge: 90, generosity: 30 } });
  world.tiers.assign({ id: "fieldwork-funding", holderId: s.supervisor, title: "Regional fieldwork supervisor", jurisdictionId: s.sinnoh,
    postId: s.office, minimumTier: LOCAL, workingTier: LOCAL, sessions: [10 * TIME.HOUR] });
  assert.equal(tierOf(world, s.supervisor), LOCAL);
  assert.equal(world.tiers.history(s.supervisor).at(-1)!.reason, "responsibility");
  const transitionsAtAssignment = world.tiers.history(s.supervisor).length;
  assert.equal(tierOf(world, s.colleague), GLOBAL, "the colleague has no such duty");

  world.tiers.submitMatter({ id: "bidoof-survey", responsibilityId: "fieldwork-funding", submittedBy: s.colleague, description: "Fund the Bidoof survey", serves: ["knowledge"] });
  world.tiers.submitMatter({ id: "staff-party", responsibilityId: "fieldwork-funding", submittedBy: s.colleague, description: "Fund a staff party", offends: ["knowledge"] });
  world.tiers.submitMatter({ id: "gift-shop", responsibilityId: "fieldwork-funding", submittedBy: s.player, description: "Fund free souvenirs", serves: ["generosity"] });

  simulation.advanceTo(TIME.HOUR); // 10:00, first session.
  assert.equal(world.tiers.getMatter("bidoof-survey")!.status, "approved");
  assert.equal(world.tiers.getMatter("staff-party")!.status, "declined");
  assert.deepEqual([world.tiers.getMatter("gift-shop")!.status, world.tiers.getMatter("gift-shop")!.deferrals], ["pending", 1]);
  assert.ok(world.tiers.getMatter("staff-party")!.reasons.some(r => r.kind === "value" && r.ref === "knowledge" && r.weight < 0));
  // Undecided matters come back to later sessions, then are declined rather than left forever.
  simulation.advanceTo(TIME.HOUR + 2 * TIME.DAY);
  assert.deepEqual([world.tiers.getMatter("gift-shop")!.status, world.tiers.getMatter("gift-shop")!.deferrals], ["declined", 2]);
  // The supervisor remembers each decision and each deferral, and still holds the job's detail.
  assert.equal(world.psychology.recall(s.supervisor).filter(m => m.kind === "decision").length, 5);
  assert.equal(tierOf(world, s.supervisor), LOCAL);
  assert.equal(world.tiers.history(s.supervisor).length, transitionsAtAssignment, "no contact with the player was needed");
});

test("work that needs detail waits while out of it, then resumes; nothing is lost either way", () => {
  const s = setup();
  const { world, simulation } = s;
  // The shopkeeper's counter needs local detail but carries no floor of its own.
  world.tiers.assign({ id: "shop-counter", holderId: s.shopkeeper, title: "Shopkeeper", jurisdictionId: s.pallet, postId: s.shop,
    minimumTier: GLOBAL, workingTier: LOCAL, sessions: [10 * TIME.HOUR] });
  world.tiers.submitMatter({ id: "credit", responsibilityId: "shop-counter", submittedBy: s.colleague, description: "Sell on credit", serves: ["generosity"] });
  simulation.advanceTo(TIME.HOUR);
  assert.equal(world.events.getHistory().at(-1)!.result && (world.events.getHistory().at(-1)!.result as Record<string, unknown>).status, "out_of_detail");
  assert.deepEqual([world.tiers.getMatter("credit")!.status, world.tiers.getMatter("credit")!.deferrals], ["pending", 0], "waiting is not deciding");

  // The player talks to Elm, then leaves; Elm is demoted, later promoted, and remembers.
  assert.equal(simulation.submitAction({ kind: "dialogue", actorId: s.player, npcId: s.elm, playerWords: "See you next week.", npcWords: "Safe travels.", durationSeconds: 60 }).status, "succeeded");
  move(s, s.shop);
  assert.equal(tierOf(world, s.elm), GLOBAL);
  assert.equal(tierOf(world, s.shopkeeper), ACTIVE);
  simulation.advanceTo(TIME.DAY + TIME.HOUR); // Next session, with the player in the shop.
  assert.equal(world.tiers.getMatter("credit")!.deferrals, 1, "the shopkeeper took it up once back in detail");
  move(s, s.lab);
  assert.equal(tierOf(world, s.elm), ACTIVE);
  const remembered = world.psychology.recall(s.elm, { aboutId: s.player });
  assert.deepEqual(remembered.map(m => m.quotes?.map(q => q.words)), [["See you next week.", "Safe travels."]]);
  assert.deepEqual(world.tiers.history(s.elm).slice(-2).map(t => [t.from, t.to]), [[ACTIVE, GLOBAL], [GLOBAL, ACTIVE]]);
});

test("pins, reloads and stepping do not change anyone's detail or history", () => {
  const one = setup(), many = setup();
  for (const s of [one, many]) {
    s.world.tiers.pin(s.lifeguard, ACTIVE, "Story-critical rescue tonight");
    s.world.tiers.assign({ id: "office", holderId: s.supervisor, title: "Supervisor", jurisdictionId: s.sinnoh, postId: s.office,
      minimumTier: LOCAL, workingTier: LOCAL, sessions: [10 * TIME.HOUR, 15 * TIME.HOUR] });
    s.world.humanRoutines.scheduleDaily(s.elm, [{ timeOfDay: 11 * TIME.HOUR, locationId: s.beach, activity: "Walk" }, { timeOfDay: 13 * TIME.HOUR, locationId: s.lab, activity: "Work" }]);
  }
  assert.equal(tierOf(one.world, one.lifeguard), ACTIVE);
  one.simulation.advanceTo(TIME.DAY);
  for (const t of [TIME.HOUR, 3 * TIME.HOUR, 5 * TIME.HOUR, TIME.DAY]) many.simulation.advanceTo(t);
  const strip = (x: ReturnType<SimulationCoordinator["checkpoint"]>) => ({ ...x, metadata: { ...x.metadata, worldId: "", createdAt: "" } });
  const a = one.simulation.checkpoint(), b = many.simulation.checkpoint();
  // Entity IDs are random per world, so compare by name.
  const byName = (w: WorldState) => w.tiers.history().map(t => [w.entities.get(t.entityId)!.name, t.from, t.to, t.at]);
  assert.deepEqual(byName(one.world), byName(many.world));
  assert.equal(strip(a).entities.length, strip(b).entities.length);
  const restored = WorldState.fromSnapshot(JSON.parse(one.world.toJSON()));
  assert.deepEqual(restored.tiers.history(), one.world.tiers.history(), "restoring logs nothing");
  assert.deepEqual(restored.entities.getAll().map(e => e.simulationTier), one.world.entities.getAll().map(e => e.simulationTier));
  one.world.tiers.unpin(one.lifeguard);
  assert.equal(tierOf(one.world, one.lifeguard), LOCAL);
  const saved = JSON.parse(one.world.toJSON());
  saved.tiers.matters.push({ id: "forged", responsibilityId: "nope" });
  assert.throws(() => WorldState.fromSnapshot(saved), /Invalid saved matter/);
});
