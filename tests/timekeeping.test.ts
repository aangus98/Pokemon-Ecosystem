import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { mock, test } from "node:test";

import { TIME } from "../engine/clock.js";
import { createModuleManifest } from "../engine/modules.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType } from "../engine/types.js";
import { TransactionalGateway } from "../engine/gateway/executor.js";
import type { GatewayProposal, PlayerIntent } from "../engine/gateway/contracts.js";
import { inspectSnapshot } from "../saves/persistence/contracts.js";
import { SqliteCampaignRepository } from "../saves/persistence/sqlite-repository.js";
import { WorldState } from "../saves/worldstate.js";
import type { WorldSnapshot } from "../saves/worldstate.js";

const at = (world: WorldState) => world.getCurrentDate().toISOString().slice(0, 16);

/** A small living town: hourly weather, daily markets and monthly development. */
function town(seed = 11, startDate = "2027-04-01T09:00:00Z") {
  const world = new WorldState({ name: "Adaptive time", startDate, seed });
  const delta = world.entities.create({ name: "Reed Basin", type: EntityType.LOCATION, currentTime: 0 }).id;
  const place = world.entities.create({ name: "Reedham", type: EntityType.LOCATION, currentTime: 0, locationId: delta }).id;
  world.regions.register({ id: "reeds", rootId: delta, climate: "monsoon" });
  world.markets.openMarket({ id: "reedham", placeId: place, residents: 500, labourForce: 55, wage: 10, stock: { grain: 2_000, produce: 600 } });
  world.markets.addProducer({ id: "reed-farm", marketId: "reedham", name: "Reedham Farm", kind: "farm", good: "grain", capacityPerDay: 300, workersNeeded: 12, capital: 3_000 });
  world.development.settle(place, { population: 500, homes: 300, marketId: "reedham" });
  return world;
}

test("spans follow the calendar: months clamp to the month's end, years respect leap days, the time of day is kept", () => {
  const world = new WorldState({ name: "Calendar", startDate: "2028-01-31T18:30:00Z", seed: 1 }), sim = new SimulationCoordinator(world);
  const step = (request: Parameters<SimulationCoordinator["advance"]>[0]) => { const e = sim.advance(request); return [at(world), e.label]; };
  assert.deepEqual(step({ kind: "span", unit: "minute", count: 30 }), ["2028-01-31T19:00", "30 minutes, to 31 January 2028 19:00"]);
  assert.deepEqual(step({ kind: "span", unit: "hour" }), ["2028-01-31T20:00", "1 hour, to 31 January 2028 20:00"]);
  sim.advance({ kind: "until", date: "2028-01-31T23:59:00Z" });
  assert.equal(at(world), "2028-01-31T23:59");
  const w2 = new WorldState({ name: "Calendar", startDate: "2028-01-31T18:30:00Z", seed: 1 }), s2 = new SimulationCoordinator(w2);
  s2.advance({ kind: "span", unit: "month" });
  assert.equal(at(w2), "2028-02-29T18:30", "31 January plus a month, in a leap year");
  s2.advance({ kind: "span", unit: "year" });
  assert.equal(at(w2), "2029-02-28T18:30", "29 February plus a year");
  s2.advance({ kind: "span", unit: "month", count: 12 });
  assert.equal(at(w2), "2030-02-28T18:30");
  s2.advance({ kind: "span", unit: "week", count: 2 });
  assert.equal(at(w2), "2030-03-14T18:30");
  s2.advance({ kind: "span", unit: "day", count: 3 });
  assert.equal(at(w2), "2030-03-17T18:30");
  const log = w2.timekeeping.history();
  assert.deepEqual(log.map(e => [e.seq, e.label, e.stopped]), [
    [1, "1 month, to 29 February 2028 18:30", "reached"], [2, "1 year, to 28 February 2029 18:30", "reached"],
    [3, "12 months, to 28 February 2030 18:30", "reached"], [4, "2 weeks, to 14 March 2030 18:30", "reached"], [5, "3 days, to 17 March 2030 18:30", "reached"]]);
  assert.equal(w2.timekeeping.elapsed(), w2.getTime());
  for (const bad of [{ kind: "span", unit: "day", count: 0 }, { kind: "span", unit: "day", count: 1001 }, { kind: "span", unit: "day", count: 1.5 }, { kind: "span", unit: "fortnight" }, { kind: "until", date: "2020-01-01T00:00:00Z" }, { kind: "until", date: "soon" }, { kind: "sometime" }])
    assert.throws(() => s2.advance(bad as never), /count|unit|past|ISO|kind/);
  assert.equal(w2.timekeeping.history().length, 5, "a refused request advances nothing and logs nothing");
});

test("a year skipped in one command leaves the world exactly as a year taken a day or a month at a time", () => {
  const base = town().exportSnapshot();
  const once = WorldState.fromSnapshot(structuredClone(base)), daily = WorldState.fromSnapshot(structuredClone(base)), monthly = WorldState.fromSnapshot(structuredClone(base));
  const one = new SimulationCoordinator(once).advance({ kind: "span", unit: "year" });
  assert.equal(at(once), "2028-04-01T09:00");
  assert.equal(one.stopped, "reached");
  assert.equal(one.routine, 366 * 24 + 366 * 2, "hourly weather plus daily markets and development, across a leap day");
  const sd = new SimulationCoordinator(daily);
  for (let i = 0; i < 366; i++) sd.advance({ kind: "span", unit: "day" });
  const sm = new SimulationCoordinator(monthly);
  for (let i = 0; i < 12; i++) sm.advance({ kind: "span", unit: "month" });
  const strip = (w: WorldState) => { const { timekeeping: _t, ...rest } = w.exportSnapshot(); return rest; };
  assert.deepEqual(strip(daily), strip(once), "366 daily steps");
  assert.deepEqual(strip(monthly), strip(once), "12 monthly steps");
  assert.equal(daily.timekeeping.history().length, 366);
  assert.equal(daily.timekeeping.history().reduce((s, e) => s + e.routine, 0), one.routine, "the same ticks ran");
  assert.ok(once.development.chronicle({}).length > 0, "and the year has a history");
});

test("long skips stay cheap: routine ticks are tallied, not stored, and no longer hit the runaway-event limit", () => {
  const world = town(), sim = new SimulationCoordinator(world);
  const entry = sim.advance({ kind: "span", unit: "year", count: 2 });
  assert.equal(entry.routine, 731 * 26, "over 10,000 events in one command");
  assert.equal(entry.recorded, 0, "none of them added to the event history");
  const tally = world.events.getRoutineTally();
  assert.deepEqual(tally.map(t => [t.type, t.completed]), [["development.day", 731], ["markets.day", 731], ["regions.hour", 731 * 24]]);
  assert.equal(tally.find(t => t.type === "regions.hour")!.lastAt, world.getTime());
  const events = world.exportSnapshot().events;
  assert.ok(JSON.stringify(events).length < 2_000, `the saved event queue stays small (${JSON.stringify(events).length} bytes)`);
  // Non-routine events still count towards the limit and still enter history.
  for (let i = 0; i < 3; i++) world.events.schedule({ type: "survey-reminder", kind: "scheduled", dueAt: world.getTime() + (i + 1) * TIME.HOUR });
  sim.registerEventHandler("survey-reminder", { execute: () => {} });
  assert.equal(sim.advance({ kind: "span", unit: "day" }).recorded, 3);
  assert.equal(world.events.getHistory().length, 3);
});

test("advancing to the next event stops after a notice for the player, before a decision, or at the next named event", () => {
  const world = town(), sim = new SimulationCoordinator(world);
  sim.registerEventHandler("letter", { execute: () => {} });
  sim.registerEventHandler("summons", { execute: () => {} });
  world.events.schedule({ type: "letter", kind: "scheduled", dueAt: 10 * TIME.DAY + 3 * TIME.HOUR, priority: 1, requiresPlayer: true });
  world.events.schedule({ type: "summons", kind: "scheduled", dueAt: 40 * TIME.DAY, priority: 3, requiresPlayer: true });
  const letter = sim.advance({ kind: "next-event" });
  assert.equal(letter.stopped, "notable");
  assert.deepEqual([letter.event?.type, letter.to], ["letter", 10 * TIME.DAY + 3 * TIME.HOUR]);
  assert.equal(letter.label, "until the next event for the player (within 1 year), to 1 April 2028 09:00");
  const market = sim.advance({ kind: "next-event", types: ["markets"] });
  assert.deepEqual([market.stopped, market.event?.type, at(world)], ["notable", "markets.day", "2027-04-12T00:00"], "the next market day, at midnight");
  const quiet = sim.advance({ kind: "next-event", within: { unit: "week" } });
  assert.deepEqual([quiet.stopped, quiet.event, at(world)], ["reached", undefined, "2027-04-19T00:00"], "nothing for the player within a week");
  const summons = sim.advance({ kind: "next-event" });
  assert.deepEqual([summons.stopped, summons.event?.type, summons.to], ["decision", "summons", 40 * TIME.DAY]);
  assert.equal(world.events.getPending().some(e => e.type === "summons"), true, "time stops before the decision; the player still makes it");
  sim.acknowledgeEvent(summons.event!.id);
  assert.equal(sim.advance({ kind: "span", unit: "day" }).stopped, "reached");
});

test("no time passes while nobody plays: the world moves only on a command, never by the wall clock", () => {
  const world = town(), sim = new SimulationCoordinator(world);
  sim.advance({ kind: "span", unit: "day" });
  const before = world.toJSON();
  mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"] });
  try {
    mock.timers.tick(90 * 24 * 3600 * 1000);
    assert.equal(world.toJSON(), before, "ninety real days later, nothing has changed");
    assert.equal(world.getTime(), TIME.DAY);
  } finally { mock.timers.reset(); }
  // Nothing in the simulation reads the wall clock or schedules work on a timer.
  const files = (dir: string): string[] => readdirSync(dir).flatMap(f => { const p = `${dir}/${f}`; return statSync(p).isDirectory() ? files(p) : p.endsWith(".ts") ? [p] : []; });
  const root = new URL("..", import.meta.url).pathname;
  const offenders = ["engine", "systems", "saves", "scenarios"].flatMap(d => files(`${root}${d}`))
    .filter(p => !p.includes("/engine/service/") && !p.includes("/engine/client/"))
    .filter(p => /\b(setTimeout|setInterval|setImmediate|Date\.now|performance\.now)\s*\(/.test(readFileSync(p, "utf8")));
  assert.deepEqual(offenders, []);
});

test("players can wait by the calendar through the gateway, and the advance log and routine tally survive a reload", async () => {
  const scope = { campaignId: "calendar", timelineId: "main" };
  const w = new WorldState({ name: "Calendar wait", startDate: "2031-01-31T08:00:00Z", seed: "calendar", configuration: { modules: createModuleManifest([]) } });
  const home = w.entities.create({ name: "Lodge", type: EntityType.LOCATION, currentTime: 0 });
  const p = w.entities.create({ name: "Walker", type: EntityType.HUMAN, locationId: home.id, currentTime: 0 }); w.setPlayer(p.id);
  const db = new DatabaseSync(":memory:");
  try {
    const repo = new SqliteCampaignRepository(db);
    await repo.initialize({ ...scope, name: "Calendar", snapshot: inspectSnapshot(JSON.stringify(new SimulationCoordinator(w).checkpoint())) });
    const proposals = new Map<string, GatewayProposal>(), gateway = new TransactionalGateway(repo, { load: async (_r, id) => proposals.get(id) ?? null });
    const context = { ...scope, playerId: p.id, playerAvailable: true, currentRevision: 0 };
    const run = async (intent: PlayerIntent, id: string, revision: number) => {
      proposals.set(id, { ...scope, version: 1, kind: "propose", proposalId: id, expectedRevision: revision, intent });
      return gateway.execute({ ...scope, version: 1, kind: "execute", commandId: id, proposalId: id, expectedRevision: revision }, { ...context, currentRevision: revision, approval: { ...scope, playerId: p.id, proposalId: id, expectedRevision: revision, intent } });
    };
    assert.equal((await run({ kind: "advance_time", unit: "month", count: 1 }, "month", 0)).status, "committed");
    const saved = JSON.parse((await repo.load(scope))!.snapshot.json) as WorldSnapshot;
    assert.equal(new Date(Date.parse(saved.clock.startDate) + saved.clock.currentTime * 1000).toISOString(), "2031-02-28T08:00:00.000Z");
    const bad = await run({ kind: "advance_time", unit: "decade", count: 1 } as never, "decade", 1);
    assert.equal(bad.status, "rejected");
  } finally { db.close(); }

  const world = town(), sim = new SimulationCoordinator(world);
  sim.advance({ kind: "span", unit: "month" });
  const copy = WorldState.fromSnapshot(JSON.parse(world.toJSON()));
  assert.deepEqual(copy.timekeeping.history(), world.timekeeping.history());
  assert.deepEqual(copy.events.getRoutineTally(), world.events.getRoutineTally());
  new SimulationCoordinator(copy).advance({ kind: "span", unit: "month" });
  sim.advance({ kind: "span", unit: "month" });
  const { timekeeping: _a, ...a } = copy.exportSnapshot(), { timekeeping: _b, ...b } = world.exportSnapshot();
  assert.deepEqual(a, b, "the reloaded world goes on exactly as the original");
  const broken = JSON.parse(world.toJSON()) as WorldSnapshot;
  broken.events.routine![0]!.completed = -1;
  assert.throws(() => WorldState.fromSnapshot(broken), /routine event tally/);
  const reordered = JSON.parse(world.toJSON()) as WorldSnapshot;
  reordered.timekeeping!.log[1] = { ...reordered.timekeeping!.log[1]!, seq: 5 };
  assert.throws(() => WorldState.fromSnapshot(reordered), /timekeeping log/);
});
