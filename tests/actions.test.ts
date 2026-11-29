import assert from "node:assert/strict";
import { test } from "node:test";

import type { ActionCheck } from "../engine/actions.js";
import { RandomEngine } from "../engine/random.js";
import { EntityStatus, EntityType } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";

function makeWorld(seed = 42) {
  const world = new WorldState({ name: "Coastal route", startDate: "2027-01-01", seed });
  const home = world.entities.create({ name: "Survey office", type: EntityType.LOCATION, currentTime: 0 });
  const coast = world.entities.create({ name: "Estuary", type: EntityType.HABITAT, currentTime: 0 });
  const actor = world.entities.create({
    name: "Researcher", type: EntityType.HUMAN, currentTime: 0, locationId: home.id
  });
  const move = { kind: "move", actorId: actor.id, destinationId: coast.id, durationSeconds: 120 } as const;
  return { world, home, coast, actor, move };
}

const check: ActionCheck = {
  attribute: "dexterity",
  attributeModifier: 3,
  skill: { id: "trailcraft", rank: 2 },
  circumstances: [{ source: "slick trail", modifier: -1 }],
  difficulty: 16,
  stakes: { success: "Reach the estuary.", failure: "Turn back after the attempt." }
};

test("waiting and ordinary travel process world events without rolling", () => {
  const { world, home, coast, actor, move } = makeWorld();
  const wait = world.actions.begin({ kind: "wait", actorId: actor.id, durationSeconds: 30 });
  assert.equal(world.getTime(), 0);
  assert.equal(world.actions.advance(wait.id).status, "succeeded");
  assert.equal(world.getTime(), 30);

  world.events.registerHandler("arrival-notice", {
    execute: () => {
      assert.equal(world.getTime(), 150);
      assert.equal(world.entities.get(actor.id)?.locationId, home.id);
    }
  });
  world.events.schedule({ type: "arrival-notice", kind: "scheduled", dueAt: 150 });
  const action = world.actions.begin(move);
  const result = world.actions.advance(action.id);
  assert.equal(result.status, "succeeded");
  assert.equal(result.elapsedSeconds, 120);
  assert.equal(world.getTime(), 150);
  assert.equal(world.entities.get(actor.id)?.locationId, coast.id);
  assert.equal(world.events.getHistory()[0]?.outcome, "completed");
  assert.equal(world.random.getDrawCount(), 0);
});

test("an infeasible declaration changes neither time, RNG, nor action sequence", () => {
  const { world, home, move } = makeWorld();
  const before = world.exportSnapshot();
  assert.throws(() => world.actions.begin({ ...move, destinationId: "unknown" }), /destination/);
  assert.throws(() => world.actions.begin({ ...move, destinationId: home.id }), /already/);
  assert.throws(() => world.actions.begin({ ...move, durationSeconds: -1 }), /duration/);
  assert.throws(() => world.actions.begin({
    ...move,
    check: { ...check, circumstances: [...check.circumstances, ...check.circumstances] }
  }), /duplicate/);
  assert.deepEqual(world.exportSnapshot(), before);
});

test("a consequential d20 check reports its arithmetic and applies the stated outcome", () => {
  for (const [face, expected] of [[1, "failed"], [20, "succeeded"]] as const) {
    let seed = 0;
    while (new RandomEngine(seed).roll(20) !== face) seed++;
    const { world, home, coast, actor, move } = makeWorld(seed);
    const action = world.actions.begin({ ...move, check });
    assert.equal(world.random.getDrawCount(), 0);
    const result = world.actions.advance(action.id);
    assert.equal(result.status, expected);
    assert.deepEqual(result.roll, {
      count: 1, sides: 20, rolls: [face], modifier: 4, subtotal: face, total: face + 4
    });
    assert.equal(result.reason, expected === "succeeded" ? check.stakes.success : check.stakes.failure);
    assert.equal(world.getTime(), 120);
    assert.equal(world.entities.get(actor.id)?.locationId, expected === "succeeded" ? coast.id : home.id);
    assert.equal(world.random.getDrawCount(), 1);
  }
});

test("an interruption survives reload and repeated advancement cannot repeat a completed move", () => {
  const { world, coast, actor, move } = makeWorld();
  const event = world.events.schedule({
    type: "urgent-notice", kind: "scheduled", dueAt: 40, priority: 3, requiresPlayer: true
  });
  const action = world.actions.begin(move);
  const interrupted = world.actions.advance(action.id);
  assert.equal(interrupted.status, "interrupted");
  assert.equal(interrupted.elapsedSeconds, 40);
  if (interrupted.status !== "interrupted") assert.fail("Expected an interruption.");
  assert.equal(interrupted.event.id, event.id);

  const restored = WorldState.fromSnapshot(JSON.parse(world.toJSON()));
  assert.deepEqual(restored.actions.advance(action.id), interrupted);
  restored.events.registerHandler("urgent-notice", { execute: () => {} });
  restored.events.processUntil(restored.getTime());

  const result = restored.actions.advance(action.id);
  assert.equal(result.status, "succeeded");
  assert.equal(result.elapsedSeconds, 120);
  assert.equal(restored.entities.get(actor.id)?.locationId, coast.id);
  const completed = WorldState.fromSnapshot(JSON.parse(restored.toJSON()));
  completed.setTime(130);
  assert.deepEqual(completed.actions.advance(action.id), result);
  assert.equal(completed.entities.get(actor.id)?.updatedAt, 120);
});

test("a destination closure stops travel at the event boundary", () => {
  const { world, home, coast, actor, move } = makeWorld();
  world.events.registerHandler("close-trail", {
    execute: () => world.entities.setStatus(coast.id, EntityStatus.INACTIVE, world.getTime())
  });
  world.events.schedule({ type: "close-trail", kind: "scheduled", dueAt: 30 });
  const action = world.actions.begin({ ...move, check });
  const result = world.actions.advance(action.id);
  assert.equal(result.status, "blocked");
  assert.equal(result.elapsedSeconds, 30);
  assert.equal(world.getTime(), 30);
  assert.equal(world.entities.get(actor.id)?.locationId, home.id);
  assert.equal(world.random.getDrawCount(), 0);
});

test("cancelling a paused action keeps time already spent and leaves the urgent event pending", () => {
  const { world, home, actor, move } = makeWorld();
  const event = world.events.schedule({
    type: "urgent-notice", kind: "scheduled", dueAt: 40, priority: 3, requiresPlayer: true
  });
  const action = world.actions.begin(move);
  world.actions.advance(action.id);
  const cancelled = world.actions.cancel(action.id);
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.elapsedSeconds, 40);
  assert.equal(world.getTime(), 40);
  assert.equal(world.entities.get(actor.id)?.locationId, home.id);
  assert.equal(world.events.getPending()[0]?.id, event.id);
  assert.deepEqual(world.actions.advance(action.id), cancelled);
});

test("a failed world event leaves a blocked action at the failure time", () => {
  const { world, home, actor, move } = makeWorld();
  world.events.registerHandler("failure", { execute: () => { throw new Error("Route update failed."); } });
  world.events.schedule({ type: "failure", kind: "scheduled", dueAt: 30 });
  const action = world.actions.begin(move);
  const result = world.actions.advance(action.id);
  assert.equal(result.status, "blocked");
  assert.equal(result.elapsedSeconds, 30);
  assert.equal(world.entities.get(actor.id)?.locationId, home.id);
});

test("existing saves without action state can start an action", () => {
  const { world, move } = makeWorld();
  const snapshot = world.exportSnapshot();
  delete snapshot.actions;
  const restored = WorldState.fromSnapshot(snapshot);
  assert.equal(restored.actions.begin(move).id, "action-1");
});
