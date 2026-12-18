import assert from "node:assert/strict";
import { test } from "node:test";

import { TIME } from "../engine/clock.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";

// Time zero is 09:00 on the world calendar; gossip happens on the hour.
const at = (hh: number, mm = 0) => (hh - 9) * TIME.HOUR + mm * TIME.MINUTE;
const RED_TIDE = "The beach is closing for a red tide.", FILM = "The beach is closing for a film shoot.";

function setup() {
  const world = new WorldState({ name: "Social", startDate: "2027-04-01T09:00:00Z" });
  const place = (name: string, parent: string | null) => world.entities.create({ name, type: EntityType.LOCATION, currentTime: 0, locationId: parent }).id;
  const region = place("Sinnoh", null), sandgem = place("Sandgem", region), jubilife = place("Jubilife", region);
  const lab = place("Lab", sandgem), beach = place("Beach", sandgem), cafe = place("Cafe", sandgem), office = place("Office", jubilife);
  const human = (name: string, where: string) => world.entities.create({ name, type: EntityType.HUMAN, currentTime: 0, locationId: where }).id;
  const player = human("Rowan", lab), elm = human("Elm", lab), lifeguard = human("Lifeguard", beach), fisher = human("Fisher", beach);
  const barista = human("Barista", cafe), supervisor = human("Supervisor", office), clerk = human("Clerk", office);
  world.setPlayer(player);
  return { world, simulation: new SimulationCoordinator(world), region, sandgem, jubilife, lab, beach, cafe, office, player, elm, lifeguard, fisher, barista, supervisor, clerk };
}
const name = (world: WorldState, id: string | null) => id === null ? null : world.entities.get(id)!.name;

test("ties are directional, and so is regard", () => {
  const s = setup();
  const { world } = s;
  world.social.tie(s.elm, s.lifeguard, { kind: "friend", closeness: 70 });
  world.social.tie(s.lifeguard, s.elm, { kind: "acquaintance", closeness: 20 });
  world.social.tie(s.elm, s.barista, { kind: "colleague", closeness: 40 });
  assert.deepEqual(world.social.network(s.elm).map(t => [name(world, t.toId), t.kind, t.closeness]), [["Lifeguard", "friend", 70], ["Barista", "colleague", 40]]);
  assert.equal(world.social.getTie(s.lifeguard, s.elm)!.kind, "acquaintance");
  assert.equal(world.social.getTie(s.barista, s.elm), undefined);
  assert.equal(world.social.view(s.elm, s.lifeguard).disposition.band, "neutral", "a tie is not regard; regard comes from memories");
  assert.throws(() => world.social.tie(s.elm, s.elm, { kind: "friend", closeness: 50 }), /Invalid tie/);
});

test("a rumor travels along ties, and different people end up believing different things", () => {
  const s = setup();
  const { world, simulation } = s;
  world.psychology.establish(s.barista, { beliefs: [{ topic: "beach", text: FILM, confidence: 55 }] });
  world.knowledge.scheduleObservation(s.lifeguard, s.beach, at(9, 30), { topic: "beach", text: RED_TIDE });
  world.social.tie(s.lifeguard, s.fisher, { kind: "friend", closeness: 60 });
  world.social.tie(s.fisher, s.barista, { kind: "friend", closeness: 60 });
  world.social.tie(s.barista, s.elm, { kind: "friend", closeness: 50 });
  world.social.tie(s.fisher, s.lifeguard, { kind: "friend", closeness: 60 });
  world.social.newsworthy("beach");

  simulation.advanceTo(at(10, 30));
  assert.equal(world.psychology.belief(s.fisher, "beach")!.text, RED_TIDE);
  assert.equal(world.psychology.belief(s.fisher, "beach")!.confidence, 60);
  world.entities.move(s.fisher, s.cafe, at(10, 30));
  world.entities.move(s.elm, s.cafe, at(10, 30));
  simulation.advanceTo(at(12, 30));

  // Fisher heard it from the lifeguard; the barista, a telling further on, believes it less than their own idea.
  const barista = world.social.accounts(s.barista, "beach");
  assert.deepEqual(barista.map(a => [a.text, a.confidence, a.held]), [[FILM, 55, true], [RED_TIDE, 50, false]]);
  assert.deepEqual(barista[1]!.chains[0]!.map(step => [step.kind, name(world, step.by)]), [["told", "Fisher"], ["told", "Lifeguard"], ["witnessed", "Lifeguard"]]);
  // The barista passes on their own account, so Elm hears the other story.
  assert.equal(world.psychology.belief(s.elm, "beach")!.text, FILM);
  assert.deepEqual(world.social.accounts(s.elm, "beach")[0]!.chains[0]!.map(step => [step.kind, name(world, step.by)]), [["told", "Barista"], ["prior", "Barista"]]);
  assert.equal(world.psychology.belief(s.fisher, "beach")!.text, RED_TIDE);
  // Nobody repeats the same thing to the same person.
  assert.deepEqual(world.social.getTellings().map(t => [name(world, t.by), name(world, t.to), t.hops]),
    [["Lifeguard", "Fisher", 1], ["Fisher", "Barista", 2], ["Barista", "Elm", 1]]);
});

test("talkative people tell more people; principled people hold back on what they doubt; nobody gossips at night", () => {
  const s = setup();
  const { world, simulation } = s;
  world.humanRoutines.setProfile(s.lifeguard, "lifeguard", { extraversion: 90 });
  world.humanRoutines.setProfile(s.fisher, "fisher", { extraversion: 10, integrity: 100 });
  for (const who of [s.elm, s.barista]) world.entities.move(who, s.beach, 0);
  world.knowledge.scheduleObservation(s.lifeguard, s.beach, at(9, 30), { topic: "beach", text: RED_TIDE });
  world.social.tie(s.lifeguard, s.fisher, { kind: "acquaintance", closeness: 20 });
  world.social.tie(s.fisher, s.elm, { kind: "friend", closeness: 50 });
  world.social.tie(s.fisher, s.barista, { kind: "family", closeness: 90 });
  world.social.newsworthy("beach");
  simulation.advanceTo(at(12));
  // The lifeguard tells even an acquaintance. The fisher believes it only at 60, below their bar.
  assert.deepEqual(world.social.getTellings().map(t => [name(world, t.by), name(world, t.to)]), [["Lifeguard", "Fisher"]]);
  assert.equal(world.psychology.belief(s.elm, "beach"), undefined);

  const late = setup();
  late.world.knowledge.scheduleObservation(late.lifeguard, late.beach, at(20, 30), { topic: "beach", text: RED_TIDE });
  late.world.social.tie(late.lifeguard, late.fisher, { kind: "friend", closeness: 90 });
  late.simulation.advanceTo(at(20, 15));
  late.world.social.newsworthy("beach");
  late.simulation.advanceTo(at(7) + TIME.DAY);
  assert.equal(late.world.social.getTellings().length, 0);
  late.simulation.advanceTo(at(8, 1) + TIME.DAY);
  assert.equal(late.world.social.getTellings().length, 1, "it waits for morning");
});

test("hearsay about a deed shapes reputation where it has spread, not elsewhere", () => {
  const s = setup();
  const { world, simulation } = s;
  world.entities.move(s.elm, s.beach, 0);
  const deed = { agentId: s.fisher, value: "nature", effect: "violates" as const };
  world.knowledge.scheduleObservation(s.lifeguard, s.beach, at(9, 30), { topic: "campfire", text: "Fisher left a campfire burning in the dunes.", deed });
  world.social.tie(s.lifeguard, s.elm, { kind: "friend", closeness: 70 });
  world.social.tie(s.lifeguard, s.fisher, { kind: "friend", closeness: 70 });
  world.social.newsworthy("campfire");
  simulation.advanceTo(at(10, 30));

  assert.deepEqual(world.social.getTellings().map(t => name(world, t.to)), ["Elm"], "not to the fisher's face");
  assert.equal(world.psychology.disposition(s.lifeguard, s.fisher).regard, -50, "seen firsthand");
  assert.equal(world.psychology.disposition(s.elm, s.fisher).regard, -15, "only heard, at 60% belief: 30% weight");
  assert.equal(world.psychology.disposition(s.elm, s.lifeguard).regard, 0, "the teller is not blamed");

  const sandgem = world.social.reputation(s.fisher, s.sandgem);
  assert.deepEqual([sandgem.members, sandgem.aware, sandgem.regard, sandgem.band], [3, 2, -32, "wary"]);
  assert.deepEqual(world.social.reputation(s.fisher, s.sandgem, "nature").regard, -32);
  assert.deepEqual(world.social.reputation(s.fisher, s.sandgem, "honesty").regard, 0);
  const jubilife = world.social.reputation(s.fisher, s.jubilife);
  assert.deepEqual([jubilife.members, jubilife.aware, jubilife.band], [2, 0, "neutral"]);
});

test("evidence convinces more than telling, can be handed on, and is shown when the topic comes up", () => {
  const s = setup();
  const { world, simulation } = s;
  world.psychology.establish(s.barista, { beliefs: [{ topic: "beach", text: FILM, confidence: 55 }] });
  world.entities.move(s.elm, s.cafe, 0);
  world.social.createEvidence({ id: "tide-notice", kind: "document", description: "The harbor office's red tide notice", holderId: s.elm, claim: { topic: "beach", text: RED_TIDE } });
  assert.throws(() => world.social.present("tide-notice", s.clerk), /face to face/);
  world.social.present("tide-notice", s.barista);
  assert.deepEqual(world.social.accounts(s.barista, "beach").map(a => [a.text, a.confidence, a.held]), [[RED_TIDE, 85, true], [FILM, 55, false]]);
  assert.deepEqual(world.social.accounts(s.barista, "beach")[0]!.chains[0]!.map(x => [x.kind, name(world, x.by)]), [["shown", "Elm"]]);

  world.social.handOver("tide-notice", s.barista);
  world.entities.move(s.clerk, s.cafe, 0);
  world.social.tie(s.barista, s.clerk, { kind: "friend", closeness: 80 });
  world.social.newsworthy("beach");
  simulation.advanceTo(at(10, 1));
  const notice = world.social.getEvidence("tide-notice")!;
  assert.deepEqual(notice.shown.map(x => [name(world, x.by), name(world, x.to)]), [["Elm", "Barista"], ["Barista", "Clerk"]]);
  assert.equal(world.psychology.belief(s.clerk, "beach")!.confidence, 85);
  assert.equal(world.social.getTellings().length, 0, "shown, not told");
});

test("gossip, reloads and stepping all give the same history", () => {
  const build = () => {
    const s = setup();
    s.world.knowledge.scheduleObservation(s.lifeguard, s.beach, at(9, 30), { topic: "beach", text: RED_TIDE });
    for (const [a, b] of [[s.lifeguard, s.fisher], [s.fisher, s.lifeguard]] as const) s.world.social.tie(a, b, { kind: "friend", closeness: 60 });
    s.world.social.tie(s.fisher, s.barista, { kind: "friend", closeness: 60 });
    s.world.humanRoutines.scheduleDaily(s.fisher, [{ timeOfDay: 10 * TIME.HOUR + 30 * TIME.MINUTE, locationId: s.cafe, activity: "Coffee" }]);
    s.world.social.newsworthy("beach");
    return s;
  };
  const straight = build();
  straight.simulation.advanceTo(at(14));
  const stepped = build();
  for (let t = 0; t <= at(10, 20); t += 7 * TIME.MINUTE) stepped.simulation.advanceTo(t);
  const reloaded = WorldState.fromSnapshot(JSON.parse(stepped.world.toJSON()));
  new SimulationCoordinator(reloaded).advanceTo(at(14));
  const shape = (w: WorldState) => w.social.getTellings().map(t => [w.entities.get(t.by)!.name, w.entities.get(t.to)!.name, t.at, t.hops]);
  assert.deepEqual(shape(reloaded), shape(straight.world));
  assert.equal(shape(reloaded).length, 2);
  const saved = JSON.parse(reloaded.toJSON());
  saved.social.ties[0].closeness = 101;
  assert.throws(() => WorldState.fromSnapshot(saved), /Invalid saved tie/);
});
