import assert from "node:assert/strict";
import { test } from "node:test";

import { TIME } from "../engine/clock.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";

function setup() {
  const world = new WorldState({ name: "Coastal camp", startDate: "2027-01-01", seed: 42 });
  const site = world.entities.create({ name: "Camp", type: EntityType.LOCATION, currentTime: 0 });
  const handler = world.entities.create({ name: "Handler", type: EntityType.HUMAN, locationId: site.id, currentTime: 0 });
  const pokemon = world.entities.create({ name: "Companion", type: EntityType.POKEMON, locationId: site.id, currentTime: 0 });
  const ration = world.entities.create({ name: "Ration", type: EntityType.ITEM, currentTime: 0 });
  world.economy.openWallet(handler.id, 5, [{ itemId: ration.id, quantity: 1 }]);
  world.companions.register({ handlerId: handler.id, companionId: pokemon.id, rationId: ration.id, nutrition: 50, energy: 80 });
  return { world, simulation: new SimulationCoordinator(world), handler, pokemon, ration };
}

test("feeding pauses through reload and consumes a ration once when it finishes", () => {
  const { world, simulation, handler, pokemon, ration } = setup();
  const event = world.events.schedule({
    type: "camp-notice", kind: "scheduled", dueAt: 5 * TIME.MINUTE, priority: 3, requiresPlayer: true
  });
  assert.equal(simulation.careFor(handler.id, pokemon.id, "feed").status, "interrupted");
  assert.equal(world.getTime(), 5 * TIME.MINUTE);
  assert.equal(world.economy.getItemQuantity(handler.id, ration.id), 1);
  assert.equal(world.companions.getCondition(pokemon.id)?.nutrition, 50);

  const restored = SimulationCoordinator.fromSnapshot(JSON.parse(JSON.stringify(simulation.checkpoint())));
  restored.registerEventHandler("camp-notice", { execute: () => {} });
  restored.acknowledgeEvent(event.id);
  const result = restored.resumeAction();
  assert.equal(result.status, "succeeded");
  assert.equal(restored.world.getTime(), 10 * TIME.MINUTE);
  const completed = SimulationCoordinator.fromSnapshot(restored.checkpoint());
  assert.deepEqual(completed.world.actions.advance(result.action.id), result);
  assert.equal(completed.world.economy.getItemQuantity(handler.id, ration.id), 0);
  assert.equal(completed.world.companions.getCondition(pokemon.id)?.nutrition, 75);
  const before = completed.checkpoint();
  assert.equal(completed.careFor(handler.id, pokemon.id, "feed").status, "rejected");
  assert.deepEqual(completed.checkpoint(), before);
});

test("rest spends time and restores energy without spending a ration", () => {
  const { world, simulation, handler, pokemon, ration } = setup();
  assert.equal(simulation.careFor(handler.id, pokemon.id, "rest").status, "succeeded");
  assert.equal(world.getTime(), 30 * TIME.MINUTE);
  assert.equal(world.companions.getCondition(pokemon.id)?.energy, 100);
  assert.equal(world.companions.getCondition(pokemon.id)?.nutrition, 50);
  assert.equal(world.economy.getItemQuantity(handler.id, ration.id), 1);
});

test("care stops before spending a ration if the companion leaves", () => {
  const { world, simulation, handler, pokemon, ration } = setup();
  const refuge = world.entities.create({ name: "Refuge", type: EntityType.HABITAT, currentTime: 0 });
  simulation.registerEventHandler("move-companion", {
    execute: () => world.entities.move(pokemon.id, refuge.id, world.getTime())
  });
  world.events.schedule({ type: "move-companion", kind: "scheduled", dueAt: TIME.MINUTE });
  assert.equal(simulation.careFor(handler.id, pokemon.id, "feed").status, "blocked");
  assert.equal(world.getTime(), TIME.MINUTE);
  assert.equal(world.economy.getItemQuantity(handler.id, ration.id), 1);
  assert.equal(world.companions.getCondition(pokemon.id)?.nutrition, 50);
});
