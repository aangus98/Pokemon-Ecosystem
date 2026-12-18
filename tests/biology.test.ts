import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { WorldState } from "../saves/worldstate.js";
import { checkProfile } from "../systems/biology.js";
import type { BiologicalProfile } from "../systems/biology.js";

const world = () => new WorldState({ name: "Biology", startDate: "2027-04-01T09:00:00Z", seed: 7 });
const json = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));

// A synthetic, coherent species used as a base for broken variants.
const newt: BiologicalProfile = {
  speciesId: "test-newt",
  anatomy: { bodyPlan: "amphibian", features: ["limbs", "tail", "gills"], respiration: ["lungs", "gills"], thermoregulation: "ectotherm", massKg: [1, 2], lengthM: [0.2, 0.3] },
  locomotion: { walk: 40, swim: 60 },
  metabolism: { restingEnergyPerDay: 20, maxDaysWithoutFood: 20, maxHoursWithoutDrinking: 24 },
  senses: { vision: 40, hearing: 30, smell: 40, vibration: 50, nightVision: 40 },
  tolerance: { temperatureC: [0, 30], salinity: ["fresh"], waterDependence: "moist", maxHoursDry: 6 },
  reproduction: { maturityDays: 300, lifespanYears: 5, breedingSeasons: ["spring"], offspring: [3, 8], incubationDays: 12, parentalCare: "none" },
  genetics: { size: 0.5 },
  abilities: [{ id: "tail-swipe", kind: "physical", requires: ["tail"], description: "Sweeps with its tail." }]
};
const day = { habitats: ["freshwater-pond"], activeHours: [{ start: 8, end: 18 }] };
const variant = (change: (p: Record<string, any>) => void) => { const p = structuredClone(newt) as Record<string, any>; change(p); return p; };

test("every species has a coherent profile and no canonical attribute is asserted without verified evidence", () => {
  const w = world();
  for (const s of json("../data/species.json") as { id: string; habitats: string[] }[]) {
    assert.ok(w.biology.getProfile(s.id), `${s.id} has a biological profile`);
    assert.deepEqual(checkProfile(w.biology.getProfile(s.id)), []);
    for (const h of s.habitats) assert.ok(w.biology.habitatEnvironment(h), `${h} has an environment`);
  }
  const data = json("../data/biology.json");
  assert.deepEqual(data.sourceIds, ["living-world-design-register"]);
  assert.ok(!/"(types|elements|elementalTypes)"/.test(JSON.stringify(data)), "no elemental types are stored");
  const register = json("../data/canon-source-register.json");
  assert.deepEqual(w.biology.elementsOf("wingull"), { status: "unresolved", types: [], sourceIds: [] });
  assert.deepEqual(w.biology.elementsOf("wingull", register).status, "unresolved", "the project register holds no verified claims");

  // Only verified, uncontested official claims resolve. (Synthetic fixture values, not canon.)
  const digest = "a".repeat(64);
  const source = { id: "pinned-game", title: "Pinned edition", medium: "game", creator: "Publisher", locator: "archive:pinned", review: "verified", contentDigest: digest };
  const claim = { id: "gull-types", subject: "species:wingull", predicate: "biology.elemental-types", value: "Alpha, Beta", category: "official", sourceIds: ["pinned-game"] };
  const verified = { version: 1, sources: [source], claims: [claim] } as const;
  assert.deepEqual(w.biology.elementsOf("wingull", verified as never), { status: "official", types: ["Alpha", "Beta"], sourceIds: ["pinned-game"] });
  const contested = { ...verified, claims: [claim, { ...claim, id: "gull-types-2", value: "Gamma" }] };
  assert.equal(w.biology.elementsOf("wingull", contested as never).status, "unresolved");
});

test("incoherent biology is rejected, with the reason", () => {
  assert.deepEqual(checkProfile(newt, day), []);
  const cases: [Record<string, any>, RegExp, object?][] = [
    [variant(p => { p.locomotion.fly = 50; }), /Flight needs wings/],
    [variant(p => { p.abilities.push({ id: "pinch", kind: "physical", requires: ["pincers"], description: "Pinches." }); }), /pinch needs pincers/],
    [variant(p => { p.anatomy.respiration = ["gills"]; p.tolerance.waterDependence = "none"; p.tolerance.maxHoursDry = null; }), /cannot live free of water/],
    [variant(p => { p.metabolism.restingEnergyPerDay = 400; }), /does not fit a 1.5 kg ectotherm/],
    [variant(p => { p.reproduction.maturityDays = 5000; }), /mature before the end of its lifespan/],
    [variant(p => { p.tolerance.waterDependence = "immersion"; p.tolerance.maxHoursDry = 12; }), /cannot last hours dry/],
    [variant(p => { delete p.locomotion.swim; }), /must be able to swim/],
    [newt, /night vision/, { habitats: ["freshwater-pond"], activeHours: [{ start: 18, end: 6 }] }],
    [newt, /brackish water of estuary/, { habitats: ["estuary"], activeHours: [{ start: 8, end: 18 }] }],
    [variant(p => { p.tolerance.temperatureC = [6, 30]; }), /freshwater-pond in winter \(4–10 °C\) is outside its tolerance/]
  ];
  for (const [profile, reason, ecology] of cases) assert.match(checkProfile(profile, (ecology ?? day) as never).join(" "), reason);
  const w = world();
  assert.throws(() => w.biology.defineSpecies(variant(p => { p.locomotion.glide = 30; }) as never, day), /Incoherent biology: Flight needs wings/);
  assert.throws(() => w.biology.defineSpecies({ ...newt, speciesId: "krabby" }), /already has a biological profile/);
});

test("bodies constrain what each species can do and endure", () => {
  const w = world();
  assert.deepEqual(["wingull", "wooper", "krabby", "poliwag"].map(s => w.biology.movement(s, "fly")), [80, 0, 0, 0]);
  assert.equal(w.biology.movement("wooper", "burrow"), 30);
  assert.ok(w.biology.canUse("krabby", "pincer-grip"));
  assert.ok(!w.biology.canUse("wooper", "pincer-grip"));

  assert.deepEqual(w.biology.stressors("poliwag", { temperatureC: 15, salinity: "marine" }).map(s => s.kind), ["salinity"]);
  assert.deepEqual(w.biology.stressors("wooper", { temperatureC: 15, hoursDry: 6 }), [{ kind: "drying", severity: 75, note: "6 h of 8 h it can stay dry." }]);
  assert.deepEqual(w.biology.stressors("wingull", { temperatureC: 15, hoursDry: 48 }), [], "a seabird does not dry out");
  assert.equal(w.biology.stressors("poliwag", { temperatureC: 31 })[0]!.kind, "heat");
  assert.deepEqual(w.biology.stressors("krabby", { temperatureC: 20, salinity: "brackish" }), []);

  for (const season of ["winter", "spring", "summer", "autumn"] as const) {
    assert.ok(w.biology.habitatFit("krabby", "estuary", season).suitable);
    assert.ok(w.biology.habitatFit("poliwag", "freshwater-pond", season).suitable);
  }
  assert.deepEqual(w.biology.habitatFit("poliwag", "estuary", "summer").stressors.map(s => s.kind), ["salinity"]);
});

test("traits are inherited by heritability, and size sets body and energy needs", () => {
  const a = world(), b = world();
  const founder = a.biology.foundingGenes("krabby", "crab-1");
  assert.deepEqual(b.biology.foundingGenes("krabby", "crab-1"), founder, "same seed and identity, same genes");
  assert.notDeepEqual(a.biology.foundingGenes("krabby", "crab-2"), founder);
  assert.equal(a.random.getDrawCount(), 0);

  const big = { size: 95, boldness: 50, curiosity: 30, sociability: 20, aggression: 65 }, small = { ...big, size: 5 };
  const sizes = (parents: [typeof big, typeof big]) => Array.from({ length: 12 }, (_, i) => a.biology.inherit("krabby", parents, `brood-${i}`).size);
  const avg = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
  assert.ok(avg(sizes([big, big])) - avg(sizes([small, small])) > 40, "large parents have larger young");
  assert.deepEqual(a.biology.inherit("krabby", [big, small], "egg-1"), b.biology.inherit("krabby", [big, small], "egg-1"));

  assert.deepEqual(a.biology.bodySize("krabby", { size: 0 }), { massKg: 5, lengthM: 0.3 });
  assert.deepEqual(a.biology.bodySize("krabby", { size: 100 }), { massKg: 8, lengthM: 0.5 });
  assert.equal(a.biology.energyNeed("krabby", 6.5), 60);
  assert.ok(a.biology.energyNeed("krabby", 8) > 60 && a.biology.energyNeed("krabby", 8) < 60 * 8 / 6.5, "energy scales below proportion to mass");
  assert.equal(a.biology.energyNeed("krabby", 6.5, 2), 120);
});

test("scenario species are saved; bundled ones are not duplicated", () => {
  const w = world();
  w.biology.defineSpecies(newt, day);
  const saved = JSON.parse(w.toJSON());
  assert.deepEqual(saved.biology.species.map((p: BiologicalProfile) => p.speciesId), ["test-newt"]);
  assert.deepEqual(WorldState.fromSnapshot(saved).biology.getProfile("test-newt"), newt);
  saved.biology.species[0].locomotion.fly = 10;
  assert.throws(() => WorldState.fromSnapshot(saved), /Invalid saved biological profile/);
  assert.equal(JSON.parse(world().toJSON()).biology, undefined);
});
