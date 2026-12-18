import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

/** data/habitat-ecology.json is authored reference data for Phase II.7.4 (ecological
 * dynamics). The running engine still reads data/habitats.json; this only keeps the
 * richer file well-formed until the simulation adopts it. */
test("habitat ecology reference data is a well-formed list of uniquely identified habitats", () => {
  const data: unknown = JSON.parse(readFileSync(new URL("../data/habitat-ecology.json", import.meta.url), "utf8"));
  assert.ok(Array.isArray(data) && data.length > 0);
  const ids = new Set<string>();
  for (const h of data as Record<string, unknown>[]) {
    assert.equal(typeof h.habitat_id, "string");
    assert.match(h.habitat_id as string, /^[a-z][a-z0-9_]*$/);
    assert.ok(!ids.has(h.habitat_id as string), `duplicate habitat_id ${h.habitat_id}`);
    ids.add(h.habitat_id as string);
    assert.equal(typeof h.name, "string");
    for (const key of ["food_sources", "cover_and_shelter"]) assert.ok(Array.isArray(h[key]), `${h.habitat_id}.${key}`);
    const seasons = h.seasonal_changes as Record<string, unknown>;
    assert.ok(seasons && typeof seasons === "object");
    // Climates differ (e.g. wet and dry seasons), so season names are free-form identifiers.
    assert.ok(Object.keys(seasons).length > 0, `${h.habitat_id} has no seasons`);
    for (const season of Object.keys(seasons)) assert.match(season, /^[a-z][a-z0-9_]*$/, `${h.habitat_id}: ${season}`);
  }
});
