import assert from "node:assert/strict";
import { test } from "node:test";

import { TIME } from "../engine/clock.js";
import { chooseActivity, createNpcProfile } from "../systems/behavior.js";
import type { ActivityOption } from "../systems/behavior.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityStatus, EntityType } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";

function setup(startDate = "2027-01-01T08:30:00Z") {
  const world = new WorldState({ name: "Estuary", startDate, seed: 42 });
  const office = world.entities.create({ name: "Survey Office", type: EntityType.LOCATION, currentTime: 0 });
  const habitat = world.entities.create({ name: "Habitat", type: EntityType.HABITAT, currentTime: 0 });
  const caretaker = world.entities.create({
    name: "Caretaker", type: EntityType.HUMAN, locationId: office.id, currentTime: 0
  });
  const player = world.entities.create({
    name: "Researcher", type: EntityType.HUMAN, locationId: office.id, currentTime: 0
  });
  world.setPlayer(player.id);
  const slots = [
    { timeOfDay: 9 * TIME.HOUR, locationId: office.id, activity: "Open the survey office" },
    { timeOfDay: 12 * TIME.HOUR, locationId: habitat.id, activity: "Check the habitat" },
    { timeOfDay: 15 * TIME.HOUR, locationId: office.id, activity: "Return to the survey office" }
  ];
  return { world, simulation: new SimulationCoordinator(world), player, caretaker, office, habitat, slots };
}

test("the player can find the caretaker before, during, and after a habitat check", () => {
  const { world, simulation, office, habitat, caretaker, player, slots } = setup();
  world.humanRoutines.scheduleDaily(caretaker.id, slots);

  assert.equal(simulation.submitAction({ kind: "wait", actorId: player.id, durationSeconds: 30 * TIME.MINUTE }).status, "succeeded");
  assert.deepEqual(world.entities.getByLocation(office.id).map(entity => entity.id), [caretaker.id, player.id]);
  assert.equal(world.humanRoutines.getStatus(caretaker.id).lastActivity?.activity, "Open the survey office");

  assert.equal(simulation.submitAction({
    kind: "move", actorId: player.id, destinationId: habitat.id, durationSeconds: 3 * TIME.HOUR
  }).status, "succeeded");
  assert.deepEqual(world.entities.getByLocation(habitat.id).map(entity => entity.id), [caretaker.id, player.id]);
  assert.equal(world.humanRoutines.getStatus(caretaker.id).lastActivity?.activity, "Check the habitat");

  assert.equal(simulation.submitAction({
    kind: "move", actorId: player.id, destinationId: office.id, durationSeconds: 3 * TIME.HOUR
  }).status, "succeeded");
  assert.deepEqual(world.entities.getByLocation(office.id).map(entity => entity.id), [caretaker.id, player.id]);
  assert.equal(world.humanRoutines.getStatus(caretaker.id).lastActivity?.activity, "Return to the survey office");
  assert.equal(world.getTurn(), 3);
  assert.equal(world.random.getDrawCount(), 0);
});

test("midday reload keeps the next activity and processes each occurrence once", () => {
  const { world, simulation, caretaker, habitat, office, slots } = setup();
  world.humanRoutines.scheduleDaily(caretaker.id, slots);
  simulation.advanceTo(3.5 * TIME.HOUR);
  const midday = world.humanRoutines.getStatus(caretaker.id);
  assert.equal(midday.locationId, habitat.id);
  assert.equal(midday.nextActivity?.activity, "Return to the survey office");

  const restored = SimulationCoordinator.fromSnapshot(JSON.parse(world.toJSON()));
  assert.deepEqual(restored.world.humanRoutines.getStatus(caretaker.id), midday);
  assert.equal(restored.advanceTo(3.5 * TIME.HOUR).processed.length, 0);
  assert.equal(restored.advanceTo(6.5 * TIME.HOUR).processed.length, 1);
  assert.equal(restored.world.humanRoutines.getStatus(caretaker.id).locationId, office.id);
  assert.equal(restored.advanceTo(TIME.DAY + 0.5 * TIME.HOUR).processed.length, 1);
  assert.equal(restored.world.humanRoutines.getStatus(caretaker.id).lastActivity?.activity, "Open the survey office");
  simulation.advanceTo(TIME.DAY + 0.5 * TIME.HOUR);
  assert.deepEqual(restored.checkpoint(), simulation.checkpoint());
});

test("a closed habitat skips the visit and the caretaker can try again the following day", () => {
  const { world, simulation, office, habitat, caretaker, slots } = setup();
  world.humanRoutines.scheduleDaily(caretaker.id, slots);
  world.entities.setStatus(habitat.id, EntityStatus.INACTIVE, world.getTime());

  const noon = 3.5 * TIME.HOUR;
  const outcome = simulation.advanceTo(noon).processed.at(-1);
  assert.equal(outcome?.outcome, "skipped");
  assert.equal(world.humanRoutines.getStatus(caretaker.id).locationId, office.id);
  world.entities.setStatus(habitat.id, EntityStatus.ACTIVE, world.getTime());
  simulation.advanceTo(noon + TIME.DAY);
  assert.equal(world.humanRoutines.getStatus(caretaker.id).locationId, habitat.id);
});

test("only NPCs receive routines and invalid or duplicate schedules leave the queue intact", () => {
  const { world, caretaker, player, slots } = setup();
  const first = slots[0]!;
  const queue = world.events.exportSnapshot();
  assert.throws(() => world.humanRoutines.scheduleDaily(player.id, slots), /active human NPC/);
  assert.throws(() => world.humanRoutines.scheduleDaily(caretaker.id, [first, first]), /unique time/);
  assert.deepEqual(world.events.exportSnapshot(), queue);
  world.humanRoutines.scheduleDaily(caretaker.id, slots);
  assert.throws(() => world.humanRoutines.scheduleDaily(caretaker.id, slots), /already has/);
  assert.equal(world.events.getPending().length, slots.length);
});

test("assigning a schedule in the afternoon starts past slots on the following day", () => {
  const { world, simulation, caretaker, slots } = setup("2027-01-01T14:45:00Z");
  world.humanRoutines.scheduleDaily(caretaker.id, slots);
  const pending = world.events.getPending();
  assert.deepEqual(pending.map(event => event.dueAt), [
    15 * TIME.MINUTE,
    18 * TIME.HOUR + 15 * TIME.MINUTE,
    21 * TIME.HOUR + 15 * TIME.MINUTE
  ]);
  simulation.advanceTo(15 * TIME.MINUTE);
  assert.equal(world.humanRoutines.getStatus(caretaker.id).lastActivity?.activity, "Return to the survey office");
});

test("urgent care wins at the same timestamp as a routine activity", () => {
  const { world, simulation, office, habitat, caretaker, player, slots } = setup();
  world.humanRoutines.scheduleDaily(caretaker.id, slots);
  const noon = 3.5 * TIME.HOUR;
  world.humanRoutines.scheduleUrgentCare(caretaker.id, {
    dueAt: noon, durationSeconds: TIME.HOUR, locationId: office.id, activity: "Care for an injured animal"
  });

  const result = simulation.submitAction({
    kind: "move", actorId: player.id, destinationId: habitat.id, durationSeconds: noon
  });
  assert.equal(result.status, "succeeded");
  assert.equal(world.entities.get(player.id)?.locationId, habitat.id);
  assert.equal(world.entities.get(caretaker.id)?.locationId, office.id);
  const missed = world.events.getHistory().at(-1);
  assert.equal(missed?.event.payload, "Check the habitat");
  assert.equal(missed.outcome, "skipped");
  assert.equal(missed.reason, "NPC is attending to urgent care.");
  assert.equal(world.humanRoutines.getStatus(caretaker.id).urgentCare?.endsAt, noon + TIME.HOUR);
  assert.equal(world.random.getDrawCount(), 0);
});

test("save and restore preserve urgent care, the missed visit, and the next routine slot", () => {
  const { world, simulation, office, habitat, caretaker, slots } = setup();
  world.humanRoutines.scheduleDaily(caretaker.id, slots);
  const noon = 3.5 * TIME.HOUR;
  const finish = 6.5 * TIME.HOUR;
  world.humanRoutines.scheduleUrgentCare(caretaker.id, {
    dueAt: noon - 15 * TIME.MINUTE, durationSeconds: 3 * TIME.HOUR + 15 * TIME.MINUTE,
    locationId: office.id, activity: "Care for an injured animal"
  });
  simulation.advanceTo(noon);

  const duringCare = world.humanRoutines.getStatus(caretaker.id);
  assert.equal(duringCare.urgentCare?.activity, "Care for an injured animal");
  assert.equal(duringCare.nextActivity?.activity, "Return to the survey office");
  const restored = SimulationCoordinator.fromSnapshot(JSON.parse(world.toJSON()));
  assert.deepEqual(restored.world.humanRoutines.getStatus(caretaker.id), duringCare);
  assert.equal(restored.advanceTo(noon).processed.length, 0);

  const finished = restored.advanceTo(finish);
  assert.deepEqual(finished.processed.map(record => record.outcome), ["completed", "completed"]);
  const status = restored.world.humanRoutines.getStatus(caretaker.id);
  assert.equal(status.urgentCare, null);
  assert.equal(status.lastActivity?.activity, "Return to the survey office");
  const missed = restored.world.events.getHistory().filter(record => record.outcome === "skipped");
  assert.equal(missed.length, 1);
  assert.equal(missed[0]?.event.payload, "Check the habitat");

  restored.advanceTo(noon + TIME.DAY);
  simulation.advanceTo(noon + TIME.DAY);
  assert.equal(restored.world.humanRoutines.getStatus(caretaker.id).locationId, habitat.id);
  assert.deepEqual(restored.checkpoint(), simulation.checkpoint());
});

test("invalid care tasks leave the queue unchanged", () => {
  const { world, office, caretaker, player } = setup();
  const before = world.events.exportSnapshot();
  const task = { dueAt: 0, durationSeconds: TIME.HOUR, locationId: office.id, activity: "Provide care" };
  assert.throws(() => world.humanRoutines.scheduleUrgentCare(player.id, task), /active human NPC/);
  assert.throws(() => world.humanRoutines.scheduleUrgentCare(caretaker.id, { ...task, durationSeconds: 0 }), /duration/);
  assert.throws(() => world.humanRoutines.scheduleUrgentCare(caretaker.id, { ...task, dueAt: -1 }), /time/);
  assert.deepEqual(world.events.exportSnapshot(), before);
});

test("two personalities select different tasks from the same options after reload", () => {
  const { world, simulation, caretaker, office, habitat } = setup();
  const other = world.entities.create({
    name: "Volunteer", type: EntityType.HUMAN, currentTime: 0, locationId: office.id
  });
  const options: ActivityOption[] = [
    { id: "care", activity: "Help with animal care", locationId: office.id, priority: "discretionary", trait: "compassion" },
    { id: "survey", activity: "Scout the estuary", locationId: habitat.id, priority: "discretionary", trait: "openness" }
  ];
  world.humanRoutines.setProfile(caretaker.id, "caretaker", { compassion: 80, openness: 20 });
  world.humanRoutines.setProfile(other.id, "volunteer", { compassion: 20, openness: 80 });
  for (const id of [caretaker.id, other.id]) world.humanRoutines.scheduleDecision(id, TIME.HOUR, options);

  const restored = SimulationCoordinator.fromSnapshot(JSON.parse(world.toJSON()));
  const result = restored.advanceTo(TIME.HOUR);
  assert.deepEqual(result.processed.map(record => record.result), [
    { status: "selected", optionId: "care", activity: "Help with animal care", locationId: office.id,
      priority: "discretionary", trait: "compassion", traitScore: 80 },
    { status: "selected", optionId: "survey", activity: "Scout the estuary", locationId: habitat.id,
      priority: "discretionary", trait: "openness", traitScore: 80 }
  ]);
  assert.equal(restored.world.entities.get(caretaker.id)?.locationId, office.id);
  assert.equal(restored.world.entities.get(other.id)?.locationId, habitat.id);
  assert.equal(restored.world.random.getDrawCount(), 0);
  simulation.advanceTo(TIME.HOUR);
  assert.deepEqual(restored.checkpoint(), simulation.checkpoint());
  const completed = SimulationCoordinator.fromSnapshot(JSON.parse(restored.world.toJSON()));
  assert.equal(completed.advanceTo(TIME.HOUR).processed.length, 0);
});

test("role, location and deadline filter options before ranking feasible choices", () => {
  const profile = createNpcProfile("caretaker", { openness: 95, compassion: 25 });
  const base = { activity: "Check the habitat", locationId: "habitat", priority: "commitment", trait: "compassion" } as const;
  const options: ActivityOption[] = [
    { ...base, id: "wrong-role", roles: ["reviewer"] },
    { ...base, id: "closed", locationId: "closed" },
    { ...base, id: "expired", deadline: 29 },
    { ...base, id: "discretionary", priority: "discretionary", trait: "openness" },
    { ...base, id: "later", deadline: 80, trait: "openness" },
    { ...base, id: "early-flexible", deadline: 40, trait: "openness" },
    { ...base, id: "early-fixed", deadline: 40, reschedulable: false },
    { ...base, id: "continue", deadline: 40, reschedulable: false, continuing: true }
  ];
  assert.equal(chooseActivity(options, profile, 30, id => id !== "closed")?.id, "continue");
});

test("urgent care blocks a simultaneous personality decision", () => {
  const { world, simulation, caretaker, office, habitat } = setup();
  const decision = world.humanRoutines.scheduleDecision(caretaker.id, TIME.HOUR, [{
    id: "survey", activity: "Scout the estuary", locationId: habitat.id, priority: "commitment", trait: "openness"
  }]);
  world.humanRoutines.scheduleUrgentCare(caretaker.id, {
    dueAt: TIME.HOUR, durationSeconds: TIME.HOUR, locationId: office.id, activity: "Provide urgent care"
  });
  const result = simulation.advanceTo(TIME.HOUR).processed.find(record => record.event.id === decision.id);
  assert.equal(result?.outcome, "skipped");
  assert.match(result.reason ?? "", /urgent care/);
  assert.equal(world.entities.get(caretaker.id)?.locationId, office.id);
});

test("a decision with no feasible choices records the result and keeps the NPC in place", () => {
  const { world, simulation, caretaker, office, habitat, player } = setup();
  assert.throws(() => world.humanRoutines.setProfile(player.id, "caretaker"), /active human NPC/);
  assert.throws(() => world.humanRoutines.setProfile(caretaker.id, "caretaker", { openness: 101 }), /invalid personality/i);
  world.humanRoutines.scheduleDecision(caretaker.id, TIME.HOUR, [{
    id: "survey", activity: "Scout the estuary", locationId: habitat.id, priority: "routine", trait: "openness"
  }]);
  world.entities.setStatus(habitat.id, EntityStatus.INACTIVE, world.getTime());
  const [record] = simulation.advanceTo(TIME.HOUR).processed;
  assert.deepEqual(record?.result, { status: "no_feasible_activity" });
  assert.equal(world.entities.get(caretaker.id)?.locationId, office.id);
});

test("weekly activities follow the world calendar across a skipped weekend and reload", () => {
  const { world, simulation, caretaker, office, habitat } = setup("2027-01-02T09:00:00Z");
  world.humanRoutines.scheduleWeekly(caretaker.id, [
    { dayOfWeek: 1, timeOfDay: 9 * TIME.HOUR, locationId: office.id, activity: "Review field reports" },
    { dayOfWeek: 6, timeOfDay: 9 * TIME.HOUR, locationId: habitat.id, activity: "Lead a habitat survey" }
  ]);
  const notice = world.events.schedule({
    type: "field-notice", kind: "scheduled", dueAt: TIME.DAY, priority: 3, requiresPlayer: true
  });
  simulation.advanceTo(2 * TIME.DAY);
  assert.equal(world.getTime(), TIME.DAY);
  assert.equal(world.humanRoutines.getStatus(caretaker.id).lastActivity?.at, 0);
  assert.equal(world.humanRoutines.getStatus(caretaker.id).locationId, habitat.id);
  assert.equal(world.humanRoutines.getStatus(caretaker.id).nextActivity?.at, 2 * TIME.DAY);

  const restored = SimulationCoordinator.fromSnapshot(JSON.parse(world.toJSON()));
  for (const run of [simulation, restored]) {
    run.registerEventHandler("field-notice", { execute: () => {} });
    run.acknowledgeEvent(notice.id);
    const monday = run.advanceTo(2 * TIME.DAY);
    assert.deepEqual(monday.processed.map(record => record.event.payload), ["Review field reports"]);
    assert.equal(run.world.humanRoutines.getStatus(caretaker.id).locationId, office.id);
    const saturday = run.advanceTo(TIME.WEEK);
    assert.deepEqual(saturday.processed.map(record => record.event.payload), ["Lead a habitat survey"]);
    assert.equal(run.world.humanRoutines.getStatus(caretaker.id).locationId, habitat.id);
  }
  assert.deepEqual(restored.checkpoint(), simulation.checkpoint());
});

test("a missed weekly slot keeps its weekday and time", () => {
  const { world, simulation, caretaker, office, habitat } = setup("2027-01-02T10:00:00Z");
  world.humanRoutines.scheduleWeekly(caretaker.id, [
    { dayOfWeek: 6, timeOfDay: 9 * TIME.HOUR, locationId: habitat.id, activity: "Lead a habitat survey" }
  ]);
  const nextSaturday = TIME.WEEK - TIME.HOUR;
  assert.equal(world.humanRoutines.getStatus(caretaker.id).nextActivity?.at, nextSaturday);
  world.humanRoutines.scheduleUrgentCare(caretaker.id, {
    dueAt: nextSaturday, durationSeconds: TIME.HOUR, locationId: office.id, activity: "Provide urgent care"
  });

  const missed = simulation.advanceTo(nextSaturday).processed.at(-1);
  assert.equal(missed?.outcome, "skipped");
  assert.match(missed.reason ?? "", /urgent care/);
  assert.equal(world.humanRoutines.getStatus(caretaker.id).nextActivity?.at, nextSaturday + TIME.WEEK);
  simulation.advanceTo(nextSaturday + TIME.WEEK);
  assert.equal(world.humanRoutines.getStatus(caretaker.id).locationId, habitat.id);
});

test("weekly schedules reject invalid days, duplicate slots, and conflicting daily routines", () => {
  const { world, caretaker, slots } = setup();
  const slot = { ...slots[0]!, dayOfWeek: 1 };
  const before = world.events.exportSnapshot();
  assert.throws(() => world.humanRoutines.scheduleWeekly(caretaker.id, [slot, { ...slot, dayOfWeek: 7 }]), /day of the week/);
  assert.throws(() => world.humanRoutines.scheduleWeekly(caretaker.id, [slot, slot]), /unique time within the week/);
  assert.deepEqual(world.events.exportSnapshot(), before);

  world.humanRoutines.scheduleDaily(caretaker.id, slots);
  const daily = world.events.exportSnapshot();
  assert.throws(() => world.humanRoutines.scheduleWeekly(caretaker.id, [slot]), /already has a routine/);
  assert.deepEqual(world.events.exportSnapshot(), daily);
});
