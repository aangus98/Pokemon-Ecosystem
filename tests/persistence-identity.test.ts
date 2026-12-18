import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { EntityStatus, EntityType } from "../engine/types.js";
import { inspectSnapshot } from "../saves/persistence/contracts.js";
import type { Checkpoint, TimelineRef } from "../saves/persistence/contracts.js";
import { assertIdentityContinuity, CheckpointIdentityIndex, entityKey, entityRef, newCampaignRef, newTimelineRef } from "../saves/persistence/identity.js";
import { provisionSqliteSchema } from "../saves/persistence/sqlite-schema.js";
import type { WorldSnapshot } from "../saves/worldstate.js";

const scope = { campaignId: "campaign-a", timelineId: "main" };
const fixture = (name = "interrupted-expedition"): WorldSnapshot =>
  JSON.parse(readFileSync(new URL(`./fixtures/baseline/${name}.json`, import.meta.url), "utf8"));
function checkpoint(snapshot: WorldSnapshot, ref: TimelineRef = scope, revision = 0): Checkpoint {
  return { ...ref, revision, snapshot: inspectSnapshot(JSON.stringify(snapshot)) };
}
function index(snapshot = fixture(), ref = scope, revision = 0): CheckpointIdentityIndex {
  return new CheckpointIdentityIndex(checkpoint(snapshot, ref, revision));
}

test("campaign and timeline IDs are independently allocated; legacy entity IDs stay opaque", () => {
  const a = newCampaignRef();
  const b = newCampaignRef();
  const branch = newTimelineRef(a);
  assert.notEqual(a.campaignId, b.campaignId);
  assert.equal(branch.campaignId, a.campaignId);
  assert.notEqual(branch.timelineId, a.timelineId);
  assert.notEqual(entityKey(entityRef({campaignId:"a:b",timelineId:"c"}, "d")), entityKey(entityRef({campaignId:"a",timelineId:"b:c"}, "d")));
  assert.equal(entityRef(a, "legacy-id 1").entityId, "legacy-id 1");
  assert.throws(() => entityRef(a, " "), /Invalid entity/);
  assert.throws(() => newTimelineRef({campaignId:"",timelineId:"main"}), /Invalid campaign/);
});

test("both legacy snapshots produce stable typed references without changing JSON", () => {
  for (const name of ["interrupted-expedition", "active-field-campaign"]) {
    const raw = fixture(name);
    const saved = checkpoint(raw);
    const first = new CheckpointIdentityIndex(saved);
    const second = new CheckpointIdentityIndex(saved);
    assert.deepEqual(first.rows(), second.rows());
    assert.deepEqual(first.rows().map(x => x.entityId), raw.entities.map(x => x.id));
    assert.deepEqual(JSON.parse(saved.snapshot.json), raw);
    assert.equal(first.require(entityRef(scope, raw.playerId!), [EntityType.HUMAN]).updatedRevision, 0);
    assert.throws(() => first.require(entityRef(scope, raw.playerId!), [EntityType.ITEM]), /wrong type/);
    assert.throws(() => first.require(entityRef(scope, "unknown")), /Unknown entity/);
  }
});

test("identical IDs and display names cannot leak across campaigns or timelines", () => {
  const raw = fixture();
  const player = raw.playerId!;
  const other = { campaignId: "campaign-b", timelineId: "main" };
  const fork = { ...scope, timelineId: "fork" };
  const sameName = structuredClone(raw.entities.find(e => e.id === player)!);
  sameName.id = "another-person";
  raw.entities.push(sameName);
  const a = index(raw);
  const b = index(raw, other);
  const f = index(raw, fork);
  assert.notEqual(entityKey(a.require(entityRef(scope, player))), entityKey(b.require(entityRef(other, player))));
  assert.notEqual(entityKey(a.require(entityRef(scope, player))), entityKey(f.require(entityRef(fork, player))));
  assert.equal(a.require(entityRef(scope, player)).name, a.require(entityRef(scope, "another-person")).name);
  assert.throws(() => a.require(entityRef(other, player)), /another timeline/);
  assert.throws(() => a.require(entityRef(fork, player)), /another timeline/);
});

test("invalid checkpoint identity, duplicate IDs, dangling and wrong-type references are refused", () => {
  const raw = fixture();
  const bad = structuredClone(raw);
  bad.entities.push(structuredClone(bad.entities[0]!));
  assert.throws(() => index(bad), /Duplicate entity identity/);
  const missing = structuredClone(raw);
  missing.entities[0]!.locationId = "missing-place";
  assert.throws(() => index(missing), /Unknown entity/);
  const wrong = structuredClone(raw);
  wrong.entities[0]!.locationId = raw.playerId;
  assert.throws(() => index(wrong), /wrong type/);
  const badPlayer = { ...raw, playerId: raw.entities[0]!.id };
  assert.throws(() => index(badPlayer), /wrong type/);
  const badRoute = structuredClone(raw);
  badRoute.routes![0]!.destinationId = "missing";
  assert.throws(() => index(badRoute), /Unknown entity/);
  const ck = checkpoint(raw);
  assert.throws(() => new CheckpointIdentityIndex({...ck, revision:-1}), /Invalid storage revision/);
  assert.throws(() => new CheckpointIdentityIndex({...ck, snapshot:{...ck.snapshot, worldId:"wrong"}}), /does not match/);
});

test("successive revisions retain identities through renames, movement and terminal status", () => {
  const raw = fixture();
  const before = index(raw);
  const next = structuredClone(raw);
  const player = next.entities.find(e => e.id === raw.playerId)!;
  player.name = "A new display name";
  player.locationId = next.entities.find(e => e.type === EntityType.LOCATION && e.id !== player.locationId)!.id;
  const other = next.entities.find(e => e.type === EntityType.POKEMON)!;
  other.status = EntityStatus.DECEASED;
  next.entities.push({ ...structuredClone(player), id: "new-researcher", name: "New researcher" });
  const after = index(next, scope, 1);
  assert.doesNotThrow(() => assertIdentityContinuity(before, after));
  assert.equal(after.require(entityRef(scope, player.id)).name, "A new display name");
  assert.equal(after.require(entityRef(scope, player.id)).updatedRevision, 1);
  assert.equal(after.require(entityRef(scope, "new-researcher")).entityType, EntityType.HUMAN);
  assert.throws(() => assertIdentityContinuity(before, index(next, scope, 2)), /consecutive/);
  assert.throws(() => assertIdentityContinuity(before, index(next, { ...scope, timelineId:"fork" }, 1)), /scope/);
  const changedWorld = structuredClone(next);
  changedWorld.metadata.worldId = "new-world";
  assert.throws(() => assertIdentityContinuity(before, index(changedWorld, scope, 1)), /world changed/);
  const missing = structuredClone(raw);
  missing.entities = missing.entities.filter(e => e.id !== other.id);
  assert.throws(() => assertIdentityContinuity(before, index(missing, scope, 1)), /Unknown entity/);
  const reused = structuredClone(raw);
  reused.entities.find(e => e.id === other.id)!.createdAt += 1;
  assert.throws(() => assertIdentityContinuity(before, index(reused, scope, 1)), /Immutable entity identity/);
  const retyped = structuredClone(raw);
  retyped.entities.find(e => e.id === other.id)!.type = EntityType.GROUP;
  assert.throws(() => assertIdentityContinuity(before, index(retyped, scope, 1)), /Immutable entity identity/);
});

test("identity projections fit SQL composite uniqueness and revision reference constraints", () => {
  const db = new DatabaseSync(":memory:");
  try {
    provisionSqliteSchema(db);
    const raw = fixture();
    for (const ref of [scope, { campaignId: "campaign-b", timelineId: "main" }, { ...scope, timelineId: "fork" }]) {
      const ck = checkpoint(raw, ref);
      db.prepare("INSERT OR IGNORE INTO campaigns VALUES (?, ?, ?)").run(ref.campaignId, "Same name", ck.snapshot.worldId);
      if (ref.timelineId === "fork") db.prepare("INSERT INTO timelines VALUES (?, ?, 'main', 0)").run(ref.campaignId, ref.timelineId);
      else db.prepare("INSERT INTO timelines VALUES (?, ?, NULL, NULL)").run(ref.campaignId, ref.timelineId);
      db.prepare("INSERT INTO checkpoints VALUES (?, ?, 0, ?, ?, ?)").run(ref.campaignId, ref.timelineId, ck.snapshot.snapshotSchemaVersion, ck.snapshot.simulationTime, ck.snapshot.json);
      const rows = new CheckpointIdentityIndex(ck).rows();
      const insert = db.prepare("INSERT INTO entities VALUES (?, ?, ?, ?, ?, ?, ?)");
      for (const row of rows) insert.run(row.campaignId, row.timelineId, row.entityId, row.entityType, row.name, row.updatedRevision, row.entityJson);
      const row = rows[0]!;
      assert.throws(() => insert.run(row.campaignId, row.timelineId, row.entityId, row.entityType, row.name, 0, row.entityJson), /UNIQUE/);
      assert.throws(() => insert.run(row.campaignId, row.timelineId, "new", row.entityType, row.name, 99, row.entityJson), /FOREIGN KEY/);
    }
    assert.equal(db.prepare("SELECT count(*) AS n FROM entities WHERE entity_id=?").get(raw.playerId!)?.n, 3);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally { db.close(); }
});
