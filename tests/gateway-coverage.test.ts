import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { moduleCatalog } from "../engine/modules.js";

// III.2: the gateway coverage inventory must list every player intent and every
// optional module exactly once, so new intents and modules cannot go unrecorded.
const doc = readFileSync("docs/phase-III/III.2-gateway-coverage.md", "utf8");
const section = (title: string) => {
  const start = doc.indexOf(`## ${title}`);
  assert.ok(start >= 0, title);
  const end = doc.indexOf("\n## ", start + 3);
  return doc.slice(start, end < 0 ? undefined : end);
};
const firstColumn = (text: string) => [...text.matchAll(/^\| `([a-z_]+)` \|/gm)].map(m => m[1]);

test("the coverage inventory lists every player intent exactly once", () => {
  const contracts = readFileSync("engine/gateway/contracts.ts", "utf8");
  const union = contracts.slice(contracts.indexOf("export type PlayerIntent ="), contracts.indexOf("interface GatewayScope"));
  const kinds = [...union.matchAll(/\| \{ readonly kind:"([a-z_]+)"/g)].map(m => m[1]);
  assert.ok(kinds.includes("learn") && kinds.length >= 18);
  assert.deepEqual(firstColumn(section("Player intents")).sort(), [...kinds].sort());
});

test("the coverage inventory lists every optional module exactly once and marks exposure", () => {
  const rows = section("Engine modules").split("\n").filter(l => l.startsWith("| `"));
  const optional = moduleCatalog.definitions().filter(d => !d.required).map(d => d.id);
  assert.deepEqual(rows.map(r => r.match(/^\| `([a-z]+)`/)![1]).sort(), [...optional].sort());
  for (const row of rows) assert.match(row, /^\| `[a-z]+` \| (Exposed|Engine only) \|/);
  assert.ok(rows.some(r => r.startsWith("| `education` | Exposed | `learn`")));
});
