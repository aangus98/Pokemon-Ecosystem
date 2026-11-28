import { EntityRegistry } from "./engine/entities.js";

import {
  EntityType,
  SimulationTier
} from "./engine/types.js";

const ENGINE_NAME = "Pokemon Ecosystem";
const ENGINE_VERSION = "0.1.0";

console.log("================================");
console.log(ENGINE_NAME);
console.log(`Version: ${ENGINE_VERSION}`);
console.log("================================");

// Initialize the entity registry
const registry = new EntityRegistry();

// Temporary simulation timestamp
const currentTime = 0;

// Create a settlement
const settlement = registry.create({
  name: "Twinleaf Town",
  type: EntityType.LOCATION,
  currentTime,
  simulationTier: SimulationTier.LOCAL
});

// Create a human
const human = registry.create({
  name: "Test Researcher",
  type: EntityType.HUMAN,
  locationId: settlement.id,
  currentTime,
  simulationTier: SimulationTier.ACTIVE
});

// Create a Pokemon
const pokemon = registry.create({
  name: "Turtwig",
  type: EntityType.POKEMON,
  locationId: settlement.id,
  currentTime,
  simulationTier: SimulationTier.ACTIVE
});

console.log("\nEntity registry initialized.");

console.log(`Total entities: ${registry.count()}`);

console.log(
  `Humans: ${registry.getByType(EntityType.HUMAN).length}`
);

console.log(
  `Pokemon: ${registry.getByType(EntityType.POKEMON).length}`
);

console.log(
  `Locations: ${registry.getByType(EntityType.LOCATION).length}`
);

console.log("\nRegistered entities:");

for (const entity of registry.getAll()) {
  console.log(`- ${entity.name} (${entity.type})`);
}

console.log("\nTesting entity retrieval:");

console.log(registry.get(human.id));

console.log("\nTesting location query:");

for (const entity of registry.getByLocation(settlement.id)) {
  console.log(`- ${entity.name}`);
}

console.log("\nTesting entity movement:");

registry.move(pokemon.id, human.id, 60);

// Here the human ID is only a temporary test destination.
// The later validation engine will enforce valid locations.

registry.move(pokemon.id, settlement.id, 120);

console.log("\nCore entity system online.");
