import assert from "node:assert/strict";
import { test } from "node:test";

import { TIME } from "../engine/clock.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";

function setup(seed = 8) {
  const world = new WorldState({ name: "Welfare", startDate: "2027-04-01T09:00:00Z", seed });
  const place = (name: string, type = EntityType.LOCATION) => world.entities.create({ name, type, currentTime: 0 }).id;
  const room = place("Care room"), sanctuary = place("Harbour Sanctuary");
  const estuary = world.entities.create({ name: "South Estuary", type: EntityType.HABITAT, habitatProfileId: "estuary", currentTime: 0 }).id;
  const pond = world.entities.create({ name: "Mill Pond", type: EntityType.HABITAT, habitatProfileId: "freshwater-pond", currentTime: 0 }).id;
  const person = (name: string, where: string) => world.entities.create({ name, type: EntityType.HUMAN, currentTime: 0, locationId: where }).id;
  const rowan = person("Rowan", room), sam = person("Sam", room), kit = person("Kit", sanctuary);
  world.setPlayer(rowan);
  const mon = (name: string, species: string, where: string) => {
    const id = world.entities.create({ name, type: EntityType.POKEMON, currentTime: 0, locationId: where }).id;
    world.physiology.establish(id, species, { genes: { size: 50, boldness: 50, curiosity: 50, sociability: 50, aggression: 50 } });
    if (world.cognition.getSpecies(species)) world.cognition.establish(id, species, { ...world.cognition.getSpecies(species)!.temperament });
    return id;
  };
  const simulation = new SimulationCoordinator(world);
  return { world, room, sanctuary, estuary, pond, rowan, sam, kit, mon, until: (t: number) => simulation.advanceTo(t) };
}
const wildTotal = (world: WorldState, species: string) => world.populations.census().filter(e => e.speciesId === species).reduce((a, e) => a + (world.populations.population(e.siteId, species)!.adults), 0);

test("custody is a legal record: it needs a lawful basis and earns no trust or attachment", () => {
  const { world, estuary, rowan, sam, mon } = setup();
  world.populations.watch(estuary, { areaHa: 20 });
  world.populations.populate(estuary, "wooper", { adults: 40 });
  const woop = mon("Woop", "wooper", estuary);
  assert.equal(world.welfare.custody(woop).status, "wild");
  assert.throws(() => world.welfare.takeIntoCustody(woop, { custodianId: rowan, basis: "permit" }), /permit needs its reference/);
  const c = world.welfare.takeIntoCustody(woop, { custodianId: rowan, basis: "permit", permitRef: "CAP-0001" });
  assert.deepEqual([c.status, c.custodianId, c.basis, c.permitRef], ["held", rowan, "permit", "CAP-0001"]);
  assert.equal(world.populations.population(estuary, "wooper")!.adults, 39, "it has left the wild count");
  assert.equal(world.welfare.trust(woop, rowan), 0, "custody does not make it trust anyone");
  assert.equal(world.welfare.attachment(woop, rowan), 0);
  assert.throws(() => world.welfare.takeIntoCustody(woop, { custodianId: sam, basis: "rescue" }), /already/);

  world.welfare.transferCustody(woop, { to: sam, basis: "adoption" });
  assert.equal(world.welfare.custody(woop).custodianId, sam);
  assert.deepEqual(world.welfare.record(woop)!.custodyHistory.map(h => [h.basis, h.to]), [["permit", rowan], ["adoption", sam]]);
  assert.equal(world.welfare.attachment(woop, rowan), 0, "the former custodian keeps no claim on its attachment");
});

test("care builds trust, attachment and habituation, and a Pokémon declines unsafe or untrusted demands", () => {
  const { world, room, rowan, sam, mon, until } = setup();
  const woop = mon("Woop", "wooper", room);
  world.welfare.takeIntoCustody(woop, { custodianId: rowan, basis: "rescue" });
  for (let d = 0; d < 10; d++) {
    until(d * TIME.DAY);
    assert.equal(world.welfare.care(woop, { byId: rowan, kind: "feed", food: "freshwater snails" }).accepted, true);
    world.welfare.care(woop, { byId: rowan, kind: "comfort" });
  }
  assert.equal(world.welfare.care(woop, { byId: rowan, kind: "feed", food: "small fish" }).accepted, false, "not its food");
  until(10 * TIME.DAY);
  assert.equal(world.welfare.attachment(woop, rowan), 40, "ten days of care");
  assert.equal(world.welfare.habituation(woop), 30, "ten good days at its species' pace");
  assert.ok(world.welfare.trust(woop, rowan) >= 30, `trust ${world.welfare.trust(woop, rowan)}`);
  assert.equal(world.welfare.assess(woop).status, "good");

  const ask = (handlerId: string, extra: Partial<Parameters<typeof world.welfare.request>[1]> = {}) =>
    world.welfare.request(woop, { handlerId, task: "Dig for snails", intensity: 1, durationMinutes: 20, risk: "low", ...extra });
  assert.equal(ask(rowan).decision, "cooperate");
  assert.deepEqual(ask(sam).reasons, ["Not its handler, and not trusted."]);
  assert.deepEqual(ask(rowan, { risk: "severe" }).reasons, ["Too dangerous: it will not risk serious harm."]);
  assert.match(ask(rowan, { surroundings: { temperatureC: 45, inWater: false, waterAvailable: false } }).reasons.join(" "), /^Unsafe surroundings/);

  // Fatigue causes a refusal, from its handler as from anyone.
  while (world.physiology.state(woop).fatigue < 80) assert.equal(ask(rowan, { intensity: 3, durationMinutes: 30 }).decision, "cooperate");
  const tired = ask(rowan);
  assert.deepEqual([tired.decision, tired.reasons], ["decline", ["Too tired."]]);
  assert.equal(world.welfare.record(woop)!.decisions.at(-1)!.decision, "decline", "the refusal is on record");
});

test("confinement and neglect make welfare critical; after three critical days it is taken to a sanctuary, once", () => {
  const { world, room, sanctuary, rowan, kit, mon, until } = setup();
  const pol = mon("Pol", "poliwag", room);
  world.welfare.takeIntoCustody(pol, { custodianId: rowan, basis: "rescue" });
  world.welfare.designateSanctuary(sanctuary, kit);
  world.welfare.contain(pol, { kind: "carrier", byId: rowan });
  until(3 * TIME.HOUR);
  const a = world.welfare.assess(pol);
  assert.equal(a.status, "critical");
  assert.ok(["confinement", "surroundings"].every(id => a.issues.some(i => i.id === id)), JSON.stringify(a.issues));

  until(15 * TIME.HOUR + 2 * TIME.DAY - TIME.MINUTE);
  assert.equal(world.welfare.custody(pol).custodianId, rowan, "two critical checks are not yet enough");
  until(15 * TIME.HOUR + 2 * TIME.DAY);
  const after = world.welfare.record(pol)!;
  assert.deepEqual([after.custody.custodianId, after.custody.basis, after.containment.kind], [kit, "welfare-seizure", "free"]);
  assert.equal(world.entities.get(pol)!.locationId, sanctuary);
  assert.equal(after.relocations.length, 1);
  const ref = after.relocations[0]!.ref;
  assert.equal(world.welfare.relocate(pol, { to: room, byId: kit, reason: "Repeat", ref }).counted, false, "the same relocation counts once");
  assert.equal(world.entities.get(pol)!.locationId, sanctuary);
  until(15 * TIME.HOUR + 5 * TIME.DAY);
  assert.equal(world.welfare.record(pol)!.relocations.length, 1, "no further seizure once its keeper has it");
});

test("relocation, custody and release keep every wild individual counted exactly once", () => {
  const { world, estuary, pond, rowan, mon } = setup();
  world.populations.watch(estuary, { areaHa: 20 });
  world.populations.watch(pond, { areaHa: 10 });
  world.populations.populate(estuary, "wooper", { adults: 40 });
  const woop = mon("Woop", "wooper", estuary), crab = mon("Crab", "krabby", estuary);
  const held = () => world.welfare.custody(woop).status === "held" ? 1 : 0;
  const everyone = () => wildTotal(world, "wooper") + held();
  assert.equal(everyone(), 40);

  assert.equal(world.welfare.relocate(woop, { to: pond, byId: rowan, reason: "Estuary works", ref: "move-1" }).counted, true);
  assert.equal(world.welfare.relocate(woop, { to: pond, byId: rowan, reason: "Estuary works", ref: "move-1" }).counted, false);
  assert.deepEqual([world.populations.population(estuary, "wooper")!.adults, world.populations.population(pond, "wooper")!.adults], [39, 1]);
  assert.equal(everyone(), 40);

  world.welfare.takeIntoCustody(woop, { custodianId: rowan, basis: "rehabilitation" });
  assert.equal(world.populations.population(pond, "wooper")!.adults, 0);
  assert.equal(everyone(), 40);
  world.welfare.release(woop, { siteId: estuary, byId: rowan });
  assert.equal(world.populations.population(estuary, "wooper")!.adults, 40);
  assert.equal(everyone(), 40);
  assert.equal(world.populations.adjustments().length, 4, "out, in, into custody, released");

  world.welfare.takeIntoCustody(crab, { custodianId: rowan, basis: "rescue" });
  assert.throws(() => world.welfare.release(crab, { siteId: pond, byId: rowan }), /would harm it/, "fresh water does not suit it");
});

test("the same welfare history whether run straight through or reloaded", () => {
  const run = (reload: boolean) => {
    let s = setup(13);
    const pol = s.mon("Pol", "poliwag", s.room);
    s.world.welfare.takeIntoCustody(pol, { custodianId: s.rowan, basis: "rescue" });
    s.world.welfare.designateSanctuary(s.sanctuary, s.kit);
    s.world.welfare.care(pol, { byId: s.rowan, kind: "feed", food: "algae" });
    s.world.welfare.contain(pol, { kind: "carrier", byId: s.rowan });
    s.until(TIME.DAY);
    if (reload) {
      const world = WorldState.fromSnapshot(JSON.parse(s.world.toJSON()));
      const simulation = new SimulationCoordinator(world);
      s = { ...s, world, until: (t: number) => simulation.advanceTo(t) };
    }
    s.until(4 * TIME.DAY);
    const r = s.world.welfare.record(pol)!, name = (id: string | null) => id && s.world.entities.get(id)!.name;
    return { custodian: name(r.custody.custodianId), basis: r.custody.basis, relocations: r.relocations.map(x => ({ ...x, from: name(x.from), to: name(x.to), ref: x.ref.split(":").at(-1) })),
      habituation: r.habituation, poorDays: r.poorDays, assessment: s.world.welfare.assess(pol) };
  };
  const straight = run(false);
  assert.equal(straight.custodian, "Kit");
  assert.deepEqual(run(true), straight);
});
