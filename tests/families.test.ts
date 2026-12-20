import assert from "node:assert/strict";
import { test } from "node:test";

import { TIME } from "../engine/clock.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityStatus, EntityType } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";

// Time zero is 09:00 on 1 April 2027.
const START = Date.UTC(2027, 3, 1, 9);
const on = (iso: string) => (Date.parse(`${iso}T00:00:00Z`) - START) / 1000;

function setup(seed = 3) {
  const world = new WorldState({ name: "Families", startDate: "2027-04-01T09:00:00Z", seed });
  const town = world.entities.create({ name: "Brackwater", type: EntityType.LOCATION, currentTime: 0 }).id;
  const human = (name: string) => world.entities.create({ name, type: EntityType.HUMAN, currentTime: 0, locationId: town }).id;
  const mon = (name: string) => world.entities.create({ name, type: EntityType.POKEMON, currentTime: 0, locationId: town }).id;
  const until = (t: number) => new SimulationCoordinator(world).advanceTo(t);
  return { world, f: world.families, town, human, mon, until };
}

/** Two grandparents, their two children with partners, and a grandchild on each side. */
function lineage(s: ReturnType<typeof setup>) {
  const { f, human } = s;
  const ids = Object.fromEntries(["Gran Holt", "Gramps Holt", "Ilse Holt", "Ravi Holt", "Petra Moss", "Theo Lane", "Juno Holt", "Kai Lane", "Odile Lane"].map(n => [n.split(" ")[0]!, human(n)])) as Record<string, string>;
  f.recordPerson(ids.Gran!, { born: "1950-02-03", canBearChildren: true });
  f.recordPerson(ids.Gramps!, { born: "1948-07-19" });
  f.recordPerson(ids.Ilse!, { born: "1975-05-01", canBearChildren: true, parents: [ids.Gran!, ids.Gramps!] });
  f.recordPerson(ids.Ravi!, { born: "1978-09-09", parents: [ids.Gran!, ids.Gramps!] });
  f.recordPerson(ids.Petra!, { born: "1980-01-30", canBearChildren: true });
  f.recordPerson(ids.Theo!, { born: "1974-11-11" });
  f.recordPerson(ids.Juno!, { born: "2004-03-03", parents: [ids.Ravi!, ids.Petra!] });
  f.recordPerson(ids.Kai!, { born: "2002-06-06", canBearChildren: true, parents: [ids.Ilse!, ids.Theo!] });
  f.recordPerson(ids.Odile!, { born: "2012-08-20", parents: [ids.Ilse!] });
  return ids;
}

test("people have birth dates, ages and life stages, and the tree names every kinship", () => {
  const s = setup(), { f } = s, p = lineage(s);
  assert.equal(f.ageOf(p.Gran!), 77);
  assert.equal(f.stageOf(p.Gran!), "elder");
  assert.equal(f.stageOf(p.Odile!), "adolescent");
  assert.equal(f.stageOf(p.Juno!), "adult");
  assert.equal(f.relation(p.Gran!, p.Juno!), "grandparent");
  assert.equal(f.relation(p.Juno!, p.Gran!), "grandchild");
  assert.equal(f.relation(p.Ravi!, p.Ilse!), "sibling");
  assert.equal(f.relation(p.Ravi!, p.Kai!), "parent's sibling");
  assert.equal(f.relation(p.Kai!, p.Ravi!), "sibling's child");
  assert.equal(f.relation(p.Kai!, p.Juno!), "first cousin");
  assert.equal(f.relation(p.Kai!, p.Odile!), "half-sibling");
  assert.equal(f.relation(p.Petra!, p.Gran!), null);
  assert.deepEqual(f.childrenOf(p.Ilse!), [p.Kai, p.Odile]);
  assert.deepEqual(f.ancestors(p.Juno!).sort(), [p.Ravi, p.Petra, p.Gran, p.Gramps].sort());
  assert.deepEqual(f.descendants(p.Gramps!).length, 5);
  const tree = f.tree(p.Juno!, { up: 2, down: 0 });
  assert.equal(tree.born, "2004-03-03");
  assert.deepEqual(tree.parents.map(x => x.name).sort(), ["Petra Moss", "Ravi Holt"]);
  assert.deepEqual(tree.parents.find(x => x.name === "Ravi Holt")!.parents.map(x => x.name).sort(), ["Gramps Holt", "Gran Holt"]);
  assert.throws(() => f.recordPerson(s.human("Late"), { born: "2030-01-01" }), /has been born/);
  assert.throws(() => f.recordPerson(s.human("Young Gran"), { born: "1960-01-01", parents: [p.Juno!] }), /born after/);
  assert.equal(f.person(p.Juno!)!.familyName, "Holt");
  assert.equal("diesAt" in f.person(p.Juno!)!, false, "a person's fate is not shown");
});

test("partnerships are between unpartnered adults who are not close kin", () => {
  const s = setup(), { f } = s, p = lineage(s);
  assert.throws(() => f.partner(p.Odile!, s.human("Unrecorded")), /No birth is recorded/);
  const minorFriend = s.human("Lark Fen"); f.recordPerson(minorFriend, { born: "2011-01-01" });
  assert.throws(() => f.partner(p.Odile!, minorFriend), /Odile Lane is not yet an adult/);
  assert.throws(() => f.partner(p.Ravi!, p.Ilse!), /close kin \(sibling\)/);
  assert.throws(() => f.partner(p.Ravi!, p.Kai!), /close kin \(parent's sibling\)/);
  assert.throws(() => f.partner(p.Gran!, p.Juno!), /close kin \(grandparent\)/);
  const cousins = f.partner(p.Kai!, p.Juno!, { kind: "marriage" });
  assert.equal(cousins.kind, "marriage");
  assert.throws(() => f.partner(p.Kai!, p.Theo!), /Kai Lane already has a partner/);
  assert.equal(f.relation(p.Petra!, p.Ravi!), null, "no partnership was recorded for them");
  assert.equal(s.world.social.getTie(p.Kai!, p.Juno!)!.kind, "family");
  f.separate(cousins.id, "They grew apart.");
  assert.equal(f.activePartnership(p.Kai!), undefined);
  assert.ok(f.events(p.Juno!).some(e => e.kind === "separated" && e.text.endsWith("They grew apart.")));
});

test("a partnership that can bear children has them on dates fixed in advance; one that cannot may adopt", () => {
  const s = setup(), { world, f, human, until } = s;
  const wren = human("Wren Halloway"), ash = human("Ash Ferro");
  f.recordPerson(wren, { born: "1999-05-10", canBearChildren: true });
  f.recordPerson(ash, { born: "1997-02-14" });
  const pair = f.partner(wren, ash, { kind: "marriage" });
  assert.ok(pair.plannedChildren >= 1 && pair.familyName === "Halloway");
  const first = pair.nextBirthAt!;
  until(first - TIME.DAY);
  assert.equal(f.childrenOf(wren).length, 0);
  until(on("2037-04-01"));
  const kids = f.childrenOf(wren);
  assert.equal(kids.length, pair.plannedChildren, `${pair.plannedChildren} planned`);
  assert.equal(f.person(kids[0]!)!.bornAt, first, "born on the date fixed at the start");
  for (const k of kids) {
    const e = world.entities.get(k)!;
    assert.match(e.name, / Halloway$/);
    assert.equal(e.locationId, s.town);
    assert.deepEqual(f.parentsOf(k), [wren, ash]);
    assert.equal(world.social.getTie(ash, k)!.kind, "family");
  }
  if (kids.length > 1) assert.equal(f.relation(kids[0]!, kids[1]!), "sibling");
  assert.ok(f.events(wren).filter(e => e.kind === "born").length === kids.length);

  const sol = human("Sol Brant"), tam = human("Tam Brant");
  f.recordPerson(sol, { born: "1990-01-01" }); f.recordPerson(tam, { born: "1991-01-01" });
  const two = f.partner(sol, tam);
  assert.equal(two.plannedChildren, 0);
  assert.equal(two.nextBirthAt, null);
  const foundling = human("Pip Rowe"); f.recordPerson(foundling, { born: "2033-03-03" });
  f.adopt(foundling, two.id);
  assert.deepEqual(f.parentsOf(foundling), [sol, tam]);
  assert.equal(f.relation(sol, foundling), "parent");
  assert.throws(() => f.adopt(foundling, two.id), /already their child/);
});

test("people come of age and grow old on their birthdays, and die at the end of a fated lifespan", () => {
  const s = setup(), { world, f, human, until } = s;
  const teen = human("Nell Ostrow"); f.recordPerson(teen, { born: "2010-06-15" });
  const elder = human("Oren Vash"), partner = human("Mara Vash");
  f.recordPerson(elder, { born: "1928-01-20" }); f.recordPerson(partner, { born: "1950-04-04" });
  f.partner(elder, partner);
  until(on("2028-06-15") - TIME.HOUR);
  assert.equal(f.stageOf(teen), "adolescent");
  until(on("2028-06-15") + TIME.HOUR);
  assert.equal(f.stageOf(teen), "adult");
  assert.ok(f.events(teen).some(e => e.kind === "came-of-age" && e.text === "Nell Ostrow came of age (18)." && e.at === on("2028-06-15")));
  until(on("2041-01-01"));
  assert.equal(f.stageOf(elder), "deceased", "nobody lives past 112");
  const died = f.events(elder).find(e => e.kind === "died")!;
  assert.match(died.text, /^Oren Vash died, aged (99|1\d\d)\.$/);
  assert.equal(world.entities.get(elder)!.status, EntityStatus.DECEASED);
  assert.equal(f.ageOf(elder), f.ageOf(elder, died.at + 5 * 365 * TIME.DAY), "age stops at death");
  assert.equal(f.partnershipsOf(partner)[0]!.ended, "widowed");
  assert.ok(f.events(partner).some(e => e.kind === "widowed" && e.at === died.at));
  assert.throws(() => f.partner(elder, teen), /has died/);
});

test("lifespans follow a mortality curve and are the same for the same world", () => {
  const ages = (seed: number) => {
    const s = setup(seed);
    return Array.from({ length: 300 }, (_, i) => { const id = s.human(`Person ${i}`); s.f.recordPerson(id, { born: "2027-01-01" }); return (s.f.exportSnapshot().people.find(p => p.id === id)!.diesAt - on("2027-01-01")) / (365.25 * TIME.DAY); });
  };
  const a = ages(3), b = ages(3), c = ages(4);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
  const sorted = [...a].sort((x, y) => x - y), median = sorted[150]!;
  assert.ok(median > 72 && median < 90, `median lifespan ${median.toFixed(1)}`);
  assert.ok(sorted[0]! < 60 && sorted.at(-1)! <= 112);
});

test("Pokémon live species-specific lives: breeding in season, clutches that hatch, growing up, growing old and dying", () => {
  const s = setup(), { world, f, mon, until } = s;
  const p = world.physiology;
  const [a, b, kid, gull, old] = [mon("Puddle"), mon("Ripple"), mon("Tadpole"), mon("Gale"), mon("Old Croak")];
  p.establish(a, "poliwag", { ageDays: 400 }); p.establish(b, "poliwag", { ageDays: 500 }); p.establish(kid, "poliwag", { ageDays: 30 });
  p.establish(gull, "wingull", { ageDays: 400 }); p.establish(old, "poliwag", { ageDays: 6 * 365 * 1.2 });
  assert.equal(f.stageOf(kid), "young");
  assert.equal(f.stageOf(old), "elder");
  assert.throws(() => f.breed(a, kid), /Tadpole is too young to breed/);
  assert.throws(() => f.breed(a, gull), /same species/);

  const clutch = f.breed(a, b);
  assert.ok(clutch.count >= 5 && clutch.count <= 12);
  assert.throws(() => f.breed(a, b), /still incubating/);
  until(clutch.hatchesAt - TIME.HOUR);
  assert.equal(f.clutch(clutch.id)!.young.length, 0);
  until(clutch.hatchesAt + TIME.HOUR);
  const young = f.clutch(clutch.id)!.young;
  assert.equal(young.length, clutch.count);
  assert.equal(Math.round((clutch.hatchesAt - clutch.laidAt) / TIME.DAY), 10, "poliwag incubate for ten days");
  for (const y of young) {
    assert.deepEqual(f.parentsOf(y), [a, b]);
    assert.equal(p.state(y).speciesId, "poliwag");
    assert.equal(f.stageOf(y), "young");
  }
  assert.notDeepEqual(p.state(young[0]!).genes, p.state(young[1]!).genes, "each young is its own individual");
  assert.equal(f.relation(young[0]!, young[1]!), "sibling");
  assert.throws(() => f.breed(a, young[0]!), /too young/);
  assert.equal(world.entities.get(old)!.status, EntityStatus.DECEASED, "the old one reached the end of its life");
  assert.ok(f.events(old).some(e => e.kind === "died"));

  until(on("2027-06-02"));
  assert.throws(() => f.breed(a, b), /poliwag breed in spring, not summer/);
  until(clutch.hatchesAt + 201 * TIME.DAY);
  assert.equal(f.stageOf(young[0]!), "adult");
  assert.ok(f.events(young[0]!).some(e => e.kind === "matured"));
  assert.throws(() => f.breed(a, young[0]!), /close kin \(parent\)|breed in spring/);
});

test("families save and reload, and lives go on as they would have", () => {
  const build = () => {
    const s = setup(9), w = s.human("Bea Corran"), d = s.human("Dov Ilk"), e = s.human("Esk Morrow");
    s.f.recordPerson(w, { born: "2000-02-02", canBearChildren: true }); s.f.recordPerson(d, { born: "1999-09-09" }); s.f.recordPerson(e, { born: "1935-03-03" });
    s.f.partner(w, d);
    return s;
  };
  const a = build(), b = build();
  a.until(on("2029-01-01")); b.until(on("2029-01-01"));
  const copy = WorldState.fromSnapshot(JSON.parse(b.world.toJSON()));
  assert.deepEqual(copy.families.exportSnapshot(), b.f.exportSnapshot());
  a.until(on("2040-01-01"));
  new SimulationCoordinator(copy).advanceTo(on("2040-01-01"));
  const strip = (w: WorldState) => w.families.events().map(e => ({ at: e.at, kind: e.kind, text: e.text }));
  assert.deepEqual(strip(copy), strip(a.world));
  assert.ok(strip(a.world).some(e => e.kind === "died"));
});
