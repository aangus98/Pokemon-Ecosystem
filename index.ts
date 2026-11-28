
import { WorldState } from "./saves/worldstate.js";

import {
  EntityType,
  SimulationTier
} from "./engine/types.js";

console.log("================================");
console.log("Pokemon Ecosystem");
console.log("Version: 0.1.0");
console.log("================================");

// Create a new simulation world

const world = new WorldState({
  name: "Simulation Test World",

  startDate: "2027-01-01T06:00:00Z"
});

// Create a settlement

const settlement = world.entities.create({
  name: "Test Settlement",

  type: EntityType.LOCATION,

  currentTime: world.getTime(),

  simulationTier: SimulationTier.LOCAL
});

// Create the player

const player = world.entities.create({
  name: "Test Researcher",

  type: EntityType.HUMAN,

  locationId: settlement.id,

  currentTime: world.getTime(),

  simulationTier: SimulationTier.ACTIVE
});

// Create a Pokemon

world.entities.create({
  name: "Turtwig",

  type: EntityType.POKEMON,

  locationId: settlement.id,

  currentTime: world.getTime(),

  simulationTier: SimulationTier.ACTIVE
});

// Assign player

world.setPlayer(player.id);

// Display world information

console.log("\nWorld initialized.");

console.log(
  `World: ${world.getMetadata().name}`
);

console.log(
  `Difficulty: ${world.getConfiguration().difficulty}`
);

console.log(
  `Player: ${world.getPlayer()?.name}`
);

console.log(
  `Entities: ${world.entities.count()}`
);

console.log(
  `Date: ${world.getCurrentDate().toISOString()}`
);

// Advance time by one hour

world.setTime(3600);

world.incrementTurn();

console.log("\nAdvancing simulation...");

console.log(
  `Elapsed seconds: ${world.getTime()}`
);

console.log(
  `Date: ${world.getCurrentDate().toISOString()}`
);

console.log(
  `Current turn: ${world.getTurn()}`
);

// Create a snapshot

const snapshot = world.exportSnapshot();

console.log("\nWorld snapshot created.");

// Serialize snapshot

const json = world.toJSON();

console.log("\nSerialized world:");

console.log(json);

// Restore the world

const restoredWorld =
  WorldState.fromSnapshot(
    JSON.parse(json)
  );

console.log("\nTesting world restoration...");

console.log(
  `Restored player: ${restoredWorld.getPlayer()?.name}`
);

console.log(
  `Restored entities: ${restoredWorld.entities.count()}`
);

console.log(
  `Restored time: ${restoredWorld.getTime()}`
);

console.log(
  `Restored turn: ${restoredWorld.getTurn()}`
);

// Verify snapshot consistency

const restoredSnapshot =
  restoredWorld.exportSnapshot();

const matches =
  JSON.stringify(snapshot) ===
  JSON.stringify(restoredSnapshot);

console.log(
  `Snapshot consistency: ${matches ? "PASS" : "FAIL"}`
);

console.log("\nWorld state system online.");
