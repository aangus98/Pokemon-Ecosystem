import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { inspectSnapshot, PERSISTENCE_SCHEMA_VERSION } from "../saves/persistence/contracts.js";
import { provisionSqliteSchema } from "../saves/persistence/sqlite-schema.js";
import { Expedition } from "../scenarios/expedition.js";

function baseline(name: string): string {
  return readFileSync(new URL(`./fixtures/baseline/${name}.json`, import.meta.url), "utf8");
}

function seed(db: DatabaseSync, campaign: string, timeline: string, json: string): void {
  const s = inspectSnapshot(json);
  db.prepare("INSERT INTO campaigns VALUES (?, ?, ?)").run(campaign, campaign, s.worldId);
  db.prepare("INSERT INTO timelines VALUES (?, ?, NULL, NULL)").run(campaign, timeline);
  db.prepare("INSERT INTO checkpoints VALUES (?, ?, 0, ?, ?, ?)").run(campaign, timeline, s.snapshotSchemaVersion, s.simulationTime, s.json);
}

test("checkpoint envelope preserves scenario and unknown fields exactly", () => {
  const original = JSON.parse(baseline("active-field-campaign"));
  original.futureExtension = { unresolved: ["custody"], note: "Keep provenance" };
  const raw = JSON.stringify(original);
  const s = inspectSnapshot(raw);
  assert.equal(s.json, raw);
  assert.equal(s.worldId, original.metadata.worldId);
  assert.equal(s.snapshotSchemaVersion, 3);
  assert.equal(s.simulationTime, original.clock.currentTime);
  assert.throws(() => inspectSnapshot("{}"), /envelope/);
  assert.throws(() => inspectSnapshot(JSON.stringify({ ...original, metadata: { ...original.metadata, schemaVersion: 99 } })), /unsupported/);
  assert.throws(() => inspectSnapshot(JSON.stringify({ ...original, clock: { currentTime: -1 } })), /metadata/);
});

test("SQLite provisioning is versioned, repeatable and refuses unsafe initialization", () => {
  const db = new DatabaseSync(":memory:");
  try {
    provisionSqliteSchema(db);
    provisionSqliteSchema(db);
    assert.equal(db.prepare("PRAGMA user_version").get()?.user_version, PERSISTENCE_SCHEMA_VERSION);
    db.exec("PRAGMA user_version = 99");
    assert.throws(() => provisionSqliteSchema(db), /Unsupported/);
    assert.equal(db.prepare("PRAGMA user_version").get()?.user_version, 99);
  } finally { db.close(); }
  const unversioned = new DatabaseSync(":memory:");
  try {
    unversioned.exec("CREATE TABLE unrelated (id INTEGER)");
    assert.throws(() => provisionSqliteSchema(unversioned), /nonempty/);
    assert.equal(unversioned.prepare("PRAGMA user_version").get()?.user_version, 0);
  } finally { unversioned.close(); }
});

test("both Phase 6 checkpoint fixtures survive on-disk close and reopen without data loss", () => {
  const dir = mkdtempSync(join(tmpdir(), "campaign-schema-"));
  const path = join(dir, "campaign.sqlite");
  const expedition = baseline("interrupted-expedition");
  const field = baseline("active-field-campaign");
  try {
    const db = new DatabaseSync(path);
    try {
      provisionSqliteSchema(db);
      seed(db, "expedition", "main", expedition);
      seed(db, "field", "main", field);
    } finally { db.close(); }
    const reopened = new DatabaseSync(path);
    try {
      provisionSqliteSchema(reopened);
      for (const [id, raw] of [["expedition", expedition], ["field", field]] as const) {
        const stored = reopened.prepare("SELECT snapshot_json FROM checkpoints WHERE campaign_id=? AND timeline_id='main' AND revision=0").get(id)?.snapshot_json;
        assert.equal(stored, raw);
        assert.deepEqual(Expedition.fromSnapshot(JSON.parse(raw)).checkpoint(), JSON.parse(raw));
      }
      assert.deepEqual(reopened.prepare("PRAGMA foreign_key_check").all(), []);
    } finally { reopened.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("relational constraints isolate timeline identities, history, provenance and fork references", () => {
  const db = new DatabaseSync(":memory:");
  try {
    provisionSqliteSchema(db);
    const raw = baseline("interrupted-expedition");
    seed(db, "a", "main", raw);
    seed(db, "b", "main", raw);
    db.prepare("INSERT INTO entities VALUES (?, ?, ?, ?, ?, ?, ?)").run("a", "main", "person", "human", "Researcher", 0, "{}");
    db.prepare("INSERT INTO sources VALUES (?, ?, ?, NULL, NULL)").run("a", "source", "legacy-note");
    db.prepare("INSERT INTO sources VALUES (?, ?, ?, NULL, NULL)").run("b", "b-source", "legacy-note");
    const history = db.prepare("INSERT INTO history (campaign_id,timeline_id,revision,ordinal,kind,simulation_time,actor_id,source_id,payload_json,correlation_id) VALUES (?, ?, 0, ?, ?, 0, ?, ?, ?, 'test')");
    history.run("a", "main", 0, "dialogue", "person", "source", '{"text":"Hello"}');
    assert.throws(() => history.run("b", "main", 0, "dialogue", "person", "b-source", "{}"), /FOREIGN KEY/);
    assert.throws(() => history.run("b", "main", 0, "event", null, "source", "{}"), /FOREIGN KEY/);
    assert.throws(() => db.exec("INSERT INTO timelines VALUES ('a','bad','missing',0)"), /FOREIGN KEY/);
    db.exec("INSERT INTO timelines VALUES ('a','fork','main',0)");
    assert.throws(() => history.run("a", "fork", 0, "action", null, "source", "{}"), /FOREIGN KEY/);
    assert.equal(db.prepare("SELECT count(*) FROM dialogue WHERE campaign_id='a'").get()?.["count(*)"], 1);
    assert.equal(db.prepare("SELECT count(*) FROM dialogue WHERE campaign_id='b'").get()?.["count(*)"], 0);
    assert.throws(() => db.exec("INSERT INTO knowledge VALUES ('b','main','person','fact',0,0,'topic','{}')"), /FOREIGN KEY/);
  } finally { db.close(); }
});

test("SQLite can roll back checkpoint/history writes and reject duplicate command IDs", () => {
  const db = new DatabaseSync(":memory:");
  try {
    provisionSqliteSchema(db);
    const raw = baseline("interrupted-expedition");
    seed(db, "a", "main", raw);
    db.exec("INSERT INTO sources VALUES ('a','source','engine',NULL,NULL)");
    const next = db.prepare("INSERT INTO checkpoints VALUES ('a','main',1,3,?,?)");
    db.exec("BEGIN IMMEDIATE");
    next.run(inspectSnapshot(raw).simulationTime, raw);
    db.exec("INSERT INTO commands VALUES ('a','main','cmd','digest',1)");
    db.exec("INSERT INTO history (campaign_id,timeline_id,revision,ordinal,kind,simulation_time,actor_id,source_id,payload_json,correlation_id) VALUES ('a','main',1,0,'event',0,NULL,'source','{}','cmd')");
    db.exec("ROLLBACK");
    assert.equal(db.prepare("SELECT count(*) FROM checkpoints").get()?.["count(*)"], 1);
    assert.equal(db.prepare("SELECT count(*) FROM commands").get()?.["count(*)"], 0);
    assert.equal(db.prepare("SELECT count(*) FROM history").get()?.["count(*)"], 0);
    next.run(inspectSnapshot(raw).simulationTime, raw);
    db.exec("INSERT INTO commands VALUES ('a','main','cmd','digest',1)");
    assert.throws(() => db.exec("INSERT INTO commands VALUES ('a','main','cmd','other',1)"), /UNIQUE/);
  } finally { db.close(); }
});
