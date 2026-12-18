import assert from "node:assert/strict";
import { test } from "node:test";

import { TIME } from "../engine/clock.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType, SimulationTier } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";

// Time zero is 09:00 on the world calendar.
const at = (hh: number, mm = 0) => (hh - 9) * TIME.HOUR + mm * TIME.MINUTE;

function setup() {
  const world = new WorldState({ name: "Agency", startDate: "2027-04-01T09:00:00Z" });
  const place = (name: string, parent: string | null) => world.entities.create({ name, type: EntityType.LOCATION, currentTime: 0, locationId: parent }).id;
  const region = place("Sinnoh", null), town = place("Sandgem", region), city = place("Jubilife", region);
  const lab = place("Lab", town), beach = place("Beach", town), office = place("Regional office", city), far = place("Far away", null);
  const human = (name: string, where: string) => world.entities.create({ name, type: EntityType.HUMAN, currentTime: 0, locationId: where }).id;
  const player = human("Rowan", lab), elm = human("Elm", lab), lifeguard = human("Lifeguard", beach), supervisor = human("Supervisor", office);
  world.setPlayer(player);
  world.psychology.establish(elm, { values: { knowledge: 90, honesty: 90 }, goals: [{ id: "grant-report", description: "Finish the grant report", serves: "achievement", priority: 60, deadline: null }] });
  return { world, simulation: new SimulationCoordinator(world), region, town, lab, beach, office, far, player, elm, lifeguard, supervisor };
}
const terms = (description: string, locationId: string, start: number, extra: object = {}) => ({ description, locationId, start, durationSeconds: TIME.HOUR, ...extra });
const decisions = (world: WorldState, npc: string) => world.psychology.recall(npc).filter(m => m.kind === "decision").map(m => m.summary);

test("an agreement goes on the person's agenda and their routine yields to it", () => {
  const s = setup();
  const { world, simulation } = s;
  world.humanRoutines.scheduleDaily(s.elm, [{ timeOfDay: 11 * TIME.HOUR + 30 * TIME.MINUTE, locationId: s.lab, activity: "Paperwork" }]);
  const n = world.agency.propose(s.elm, s.player, terms("Show me the Starly nests", s.beach, at(11), { serves: ["knowledge"] }));
  assert.equal(n.status, "agreed");
  assert.deepEqual(n.rounds.map(r => r.move), ["ask", "accept"]);
  assert.ok(n.rounds[1]!.reasons.some(r => r.kind === "value" && r.ref === "knowledge" && r.weight > 0));
  const c = world.agency.getCommitment(n.commitmentId!)!;
  assert.deepEqual([c.start, c.end, c.locationId, c.source], [at(11), at(12), s.beach, "agreement"]);

  simulation.advanceTo(at(11, 45));
  assert.equal(world.entities.get(s.elm)!.locationId, s.beach, "went where they agreed to be, and stayed despite the routine");
  assert.equal(world.agency.getCommitment(c.id)!.status, "underway");
  assert.match(world.events.getHistory().find(r => r.event.type === "human.daily-routine")!.reason ?? "", /committed to: Show me the Starly nests/);
  simulation.advanceTo(at(12, 1));
  assert.equal(world.agency.getCommitment(c.id)!.status, "done");
  assert.ok(decisions(world, s.elm).some(x => x.startsWith("Agreed to Rowan's request")));
});

test("a busy person counters with their next free time, including around their office hours", () => {
  const s = setup();
  const { world } = s;
  world.agency.oblige(s.elm, { activity: "Teach a class", locationId: s.lab, start: at(11), durationSeconds: TIME.HOUR });
  const n = world.agency.propose(s.elm, s.player, terms("Show me the Starly nests", s.beach, at(11, 30), { serves: ["knowledge"] }));
  assert.equal(n.status, "open");
  assert.equal(n.rounds.at(-1)!.move, "counter_time");
  assert.match(n.rounds.at(-1)!.note, /Busy then \(Teach a class\)/);
  assert.equal(n.onTable!.start, at(12));
  const agreed = world.agency.accept(n.id);
  assert.equal(agreed.status, "agreed");
  assert.equal(world.agency.getCommitment(agreed.commitmentId!)!.start, at(12));

  // Duty sessions of an office take time too, and nobody is booked outside waking hours.
  world.psychology.establish(s.supervisor, { values: { knowledge: 90 } });
  world.tiers.assign({ id: "office", holderId: s.supervisor, title: "Regional supervisor", jurisdictionId: s.region, postId: s.office,
    minimumTier: SimulationTier.LOCAL, workingTier: SimulationTier.LOCAL, sessions: [10 * TIME.HOUR] });
  assert.deepEqual(world.agency.agenda(s.supervisor, at(9), at(9) + TIME.DAY).map(c => [c.source, c.start]), [["duty", at(10)]]);
  assert.equal(world.agency.nextFree(s.supervisor, at(9, 30), TIME.HOUR), at(11));
  assert.equal(world.agency.nextFree(s.supervisor, at(19, 30), TIME.HOUR), at(8) + TIME.DAY);
});

test("an unpersuaded person names a price; the asker's side becomes a real promise", () => {
  const s = setup();
  const { world } = s;
  const n = world.agency.propose(s.elm, s.player, terms("Lend me your bike", s.lab, at(13), { serves: ["autonomy"] }));
  assert.equal(n.rounds.at(-1)!.move, "counter_terms");
  assert.deepEqual(n.onTable!.offer, { description: "Help with: Finish the grant report", serves: [], advancesGoalIds: ["grant-report"] });
  const agreed = world.agency.accept(n.id);
  assert.equal(agreed.status, "agreed");
  const promise = world.relationships.getPromise(agreed.promiseId!)!;
  assert.deepEqual([promise.makerId, promise.recipientId, promise.description, promise.status], [s.player, s.elm, "Help with: Finish the grant report", "pending"]);
  assert.ok(decisions(world, s.elm).some(x => x.includes("in return for help with: Finish the grant report")));
});

test("people refuse in character, and stop bargaining after a few rounds", () => {
  const s = setup();
  const { world } = s;
  const refused = world.agency.propose(s.elm, s.player, terms("Fake the survey numbers", s.lab, at(10), { offends: ["honesty"] }));
  assert.equal(refused.status, "refused");
  assert.ok(refused.rounds.at(-1)!.reasons.some(r => r.kind === "value" && r.ref === "honesty" && r.weight < 0));
  assert.ok(decisions(world, s.elm).some(x => x.startsWith("Refused Rowan's request (Fake the survey numbers)")));

  const ask = terms("Lend me your bike", s.lab, at(13), { serves: ["autonomy"] });
  const n = world.agency.propose(s.elm, s.player, ask);
  for (let i = 0; i < 2; i++) assert.equal(world.agency.counter(n.id, ask).status, "open");
  const last = world.agency.counter(n.id, ask);
  assert.equal(last.status, "refused");
  assert.equal(last.rounds.at(-1)!.note, "Would not keep going round on it.");
  assert.throws(() => world.agency.counter(n.id, ask), /not open/);
  // Asking is face to face.
  assert.throws(() => world.agency.propose(s.lifeguard, s.player, ask), /face to face/);
});

test("people pursue their own goals and ask each other, with no player involved", () => {
  const s = setup();
  const { world, simulation } = s;
  world.entities.move(s.player, s.far, 0);
  world.psychology.establish(s.lifeguard, { values: { security: 90 }, goals: [{ id: "boat", description: "Get a rescue boat", serves: "security", priority: 70, deadline: null }] });
  world.psychology.establish(s.supervisor, { values: { security: 80 } });
  world.agency.pursue(s.lifeguard, { id: "boat-plan", goalId: "boat", steps: [
    { kind: "work", activity: "Draft the boat request", locationId: s.beach, durationSeconds: 2 * TIME.HOUR, satisfies: "purpose" },
    { kind: "ask", targetId: s.supervisor, terms: terms("Fund a rescue boat", s.office, 0, { serves: ["security"], durationSeconds: 30 * TIME.MINUTE }) }] });

  // Elm wants something the lifeguard will not give.
  world.psychology.addGoal(s.elm, { id: "beach-closed", description: "Close the beach for a survey", serves: "knowledge", priority: 50, deadline: null });
  world.agency.pursue(s.elm, { id: "closure", goalId: "beach-closed", steps: [
    { kind: "ask", targetId: s.lifeguard, terms: terms("Close the beach all week", s.beach, 0, { offends: ["security"] }) }] });

  simulation.advanceTo(at(20));
  const boat = world.agency.getPursuit("boat-plan")!;
  assert.equal(boat.status, "achieved");
  assert.deepEqual(boat.log.map(l => l.outcome), ["Did: Draft the boat request", "Supervisor agreed: Fund a rescue boat"]);
  assert.equal(world.psychology.goals(s.lifeguard).find(g => g.id === "boat")!.status, "achieved");
  assert.equal(world.entities.get(s.lifeguard)!.locationId, s.office, "they went to ask in person");
  assert.equal(world.agency.getNegotiations({ npcId: s.supervisor })[0]!.status, "agreed");

  const closure = world.agency.getPursuit("closure")!;
  assert.equal(closure.status, "failed");
  assert.match(closure.log.at(-1)!.outcome, /^Lifeguard refused: Close the beach all week/);
  assert.equal(world.psychology.goals(s.elm).find(g => g.id === "beach-closed")!.status, "active", "a refusal does not end the goal");
  assert.ok(decisions(world, s.lifeguard).some(x => x.startsWith("Refused Elm's request")));
  assert.equal(world.actions.exportSnapshot().history.length, 0, "the player did nothing");
});

test("a reload mid-plan changes nothing", () => {
  const build = () => {
    const s = setup();
    s.world.psychology.establish(s.lifeguard, { values: { security: 90 }, goals: [{ id: "boat", description: "Get a rescue boat", serves: "security", priority: 70, deadline: null }] });
    s.world.psychology.establish(s.supervisor, { values: { security: 80 } });
    s.world.agency.pursue(s.lifeguard, { id: "boat-plan", goalId: "boat", steps: [
      { kind: "work", activity: "Draft the boat request", locationId: s.beach, durationSeconds: 2 * TIME.HOUR },
      { kind: "work", activity: "Practice drills", locationId: s.beach, durationSeconds: 11 * TIME.HOUR },
      { kind: "ask", targetId: s.supervisor, terms: terms("Fund a rescue boat", s.office, 0, { serves: ["security"] }) }] });
    return s;
  };
  const straight = build();
  straight.simulation.advanceTo(2 * TIME.DAY);
  const resumed = build();
  resumed.simulation.advanceTo(at(10));
  const reloaded = WorldState.fromSnapshot(JSON.parse(resumed.world.toJSON()));
  new SimulationCoordinator(reloaded).advanceTo(2 * TIME.DAY);
  const shape = (w: WorldState) => w.agency.getPursuits().map(p => ({ status: p.status, log: p.log }));
  assert.deepEqual(shape(reloaded), shape(straight.world));
  // The 11-hour drill fits no single waking day, so it waits for the next morning's plan.
  assert.deepEqual(shape(straight.world)[0]!.log.map(l => [l.at, l.outcome.split(":")[0]]), [[at(11), "Did"], [at(8) + TIME.DAY + 11 * TIME.HOUR, "Did"], [at(19) + TIME.DAY, "Supervisor agreed"]]);
  const saved = JSON.parse(reloaded.toJSON());
  saved.agency.commitments[0].end = saved.agency.commitments[0].start;
  assert.throws(() => WorldState.fromSnapshot(saved), /Invalid saved commitment/);
});
