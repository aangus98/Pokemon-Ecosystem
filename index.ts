
import { WorldState } from "./saves/worldstate.js";
import {
  WorldClock,
  isLeapYear,
  toSeconds
} from "./engine/clock.js";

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


// ==========================================
// Entity Validation Tests
// ==========================================

console.log("\n--- Entity Validation Tests ---");

function runTest(
  name: string,
  action: () => void,
  shouldThrow: boolean = false
): void {
  try {
    action();

    console.log(
      `${shouldThrow ? "FAIL" : "PASS"}: ${name}`
    );
  } catch (error) {
    console.log(
      `${shouldThrow ? "PASS" : "FAIL"}: ${name}`
    );

    console.log(
      `  Reason: ${
        error instanceof Error
          ? error.message
          : String(error)
      }`
    );
  }
}

// ==========================================
// Fix B — Timestamp Validation
// ==========================================

runTest("Valid creation timestamp", () => {
  world.entities.create({
    name: "Test NPC",
    type: EntityType.HUMAN,
    currentTime: world.getTime()
  });
});

runTest("Reject negative creation timestamp", () => {
  world.entities.create({
    name: "Invalid NPC",
    type: EntityType.HUMAN,
    currentTime: -100
  });
}, true);

runTest("Reject fractional creation timestamp", () => {
  world.entities.create({
    name: "Invalid NPC",
    type: EntityType.HUMAN,
    currentTime: 1.5
  });
}, true);

runTest("Reject invalid update timestamp", () => {
  world.entities.update(
    player.id,
    { name: "Invalid Name" },
    NaN
  );
}, true);

// ==========================================
// Fix C — Location Validation
// ==========================================

const forest = world.entities.create({
  name: "Test Forest",
  type: EntityType.HABITAT,
  currentTime: world.getTime()
});

runTest("Move to valid habitat", () => {
  world.entities.move(
    player.id,
    forest.id,
    world.getTime()
  );

  if (
    world.entities.get(player.id)?.locationId
    !== forest.id
  ) {
    throw new Error("Movement was not recorded.");
  }
});

runTest("Reject nonexistent location", () => {
  world.entities.move(
    player.id,
    "nonexistent-location",
    world.getTime()
  );
}, true);

runTest("Reject human as destination", () => {
  world.entities.move(
    player.id,
    player.id,
    world.getTime()
  );
}, true);

runTest("Return to settlement", () => {
  world.entities.move(
    player.id,
    settlement.id,
    world.getTime()
  );

  if (
    world.entities.get(player.id)?.locationId
    !== settlement.id
  ) {
    throw new Error("Movement was not recorded.");
  }
});

console.log("\n--- Validation Tests Complete ---");


// ==========================================
// Simulation Clock Tests
// ==========================================

console.log("\n--- Simulation Clock Tests ---");

// Independent world for clock testing

const clockWorld = new WorldState({
  name: "Clock Test World",
  startDate: "2027-01-01T06:00:00Z"
});

const clock = new WorldClock(clockWorld);

runTest("Clock initialization", () => {
  if (clock.getTime() !== 0) {
    throw new Error("Incorrect starting time.");
  }
});

runTest("Convert hours to seconds", () => {
  if (toSeconds(2, "hours") !== 7200) {
    throw new Error("Incorrect time conversion.");
  }
});

runTest("Advance 30 minutes", () => {
  const result = clock.advance(30, "minutes");

  if (
    result.elapsedSeconds !== 1800 ||
    clock.getTime() !== 1800 ||
    result.ticks.quarterHours !== 2
  ) {
    throw new Error("Incorrect minute advancement.");
  }
});

runTest("Advance two hours", () => {
  const result = clock.advance(2, "hours");

  if (
    result.ticks.hours !== 2 ||
    clock.getCalendar().hour !== 8
  ) {
    throw new Error("Incorrect hour advancement.");
  }
});

runTest("Advance to next day", () => {
  const result = clock.advanceToNextDay();

  if (
    result.ticks.days !== 1 ||
    clock.getCalendar().day !== 2 ||
    clock.getCalendar().hour !== 0
  ) {
    throw new Error("Incorrect daily transition.");
  }
});

runTest("Advance to specific date", () => {
  clock.advanceTo("2027-03-01T12:00:00Z");

  const calendar = clock.getCalendar();

  if (
    calendar.month !== 3 ||
    calendar.day !== 1 ||
    calendar.hour !== 12
  ) {
    throw new Error("Incorrect target date.");
  }
});

runTest("Seasonal transition", () => {
  if (clock.getCalendar().season !== "spring") {
    throw new Error("Incorrect season.");
  }
});

runTest("Daytime detection", () => {
  if (!clock.isDaytime()) {
    throw new Error("Daytime was not detected.");
  }
});

runTest("Leap year calculation", () => {
  if (
    !isLeapYear(2028) ||
    isLeapYear(2027) ||
    isLeapYear(1900) ||
    !isLeapYear(2000)
  ) {
    throw new Error("Incorrect leap year calculation.");
  }
});

runTest("Leap day transition", () => {
  clock.advanceTo("2028-02-28T12:00:00Z");
  clock.advance(1, "days");

  const calendar = clock.getCalendar();

  if (calendar.month !== 2 || calendar.day !== 29) {
    throw new Error("Leap day was skipped.");
  }
});

runTest("Reject negative duration", () => {
  clock.advance(-5, "hours");
}, true);

runTest("Reject fractional seconds", () => {
  clock.advance(0.5, "seconds");
}, true);

runTest("Reject backward time travel", () => {
  clock.advanceTo("2026-01-01T00:00:00Z");
}, true);

runTest("Clock snapshot restoration", () => {
  const restored = WorldState.fromSnapshot(
    clockWorld.exportSnapshot()
  );

  const restoredClock = new WorldClock(restored);

  if (
    restoredClock.getTime() !== clock.getTime() ||
    restoredClock.getDate().getTime() !==
      clock.getDate().getTime()
  ) {
    throw new Error("Clock restoration failed.");
  }
});

console.log("\nFinal world date:");
console.log(clock.formatDate());

console.log("\n--- Clock Tests Complete ---");

