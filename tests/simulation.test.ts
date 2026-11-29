import assert from "node:assert/strict";
import { test } from "node:test";

import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityStatus, EntityType } from "../engine/types.js";
import { validateWorld } from "../engine/validation.js";
import { WorldState } from "../saves/worldstate.js";

function setup() {
  const world = new WorldState({ name: "Estuary", startDate: "2027-01-01", seed: 42 });
  const home = world.entities.create({ name: "Office", type: EntityType.LOCATION, currentTime: 0 });
  const shore = world.entities.create({ name: "Shore", type: EntityType.HABITAT, currentTime: 0 });
  const actor = world.entities.create({
    name: "Surveyor", type: EntityType.HUMAN, currentTime: 0, locationId: home.id
  });
  world.setPlayer(actor.id);
  const simulation = new SimulationCoordinator(world);
  const move = { kind: "move", actorId: actor.id, destinationId: shore.id, durationSeconds: 100 };
  function notice(type: string, dueAt = 30) {
    return world.events.schedule({ kind: "scheduled", type, dueAt, priority: 3, requiresPlayer: true });
  }
  return { world, simulation, home, shore, actor, move, notice };
}

test("invalid declarations produce structured errors without changing simulation state", () => {
  const { simulation, move } = setup();
  const before = simulation.checkpoint();
  const cases = [
    [null, "invalid_action"],
    [{ ...move, actorId: "missing" }, "actor_unavailable"],
    [{ ...move, destinationId: move.actorId }, "destination_unavailable"],
    [{ ...move, durationSeconds: Number.MAX_SAFE_INTEGER }, "invalid_duration"],
    [{ ...move, check: { skill: null } }, "invalid_check"]
  ] as const;
  for (const [request, code] of cases) {
    const result = simulation.submitAction(request);
    assert.equal(result.status, "rejected");
    assert.equal(result.issue.code, code);
  }
  assert.throws(() => simulation.advanceTo(Number.MAX_SAFE_INTEGER), /target time/);
  assert.deepEqual(simulation.checkpoint(), before);
});

test("world validation detects broken location references during save and restore", () => {
  const { world, simulation, actor } = setup();
  const snapshot = simulation.checkpoint();
  snapshot.entities.find(entity => entity.id === actor.id)!.locationId = "missing";
  assert.throws(() => SimulationCoordinator.fromSnapshot(snapshot), /invalid location/);

  world.entities.update(actor.id, { locationId: "missing" }, 0);
  assert.equal(validateWorld(world)[0]?.code, "invalid_entity");
  assert.throws(() => simulation.checkpoint(), /invalid location/);
});

test("restoration rejects duplicate action identities that could replay or hide an outcome", () => {
  const { simulation, move } = setup();
  assert.equal(simulation.submitAction(move).status, "succeeded");
  const snapshot = simulation.checkpoint();
  const actions = snapshot.actions!;
  actions.pending = actions.history[0]!.action;
  assert.throws(() => SimulationCoordinator.fromSnapshot(snapshot), /saved action identity/);
});

test("an interrupted turn survives reload and simultaneous decisions are acknowledged individually", () => {
  const { simulation, move, notice, actor, shore } = setup();
  const first = notice("first");
  const second = notice("second");
  assert.throws(() => simulation.acknowledgeEvent(first.id), /awaiting/);
  const interrupted = simulation.submitAction(move);
  assert.equal(interrupted.status, "interrupted");
  assert.equal(interrupted.event.id, first.id);

  const restored = SimulationCoordinator.fromSnapshot(JSON.parse(JSON.stringify(simulation.checkpoint())));
  const seen: string[] = [];
  for (const type of ["first", "second"]) {
    restored.registerEventHandler(type, { execute: event => { seen.push(event.id); } });
  }
  assert.equal(restored.world.getTurn(), 0);
  assert.equal(restored.submitAction(move).status, "rejected");
  assert.throws(() => restored.advanceTo(100), /pending action/);
  assert.throws(() => restored.acknowledgeEvent(second.id), /awaiting/);
  assert.equal(restored.acknowledgeEvent(first.id).events.processed.length, 1);
  assert.deepEqual(seen, [first.id]);

  const pausedAgain = restored.resumeAction();
  assert.equal(pausedAgain.status, "interrupted");
  assert.equal(pausedAgain.event.id, second.id);
  assert.equal(restored.acknowledgeEvent(second.id).blockedAction, null);
  const result = restored.resumeAction();
  assert.equal(result.status, "succeeded");
  assert.equal(restored.world.getTime(), 100);
  assert.equal(restored.world.getTurn(), 1);
  assert.equal(restored.world.entities.get(actor.id)?.locationId, shore.id);
  assert.throws(() => restored.resumeAction(), /no action/);
  assert.equal(restored.world.getTurn(), 1);
});

test("a failed urgent event blocks pending travel and preserves elapsed time", () => {
  const { simulation, world, move, notice, home, actor } = setup();
  const event = notice("failure");
  simulation.registerEventHandler("failure", { execute: () => { throw new Error("Route check failed."); } });
  assert.equal(simulation.submitAction(move).status, "interrupted");
  const decision = simulation.acknowledgeEvent(event.id);
  assert.equal(decision.events.processed[0]?.outcome, "failed");
  assert.equal(decision.blockedAction?.status, "blocked");
  assert.equal(decision.blockedAction?.elapsedSeconds, 30);
  assert.equal(world.getTime(), 30);
  assert.equal(world.getTurn(), 0);
  assert.equal(world.entities.get(actor.id)?.locationId, home.id);
});

test("idle time processes world activity and pauses for an urgent decision without taking a turn", () => {
  const { simulation, world, notice } = setup();
  const urgent = notice("urgent", 30);
  simulation.registerEventHandler("urgent", { execute: () => {} });
  const idle = simulation.advanceTo(90);
  assert.equal(idle.reachedTime, 30);
  assert.equal(idle.interruptedBy?.id, urgent.id);
  simulation.acknowledgeEvent(urgent.id);
  assert.equal(simulation.advanceTo(90).reachedTime, 90);
  assert.equal(world.getTurn(), 0);
});

test("an acknowledged closure blocks travel before a simultaneous reopening", () => {
  const { simulation, world, move, notice, shore } = setup();
  const closure = notice("close");
  const reopening = notice("reopen");
  simulation.registerEventHandler("close", {
    execute: () => world.entities.setStatus(shore.id, EntityStatus.INACTIVE, world.getTime())
  });
  simulation.registerEventHandler("reopen", {
    execute: () => world.entities.setStatus(shore.id, EntityStatus.ACTIVE, world.getTime())
  });

  assert.equal(simulation.submitAction(move).status, "interrupted");
  assert.equal(simulation.acknowledgeEvent(closure.id).blockedAction?.status, "blocked");
  assert.equal(simulation.acknowledgeEvent(reopening.id).blockedAction, null);
  assert.equal(world.getTime(), 30);
  assert.equal(world.getTurn(), 0);
  assert.equal(world.actions.getPending(), null);
});
