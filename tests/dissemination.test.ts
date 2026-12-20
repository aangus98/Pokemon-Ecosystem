import assert from "node:assert/strict";
import { test } from "node:test";

import { TIME } from "../engine/clock.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";

const MIDNIGHT = 15 * TIME.HOUR; // the first midnight after 09:00 on day zero
const HYPOTHESES = [
  { id: "raises", statement: "Boat traffic raises Wingull counts.", predicts: "higher" as const },
  { id: "lowers", statement: "Boat traffic lowers Wingull counts.", predicts: "lower" as const }
];

function setup(seed = 101) {
  const world = new WorldState({ name: "Dissemination", startDate: "2027-04-01T09:00:00Z", seed });
  const place = (name: string) => world.entities.create({ name, type: EntityType.LOCATION, currentTime: 0 }).id;
  const station = place("Coastal Station"), city = place("City University"), harbour = place("Harbour"), market = place("Market");
  const person = (name: string, at: string) => world.entities.create({ name, type: EntityType.HUMAN, currentTime: 0, locationId: at }).id;
  const ada = person("Ada", station), bo = person("Bo", station), cy = person("Cy", station), hal = person("Editor Hal", station), gus = person("Director Gus", station);
  const dee = person("Dee", city), una = person("Director Una", city), rev1 = person("Reviewer Ro", city), rev2 = person("Reviewer Sol", city);
  const eli = person("Eli", harbour), jo = person("Jo", market), kim = person("Kim", market);
  world.setPlayer(ada);
  for (const r of [rev1, rev2]) world.education.background(r, "research-design", { practiceHours: 1500, studyHours: 750, note: "Senior scientist (authored)." });
  world.institutions.register({ id: "station", name: "Coastal Station", directorId: gus, payerId: gus, members: [ada, bo, cy], editors: [hal] });
  world.institutions.register({ id: "university", name: "City University", directorId: una, payerId: una, members: [dee, rev1, rev2] });
  world.social.tie(eli, jo, { kind: "friend", closeness: 90 });
  world.social.tie(eli, kim, { kind: "acquaintance", closeness: 20 });
  const run = (id: string, investigatorId: string, effect: number, team: string[] = []) => {
    world.science.plan({ id, investigatorId, team, question: "Does boat traffic change Wingull counts?", measure: "Wingull seen in a 10-minute scan",
      control: "quiet", treatment: "boats", design: "controlled", sampling: "random", perGroup: 6, margin: 2, hypotheses: HYPOTHESES });
    for (let i = 0; i < 12; i++) {
      const group = world.science.assign(id, `${id}-${i}`);
      world.science.record(id, { observerId: investigatorId, unitId: `${id}-${i}`, group, value: 12 + (group === "boats" ? effect : 0) + (i % 3) });
    }
    return world.science.conclude(id, investigatorId);
  };
  const publish = (studyId: string, authors: string[], claims: Record<string, "supported" | "contradicted">) => {
    const m = world.institutions.submit({ studyId, venueId: "station", authors, claims });
    world.institutions.assignReviewers(m.id, hal, [rev1, rev2]);
    world.institutions.review(m.id, rev1); world.institutions.review(m.id, rev2);
    return (world.institutions.decideManuscript(m.id, hal) as { id: string }).id;
  };
  return { world, station, city, harbour, market, ada, bo, cy, hal, gus, dee, una, eli, jo, kim, run, publish, until: (t: number) => new SimulationCoordinator(world).advanceTo(t) };
}

test("a private finding stays with those who were told on purpose", () => {
  const { world, ada, bo, cy, dee, run, until } = setup();
  world.social.tie(bo, cy, { kind: "colleague", closeness: 95 });
  run("boats", ada, -6, [bo]);
  assert.equal(world.dissemination.knows(bo, "finding:boats")!.via, "team");
  assert.equal(world.dissemination.knows(cy, "finding:boats"), null);
  until(30 * TIME.DAY);
  assert.equal(world.dissemination.knows(cy, "finding:boats"), null, "a close colleague in the same building does not hear it as gossip");

  assert.throws(() => world.dissemination.share(bo, dee, "finding:boats"), /not here/);
  assert.throws(() => world.dissemination.share(cy, dee, "finding:boats"), /do not know/);
  world.dissemination.share(bo, cy, "finding:boats");
  world.dissemination.write(cy, dee, "finding:boats");
  until(32 * TIME.DAY);
  assert.equal(world.dissemination.knows(dee, "finding:boats"), null, "the letter is still in the post");
  until(34 * TIME.DAY);
  assert.equal(world.dissemination.knows(dee, "finding:boats")!.via, "letter");
  assert.deepEqual(world.dissemination.trace(dee, "finding:boats").map(s => [world.entities.get(s.personId)!.name, s.via]),
    [["Dee", "letter"], ["Cy", "in person"], ["Bo", "team"]]);
});

test("a publication reaches people through seminars, journals, notices and conversation, each at its own pace", () => {
  const { world, harbour, market, ada, bo, cy, dee, una, eli, jo, kim, run, publish, until } = setup();
  world.dissemination.subscribe("university", "station", una);
  run("boats", ada, -6, [bo]);
  const pub = publish("boats", [ada, bo], { lowers: "supported", raises: "contradicted" }), subject = `publication:${pub}` as const;
  world.dissemination.announce(pub, ada, harbour);
  assert.equal(world.dissemination.knows(ada, subject)!.via, "author");
  assert.equal(world.dissemination.knows(cy, subject), null, "published is not yet heard of");

  until(MIDNIGHT);
  assert.equal(world.dissemination.knows(eli, subject)!.via, "notice");
  assert.equal(world.dissemination.knows(cy, subject), null);
  until(2 * TIME.DAY + MIDNIGHT);
  assert.equal(world.dissemination.knows(cy, subject)!.via, "seminar");
  assert.equal(world.dissemination.knows(dee, subject), null, "the journal has not arrived");
  until(14 * TIME.DAY + MIDNIGHT);
  assert.equal(world.dissemination.knows(dee, subject)!.via, "journal");

  assert.equal(world.dissemination.awareness(subject, market).aware, 0);
  world.entities.update(eli, { locationId: market }, world.getTime());
  until(30 * TIME.DAY + MIDNIGHT);
  const heard = world.dissemination.knows(jo, subject)!;
  assert.deepEqual([heard.via, heard.fromId], ["conversation", eli]);
  assert.equal(world.dissemination.knows(kim, subject), null, "not close enough to be told");
  assert.deepEqual(world.dissemination.awareness(subject, market), { present: 3, aware: 2, share: 2 / 3 });
});

test("a later change to the record travels no faster, and the old version is believed until it arrives", () => {
  const { world, harbour, ada, cy, eli, jo, run, publish, until } = setup();
  run("claim", ada, 6);
  const pub = publish("claim", [ada], { raises: "supported", lowers: "contradicted" }), subject = `publication:${pub}` as const;
  world.dissemination.announce(pub, ada, harbour);
  until(3 * TIME.DAY);
  assert.equal(world.dissemination.knows(eli, subject)!.content.status, "published");

  run("rep-1", cy, -6); world.institutions.registerReplication("claim", "rep-1");
  run("rep-2", eli, -6); world.institutions.registerReplication("claim", "rep-2");
  const d = world.institutions.dispute({ publicationId: pub, raisedBy: cy, kind: "replication", grounds: "Two replications disagree." });
  world.institutions.resolveDispute(d.id, world.institutions.getInstitution("station")!.editors[0]!);
  assert.equal(world.dissemination.knows(ada, subject)!.content.status, "contested", "authors know at once");
  assert.equal(world.dissemination.knows(cy, subject)!.version, 1);

  until(5 * TIME.DAY + MIDNIGHT);
  assert.equal(world.dissemination.knows(cy, subject)!.content.status, "contested", "the next seminar carries it");
  const stale = world.dissemination.knows(eli, subject)!;
  assert.deepEqual([stale.content.status, stale.outdated], ["published", true], "the harbour notice still shows the old version");

  world.entities.update(jo, { locationId: world.entities.get(cy)!.locationId! }, world.getTime());
  world.dissemination.share(cy, jo, subject);
  world.entities.update(jo, { locationId: harbour }, world.getTime());
  world.dissemination.share(jo, eli, subject);
  assert.equal(world.dissemination.knows(eli, subject)!.outdated, false);

  const copy = WorldState.fromSnapshot(JSON.parse(world.toJSON()));
  assert.deepEqual(copy.dissemination.audience(subject), world.dissemination.audience(subject));
  assert.deepEqual(copy.dissemination.knows(eli, subject), world.dissemination.knows(eli, subject));
});
