
import { SimulationCoordinator } from "./engine/simulation.js";
import { WorldState } from "./saves/worldstate.js";
import {
  TIME,
  WorldClock,
  isLeapYear,
  toSeconds
} from "./engine/clock.js";

import {
  EntityType,
  SimulationTier
} from "./engine/types.js";

import { RandomEngine } from "./engine/random.js";
import type { ActivityOption } from "./systems/behavior.js";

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

const surveyOffice = world.entities.create({
  name: "Survey Office",
  type: EntityType.LOCATION,
  locationId: settlement.id,
  currentTime: world.getTime()
});
const estuary = world.entities.create({
  name: "Estuary",
  type: EntityType.HABITAT,
  habitatProfileId: "estuary",
  currentTime: world.getTime()
});
const caretaker = world.entities.create({
  name: "Caretaker",
  type: EntityType.HUMAN,
  locationId: surveyOffice.id,
  currentTime: world.getTime()
});
world.humanRoutines.scheduleDaily(caretaker.id, [
  { timeOfDay: toSeconds(7, "hours"), activity: "Open the survey office", locationId: surveyOffice.id },
  { timeOfDay: toSeconds(12, "hours"), activity: "Check the habitat", locationId: estuary.id },
  { timeOfDay: toSeconds(15, "hours"), activity: "Return to the survey office", locationId: surveyOffice.id }
]);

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

console.log("\n--- Estuary field guide ---");
for (const at of [world.getCurrentDate(), new Date("2027-01-01T12:00:00Z")]) {
  const guide = world.ecology.getFieldGuide(estuary.id, at);
  if (!guide) throw new Error("The demo estuary is missing its habitat profile.");
  console.log(`${guide.at} — ${guide.tide} tide. Cover: ${guide.habitat.cover.join(", ")}.`);
  console.log(`  Available food: ${guide.availableFood.join(", ")}.`);
  for (const { profile, withinActiveHours, matchingFood } of guide.species) {
    const activity = withinActiveHours ? "within active hours" : "outside active hours";
    console.log(`  ${profile.name}: ${activity}. Matching food: ${matchingFood.join(", ") || "none"}.`);
  }
}

// Wait one in-world hour while processing any scheduled events.

const simulation = new SimulationCoordinator(world);
const waitResult = simulation.submitAction({
  kind: "wait",
  actorId: player.id,
  durationSeconds: toSeconds(1, "hours")
});
console.log(`Wait result: ${waitResult.status}`);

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

const snapshot = simulation.checkpoint();

console.log("\nWorld snapshot created.");

// Serialize snapshot

const json = world.toJSON();

console.log("\nSerialized world:");

console.log(json);

// Restore the world

const restoredSimulation = SimulationCoordinator.fromSnapshot(JSON.parse(json));
const restoredWorld = restoredSimulation.world;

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

console.log("\n--- Caretaker Daily Routine ---");
for (const elapsedHours of [1, 6, 9]) {
  restoredSimulation.advanceTo(toSeconds(elapsedHours, "hours"));
  const status = restoredWorld.humanRoutines.getStatus(caretaker.id);
  const location = status.locationId ? restoredWorld.entities.get(status.locationId)?.name : undefined;
  const time = restoredWorld.getCurrentDate().toISOString().slice(11, 16);
  console.log(`${time} — ${location} — ${status.lastActivity?.activity}`);
}


console.log("\n--- Urgent Care Interrupts the Routine ---");
const careSimulation = SimulationCoordinator.fromSnapshot(snapshot);
careSimulation.world.humanRoutines.scheduleUrgentCare(caretaker.id, {
  dueAt: toSeconds(5 * 60 + 45, "minutes"),
  durationSeconds: toSeconds(75, "minutes"),
  activity: "Care for an injured animal",
  locationId: surveyOffice.id
});
const noonEvents = careSimulation.advanceTo(toSeconds(6, "hours"));
const care = careSimulation.world.humanRoutines.getStatus(caretaker.id).urgentCare;
console.log(`12:00 — ${care?.activity} at the survey office`);
for (const event of noonEvents.processed.filter(record => record.outcome === "skipped")) {
  console.log(`Missed: ${event.event.payload} (${event.reason})`);
}
careSimulation.advanceTo(toSeconds(9, "hours"));
const afterCare = careSimulation.world.humanRoutines.getStatus(caretaker.id);
console.log(`15:00 — ${afterCare.lastActivity?.activity}`);

console.log("\n--- NPC Personality and Judgment ---");
const decisionSimulation = SimulationCoordinator.fromSnapshot(snapshot);
const decisionWorld = decisionSimulation.world;
const volunteer = decisionWorld.entities.create({
  name: "Field volunteer",
  type: EntityType.HUMAN,
  locationId: surveyOffice.id,
  currentTime: decisionWorld.getTime()
});
decisionWorld.humanRoutines.setProfile(caretaker.id, "caretaker", { compassion: 85, openness: 35 });
decisionWorld.humanRoutines.setProfile(volunteer.id, "volunteer", { compassion: 35, openness: 85 });
const options: ActivityOption[] = [
  { id: "help", activity: "Help with animal care", locationId: surveyOffice.id, priority: "discretionary", trait: "compassion" },
  { id: "survey", activity: "Scout the estuary", locationId: estuary.id, priority: "discretionary", trait: "openness" }
];
const decisionTime = toSeconds(2, "hours");
for (const npcId of [caretaker.id, volunteer.id]) {
  decisionWorld.humanRoutines.scheduleDecision(npcId, decisionTime, options);
}
for (const record of decisionSimulation.advanceTo(decisionTime).processed) {
  const result = record.result;
  if (result && typeof result === "object" && !Array.isArray(result) && result.status === "selected") {
    const npc = decisionWorld.entities.get(record.event.entityIds[0]!);
    console.log(`${npc?.name}: ${result.activity}`);
  }
}

console.log("\n--- Delayed Survey Notice ---");
const noticeSimulation = SimulationCoordinator.fromSnapshot(snapshot);
const noticeWorld = noticeSimulation.world;
const noticedAt = toSeconds(3, "hours");
const surveyDelay = {
  topic: "estuary-survey",
  text: "The estuary survey has moved from 10:00 to 12:00."
};
const report = noticeWorld.knowledge.scheduleObservation(caretaker.id, surveyOffice.id, noticedAt, surveyDelay);
noticeSimulation.advanceTo(noticedAt);
console.log(`09:00 — Caretaker: ${noticeWorld.knowledge.getReports(caretaker.id, surveyDelay.topic)[0]?.text}`);
noticeWorld.knowledge.sendNotice(caretaker.id, player.id, report, toSeconds(75, "minutes"));
noticeSimulation.submitAction({
  kind: "move", actorId: player.id, destinationId: estuary.id, durationSeconds: toSeconds(1, "hours")
});
console.log(`10:00 — Player at estuary: ${noticeWorld.knowledge.getReports(player.id, surveyDelay.topic).length ? "Notice received" : "No notice yet"}`);
const restoredNotice = SimulationCoordinator.fromSnapshot(noticeSimulation.checkpoint());
restoredNotice.advanceTo(noticedAt + toSeconds(75, "minutes"));
console.log(`10:15 — Player: ${restoredNotice.world.knowledge.getReports(player.id, surveyDelay.topic)[0]?.text}`);

console.log("\n--- Relationships and Commitments ---");
const agreementSimulation = SimulationCoordinator.fromSnapshot(snapshot);
const agreementWorld = agreementSimulation.world;
agreementWorld.entities.move(player.id, surveyOffice.id, agreementWorld.getTime());
const promise = agreementWorld.relationships.makePromise(player.id, caretaker.id, {
  scope: "companion care",
  description: "Help the caretaker prepare the companion's meal",
  locationId: surveyOffice.id,
  deadline: toSeconds(2, "hours")
});
const missedSimulation = SimulationCoordinator.fromSnapshot(agreementSimulation.checkpoint());
agreementSimulation.advanceTo(promise.deadline);
agreementWorld.relationships.fulfillPromise(promise.id);
missedSimulation.advanceTo(promise.deadline + 1);
for (const outcomeWorld of [agreementWorld, missedSimulation.world]) {
  const current = outcomeWorld.relationships.getPromise(promise.id);
  const view = outcomeWorld.relationships.getRelationship(caretaker.id, player.id, promise.scope);
  console.log(`Promise ${current?.status} — caretaker's view of the researcher for companion care: ${view.reliability}`);
}

console.log("\n--- Wildlife at the Estuary ---");
const wildlifeSimulation = SimulationCoordinator.fromSnapshot(snapshot);
const wildlifeWorld = wildlifeSimulation.world;
const pond = wildlifeWorld.entities.create({
  name: "Freshwater Pond",
  type: EntityType.HABITAT,
  habitatProfileId: "freshwater-pond",
  currentTime: wildlifeWorld.getTime()
});
const wildWooper = wildlifeWorld.entities.create({
  name: "Wild Wooper", type: EntityType.POKEMON, locationId: estuary.id, currentTime: wildlifeWorld.getTime()
});
const wildKrabby = wildlifeWorld.entities.create({
  name: "Wild Krabby", type: EntityType.POKEMON, locationId: estuary.id, currentTime: wildlifeWorld.getTime()
});
wildlifeWorld.wildlife.track(wildWooper.id, "wooper", [estuary.id, pond.id]);
wildlifeWorld.wildlife.track(wildKrabby.id, "krabby", [estuary.id]);
wildlifeWorld.wildlife.scheduleDisturbance(estuary.id, toSeconds(2, "hours"), toSeconds(1, "hours"));
const wildlifeSnapshot = wildlifeSimulation.checkpoint();
for (const elapsedHours of [1, 2, 3]) {
  wildlifeSimulation.advanceTo(toSeconds(elapsedHours, "hours"));
  for (const pokemon of [wildWooper, wildKrabby]) {
    const behavior = wildlifeWorld.wildlife.getLastBehavior(pokemon.id);
    if (!behavior) throw new Error("Missing demo wildlife behavior.");
    const site = behavior.locationId ? wildlifeWorld.entities.get(behavior.locationId)?.name : undefined;
    const time = wildlifeWorld.getCurrentDate().toISOString().slice(11, 16);
    const direction = behavior.kind === "moving" ? "to" : "at";
    console.log(`${time} — ${pokemon.name}: ${behavior.kind} ${direction} ${site}.`);
  }
}

console.log("\n--- Estuary Field Notes ---");
const fieldSimulation = SimulationCoordinator.fromSnapshot(wildlifeSnapshot);
const fieldWorld = fieldSimulation.world;
const visit = { kind: "survey", actorId: player.id, durationSeconds: toSeconds(15, "minutes") };
fieldSimulation.submitAction({
  kind: "move", actorId: player.id, destinationId: estuary.id, durationSeconds: 0
});
fieldSimulation.submitAction(visit);
fieldSimulation.advanceTo(toSeconds(2, "hours"));
fieldSimulation.submitAction(visit);
fieldSimulation.advanceTo(toSeconds(3, "hours"));
fieldWorld.events.schedule({
  kind: "scheduled", type: "urgent-field-notice", dueAt: toSeconds(200, "minutes"),
  priority: 3, requiresPlayer: true
});
fieldSimulation.submitAction({ ...visit, durationSeconds: toSeconds(30, "minutes") });
const reloadedField = SimulationCoordinator.fromSnapshot(fieldSimulation.checkpoint());
const fieldClock = new Date(reloadedField.world.getCurrentDate().getTime() - reloadedField.world.getTime() * 1000);
for (const { intervals } of reloadedField.world.actions.getSurveyNotes(player.id)) {
  for (const interval of intervals) {
    const time = new Date(fieldClock.getTime() + interval.endedAt * 1000).toISOString().slice(11, 16);
    if (interval.status === "interrupted") {
      console.log(`${time} — Observation interrupted. ${interval.reason}`);
      continue;
    }
    const findings = interval.evidence.map(evidence => {
      const species = reloadedField.world.ecology.getSpeciesProfile(evidence.speciesId)?.name ?? evidence.speciesId;
      return evidence.kind === "sighting" ? `${species} seen ${evidence.behavior}` : `${species} ${evidence.sign}`;
    });
    console.log(`${time} — ${findings.join(", ") || "No sightings or signs"} (${interval.tide} tide).`);
  }
}

console.log("\n--- Research Report and Field Research Skill ---");
reloadedField.cancelAction();
reloadedField.world.humanRoutines.setProfile(caretaker.id, "reviewer");
const citations = reloadedField.world.actions.getSurveyNotes(player.id).flatMap(({ actionId, intervals }) =>
  intervals.flatMap(interval => interval.status === "completed" ? [{ actionId, startedAt: interval.startedAt }] : [])
);
const estuaryReport = reloadedField.world.research.submitReport(player.id, {
  id: "estuary-tracks",
  question: "When do Wooper appear at the estuary?",
  hypothesis: "The tide may affect where Wooper forage.",
  citations
});
const review = reloadedField.world.research.reviewReport(estuaryReport.id, caretaker.id);
const skill = reloadedField.world.research.getFieldResearchSkill(player.id);
console.log(`Reviewed ${estuaryReport.observations.length} intervals: ${review.outcome}. Field Research marks: ${skill.experience}.`);

console.log("\n--- Wooper Population After Cover Loss ---");
const populationSimulation = SimulationCoordinator.fromSnapshot(snapshot);
const populationWorld = populationSimulation.world;
const refuge = populationWorld.entities.create({
  name: "Freshwater Pond", type: EntityType.HABITAT, habitatProfileId: "freshwater-pond",
  currentTime: populationWorld.getTime()
});
for (let count = 0; count < 4; count++) {
  const animal = populationWorld.entities.create({
    name: "Wild Wooper", type: EntityType.POKEMON, locationId: estuary.id,
    currentTime: populationWorld.getTime()
  });
  populationWorld.wildlife.track(animal.id, "wooper", [estuary.id, refuge.id]);
}
populationWorld.entities.move(player.id, estuary.id, populationWorld.getTime());
const firstVisit = 12 * TIME.HOUR;
const coverLoss = firstVisit + TIME.DAY;
populationWorld.ecology.scheduleHabitatChange(estuary.id, coverLoss, { unavailableFood: [], cover: [] });
populationWorld.wildlife.schedulePopulationReview("wooper", coverLoss);
for (let day = 0; day <= 2; day++) {
  populationSimulation.advanceTo(firstVisit + day * TIME.DAY);
  populationSimulation.submitAction(visit);
  const interval = populationWorld.actions.getSurveyNotes(player.id).at(-1)?.intervals[0];
  if (interval?.status !== "completed") throw new Error("Missing demo population survey.");
  const sightings = interval.evidence.filter(evidence => evidence.kind === "sighting").length;
  const pondCount = populationWorld.wildlife.getLocalAbundance(refuge.id, "wooper");
  console.log(`Day ${day + 1} — Estuary: ${sightings} Wooper sightings. Pond population: ${pondCount}.`);
}

console.log("\n--- Regional Travel ---");
const regionalSimulation = SimulationCoordinator.fromSnapshot(wildlifeSnapshot);
const regionalWorld = regionalSimulation.world;
regionalWorld.routes.add({ originId: settlement.id, destinationId: surveyOffice.id, durationSeconds: 40 * TIME.MINUTE });
regionalWorld.routes.add({ originId: surveyOffice.id, destinationId: estuary.id, durationSeconds: 25 * TIME.MINUTE });
regionalWorld.routes.add({ originId: estuary.id, destinationId: pond.id, durationSeconds: 30 * TIME.MINUTE });
for (const site of [surveyOffice, estuary, pond]) {
  const trip = regionalSimulation.travelTo(player.id, site.id);
  if (trip.status !== "succeeded") throw new Error(`Demo travel failed: ${trip.status}`);
  const arrival = regionalWorld.getCurrentDate().toISOString().slice(11, 16);
  console.log(`${arrival} — Arrived at ${site.name} after ${trip.elapsedSeconds / TIME.MINUTE} minutes.`);
}

console.log("\n--- Weekly Field Schedule ---");
const fieldCoordinator = regionalWorld.entities.create({
  name: "Field Coordinator", type: EntityType.HUMAN,
  locationId: surveyOffice.id, currentTime: regionalWorld.getTime()
});
regionalWorld.humanRoutines.scheduleWeekly(fieldCoordinator.id, [
  { dayOfWeek: 1, timeOfDay: 9 * TIME.HOUR, locationId: surveyOffice.id, activity: "Review field reports" },
  { dayOfWeek: 6, timeOfDay: 9 * TIME.HOUR, locationId: pond.id, activity: "Lead a pond survey" }
]);
for (let visit = 0; visit < 2; visit++) {
  const next = regionalWorld.humanRoutines.getStatus(fieldCoordinator.id).nextActivity;
  if (!next) throw new Error("The field coordinator has no scheduled activity.");
  regionalSimulation.advanceTo(next.at);
  const location = regionalWorld.entities.get(next.locationId)?.name;
  console.log(`${regionalWorld.getCurrentDate().toISOString().slice(0, 10)} — ${location}: ${next.activity}.`);
}

console.log("\n--- Field Supplies ---");
const shopSimulation = SimulationCoordinator.fromSnapshot(snapshot);
const shopWorld = shopSimulation.world;
const generalStore = shopWorld.entities.create({
  name: "General Store", type: EntityType.BUSINESS, locationId: settlement.id, currentTime: shopWorld.getTime()
});
const ration = shopWorld.entities.create({
  name: "Companion ration", type: EntityType.ITEM, currentTime: shopWorld.getTime()
});
shopWorld.economy.openWallet(player.id, 60);
shopWorld.economy.registerShop(generalStore.id, [{ itemId: ration.id, quantity: 5, unitPrice: 8 }]);
const purchase = shopWorld.economy.purchase(player.id, generalStore.id, ration.id, 2);
console.log(`Bought ${purchase.quantity} rations for ${purchase.total} coins. Balance: ${purchase.balance}. Store stock: ${purchase.stockRemaining}.`);

console.log("\n--- Companion Care ---");
const demoCompanion = shopWorld.entities.getByLocation(settlement.id).find(entity => entity.type === EntityType.POKEMON);
if (!demoCompanion) throw new Error("The demo companion is missing.");
shopWorld.companions.register({
  companionId: demoCompanion.id, handlerId: player.id, rationId: ration.id, nutrition: 50, energy: 40
});
for (const task of ["feed", "rest"] as const) {
  if (shopSimulation.careFor(player.id, demoCompanion.id, task).status !== "succeeded") {
    throw new Error(`Demo companion care failed: ${task}.`);
  }
}
const companionCondition = shopWorld.companions.getCondition(demoCompanion.id)!;
console.log(`After 40 minutes, nutrition is ${companionCondition.nutrition} and energy is ${companionCondition.energy}. Rations left: ${shopWorld.economy.getItemQuantity(player.id, ration.id)}.`);

console.log("\n--- Paid Parcel Delivery ---");
shopWorld.routes.add({ originId: settlement.id, destinationId: surveyOffice.id, durationSeconds: 40 * TIME.MINUTE });
const job = shopWorld.jobs.acceptDelivery(player.id, {
  id: "survey-office-parcel", pickupId: settlement.id, destinationId: surveyOffice.id,
  recipientId: caretaker.id, deadline: shopWorld.getTime() + TIME.HOUR, payout: 30
});
const deliveryTrip = shopSimulation.travelTo(player.id, surveyOffice.id);
if (deliveryTrip.status !== "succeeded") throw new Error("The demo courier did not reach the survey office.");
shopWorld.jobs.completeDelivery(player.id, job.id);
console.log(`Delivered the parcel for ${job.payout} coins. Balance: ${shopWorld.economy.getWallet(player.id).balance}.`);

console.log("\n--- Seasonal Habitat Conditions ---");
for (const date of ["2027-05-31T08:00:00Z", "2027-06-01T08:00:00Z"]) {
  const guide = regionalWorld.ecology.getFieldGuide(pond.id, new Date(date));
  if (!guide) throw new Error("The demo pond is missing its habitat profile.");
  console.log(`${guide.season}: ${guide.availableFood.join(", ")}. Cover: ${guide.habitat.cover.join(", ")}.`);
}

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


// ==========================================
// Randomness Engine Tests
// ==========================================

console.log("\n--- Randomness Engine Tests ---");

const random = new RandomEngine(12345);

runTest("Deterministic numeric seed", () => {

  const first = new RandomEngine(12345);
  const second = new RandomEngine(12345);

  for (let i = 0; i < 100; i++) {

    if (first.next() !== second.next()) {
      throw new Error("Random sequence mismatch.");
    }
  }
});

runTest("Deterministic text seed", () => {

  const first = new RandomEngine("Pokemon World");
  const second = new RandomEngine("Pokemon World");

  if (first.next() !== second.next()) {
    throw new Error("Text seeds do not match.");
  }
});

runTest("Different seeds produce different sequences", () => {

  const first = new RandomEngine(123);
  const second = new RandomEngine(456);

  const a = Array.from(
    { length: 10 },
    () => first.next()
  );

  const b = Array.from(
    { length: 10 },
    () => second.next()
  );

  if (JSON.stringify(a) === JSON.stringify(b)) {
    throw new Error("Random sequences match.");
  }
});

runTest("Random values remain in range", () => {

  for (let i = 0; i < 1000; i++) {

    const value = random.next();

    if (value < 0 || value >= 1) {
      throw new Error("Random value out of range.");
    }
  }
});

runTest("Integer range validation", () => {

  for (let i = 0; i < 1000; i++) {

    const value = random.integer(1, 20);

    if (
      !Number.isInteger(value) ||
      value < 1 ||
      value > 20
    ) {
      throw new Error("Invalid random integer.");
    }
  }
});

runTest("Decimal range validation", () => {

  for (let i = 0; i < 100; i++) {

    const value = random.decimal(10, 20);

    if (value < 10 || value > 20) {
      throw new Error("Invalid random decimal.");
    }
  }
});

runTest("Guaranteed probability outcomes", () => {

  if (
    random.chance(0) !== false ||
    random.chance(1) !== true
  ) {
    throw new Error("Probability boundary failure.");
  }
});

runTest("D20 rolling", () => {

  for (let i = 0; i < 100; i++) {

    const result = random.roll(20);

    if (result < 1 || result > 20) {
      throw new Error("Invalid D20 result.");
    }
  }
});

runTest("Multiple dice and modifier", () => {

  const result = random.dice(3, 6, 2);

  if (
    result.rolls.length !== 3 ||
    result.total < 5 ||
    result.total > 20 ||
    result.total !== result.subtotal + 2
  ) {
    throw new Error("Invalid dice calculation.");
  }
});

runTest("Random collection selection", () => {

  const options = ["Turtwig", "Chimchar", "Piplup"];

  const selected = random.pick(options);

  if (!options.includes(selected)) {
    throw new Error("Invalid selection.");
  }
});

runTest("Weighted selection", () => {

  const selected = random.weighted([
    { value: "Starly", weight: 100 },
    { value: "Bidoof", weight: 0 }
  ]);

  if (selected !== "Starly") {
    throw new Error("Invalid weighted selection.");
  }
});

runTest("Shuffle preserves original collection", () => {

  const original = [1, 2, 3, 4, 5];

  const shuffled = random.shuffle(original);

  if (
    JSON.stringify(original) !== "[1,2,3,4,5]" ||
    shuffled.length !== original.length ||
    JSON.stringify([...shuffled].sort()) !==
      JSON.stringify(original)
  ) {
    throw new Error("Shuffle corrupted collection.");
  }
});

runTest("Normal distribution with zero deviation", () => {

  if (random.normal(50, 0) !== 50) {
    throw new Error("Incorrect normal distribution.");
  }
});

runTest("Reject invalid probability", () => {
  random.chance(1.5);
}, true);

runTest("Reject invalid integer range", () => {
  random.integer(20, 1);
}, true);

runTest("Reject empty selection", () => {
  random.pick([]);
}, true);

runTest("Reject zero total weight", () => {

  random.weighted([
    { value: "Turtwig", weight: 0 }
  ]);

}, true);

runTest("Random snapshot restoration", () => {

  const original = new RandomEngine(98765);

  original.next();
  original.next();
  original.next();

  const restored = RandomEngine.fromSnapshot(
    original.exportSnapshot()
  );

  for (let i = 0; i < 100; i++) {

    if (original.next() !== restored.next()) {
      throw new Error("Random restoration mismatch.");
    }
  }
});

runTest("World random state persistence", () => {

  const randomWorld = new WorldState({
    name: "Random Test World",
    startDate: "2027-01-01T06:00:00Z",
    seed: "Test Campaign"
  });

  randomWorld.random.roll(20);

  const restored = WorldState.fromSnapshot(
    JSON.parse(randomWorld.toJSON())
  );

  for (let i = 0; i < 100; i++) {

    if (
      randomWorld.random.next() !==
      restored.random.next()
    ) {
      throw new Error("World random state mismatch.");
    }
  }
});

runTest("Random draw counter", () => {

  const engine = new RandomEngine(12345);

  engine.next();
  engine.next();
  engine.next();

  if (engine.getDrawCount() !== 3) {
    throw new Error("Incorrect random draw count.");
  }
});


// ==========================================
// Dynamic Randomness Demonstration
// ==========================================

const liveRandom = new RandomEngine();

console.log("\n--- Dynamic Randomness Test ---");

console.log(`Seed: ${liveRandom.getSeed()}`);

console.log("\nTen D20 rolls:");

for (let i = 0; i < 10; i++) {
  console.log(
    `Roll ${i + 1}: ${liveRandom.roll(20)}`
  );
}

console.log("\nExample 3d6 + 2:");
console.log(liveRandom.dice(3, 6, 2));

