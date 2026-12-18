import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { inspectSnapshot, PERSISTENCE_SCHEMA_VERSION } from "../saves/persistence/contracts.js";
import type { HistoryDraft, TimelineRef } from "../saves/persistence/contracts.js";
import { appendLedger, insertLedgerSource } from "../saves/persistence/ledger.js";
import { provisionSqliteSchema, SQLITE_SCHEMA_V1 } from "../saves/persistence/sqlite-schema.js";

const scope = { campaignId: "a", timelineId: "main" };
const snapshot = inspectSnapshot(readFileSync(new URL("./fixtures/baseline/interrupted-expedition.json", import.meta.url), "utf8"));
const time = snapshot.simulationTime;

function seed(db: DatabaseSync, ref: TimelineRef = scope): void {
  db.prepare("INSERT OR IGNORE INTO campaigns VALUES (?, ?, ?)").run(ref.campaignId, "Campaign", snapshot.worldId);
  db.prepare("INSERT INTO timelines VALUES (?, ?, NULL, NULL)").run(ref.campaignId, ref.timelineId);
  db.prepare("INSERT INTO checkpoints VALUES (?, ?, 0, ?, ?, ?)").run(ref.campaignId, ref.timelineId, snapshot.snapshotSchemaVersion, time, snapshot.json);
  db.prepare("INSERT INTO checkpoints VALUES (?, ?, 1, ?, ?, ?)").run(ref.campaignId, ref.timelineId, snapshot.snapshotSchemaVersion, time, snapshot.json);
  db.prepare("INSERT INTO entities VALUES (?, ?, 'actor','human','Researcher',0,'{}')").run(ref.campaignId, ref.timelineId);
}

function source(db: DatabaseSync, campaignId = scope.campaignId): void {
  insertLedgerSource(db, { campaignId, sourceId:"engine", locator:"engine:field-action", sourceJson:'{"version":1}' });
}
function draft(kind: HistoryDraft["kind"] = "event", overrides: Partial<HistoryDraft> = {}): HistoryDraft {
  return { kind, simulationTime: time, actorId:"actor", sourceId:"engine", correlationId:"command-1", payloadJson:'{"detail":"recorded"}', ...overrides };
}
function fresh(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  provisionSqliteSchema(db);
  seed(db);
  source(db);
  return db;
}

test("v1 migration preserves exact history, provenance and knowledge links without inventing correlation", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys=ON");
    db.exec(SQLITE_SCHEMA_V1);
    db.exec("PRAGMA user_version=1");
    seed(db);
    db.exec("INSERT INTO sources VALUES ('a','engine','legacy-note',NULL,NULL)");
    db.exec("INSERT INTO history VALUES ('a','main',0,0,'dialogue',0,'actor','engine','{\"text\": \"Hello\"}')");
    db.exec("INSERT INTO knowledge VALUES ('a','main','actor','note',0,0,'greeting','{}')");
    const before = db.prepare("SELECT * FROM history").get();
    const knowledge = db.prepare("SELECT * FROM knowledge").get();
    provisionSqliteSchema(db);
    provisionSqliteSchema(db);
    assert.equal(db.prepare("PRAGMA user_version").get()?.user_version, PERSISTENCE_SCHEMA_VERSION);
    assert.deepEqual(db.prepare("SELECT campaign_id,timeline_id,revision,ordinal,kind,simulation_time,actor_id,source_id,payload_json FROM history").get(), before);
    assert.deepEqual(db.prepare("SELECT * FROM knowledge").get(), knowledge);
    assert.equal(db.prepare("SELECT correlation_id FROM history").get()?.correlation_id, null);
    assert.equal(db.prepare("SELECT count(*) AS n FROM dialogue").get()?.n, 1);
    assert.equal(appendLedger(db, scope, 1, [draft()])[0]?.ordinal, 0);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally { db.close(); }
});

test("command, outcome, rolls, dialogue and state records persist chronologically with correlation", () => {
  const dir = mkdtempSync(join(tmpdir(), "ledger-"));
  const path = join(dir, "campaign.sqlite");
  try {
    const db = new DatabaseSync(path);
    try {
      provisionSqliteSchema(db); seed(db); source(db);
      const kinds = ["command","action","roll","outcome","dialogue","event","state_change","knowledge","transaction"] as const;
      const records = appendLedger(db, scope, 1, kinds.map(kind => draft(kind)));
      assert.deepEqual(records.map(r => r.ordinal), kinds.map((_, i) => i));
      assert.equal(records[0]?.correlationId, "command-1");
    } finally { db.close(); }
    const reopened = new DatabaseSync(path);
    try {
      provisionSqliteSchema(reopened);
      const rows = reopened.prepare("SELECT kind,ordinal FROM history WHERE campaign_id=? AND timeline_id=? AND correlation_id=? ORDER BY revision,ordinal").all("a","main","command-1");
      assert.equal(rows.length, 9);
      assert.equal(rows[0]?.kind, "command");
      assert.equal(rows[8]?.kind, "transaction");
      assert.equal(appendLedger(reopened, scope, 1, [draft()])[0]?.ordinal, 9);
    } finally { reopened.close(); }
  } finally { rmSync(dir, { recursive:true, force:true }); }
});

test("ledger records and sources reject update, delete and replacement even with direct SQL", () => {
  const db = fresh();
  try {
    appendLedger(db, scope, 0, [draft("dialogue")]);
    const original = db.prepare("SELECT * FROM history").get();
    assert.throws(() => db.exec("UPDATE history SET payload_json='{}'"), /append-only/);
    assert.throws(() => db.exec("DELETE FROM history"), /append-only/);
    assert.throws(() => db.exec("INSERT OR REPLACE INTO history SELECT * FROM history"), /already exists/);
    assert.throws(() => db.exec("UPDATE sources SET locator='rewritten'"), /immutable/);
    assert.throws(() => db.exec("DELETE FROM sources"), /immutable/);
    assert.throws(() => db.exec("INSERT OR REPLACE INTO sources SELECT * FROM sources"), /already exists/);
    assert.deepEqual(db.prepare("SELECT * FROM history").get(), original);
  } finally { db.close(); }
});

test("corrections reference a prior immutable record and cannot cross timeline or reference the future", () => {
  const db = fresh();
  try {
    const fork = { campaignId:"a", timelineId:"fork" };
    seed(db, fork);
    const first = appendLedger(db, scope, 0, [draft("dialogue")])[0]!;
    const other = appendLedger(db, fork, 0, [draft("dialogue")])[0]!;
    assert.throws(() => appendLedger(db, scope, 1, [draft("correction", { correctionOf: other })]), /crosses timeline/);
    assert.throws(() => appendLedger(db, scope, 1, [draft("correction")]), /Only a correction/);
    assert.throws(() => appendLedger(db, scope, 1, [draft("correction", { correctionOf:{...scope,revision:1,ordinal:2} })]), /CHECK/);
    assert.throws(() => appendLedger(db, scope, 1, [draft("correction", { correctionOf:{...scope,revision:0,ordinal:99} })]), /FOREIGN KEY/);
    const correction = appendLedger(db, scope, 1, [draft("correction", { correctionOf:first })])[0]!;
    assert.equal(correction.ordinal, 0);
    const row = db.prepare("SELECT correction_revision,correction_ordinal FROM history WHERE campaign_id='a' AND timeline_id='main' AND revision=1").get();
    assert.equal(row?.correction_revision, 0);
    assert.equal(row?.correction_ordinal, 0);
    assert.equal(db.prepare("SELECT count(*) AS n FROM history").get()?.n, 3);
  } finally { db.close(); }
});

test("failed batches roll back all rows, and an outer caller transaction can roll back a successful append", () => {
  const db = fresh();
  try {
    assert.throws(() => appendLedger(db, scope, 0, [draft(), draft("dialogue",{actorId:"missing"})]), /FOREIGN KEY/);
    assert.equal(db.prepare("SELECT count(*) AS n FROM history").get()?.n, 0);
    db.exec("BEGIN");
    appendLedger(db, scope, 0, [draft()]);
    db.exec("ROLLBACK");
    assert.equal(db.prepare("SELECT count(*) AS n FROM history").get()?.n, 0);
    assert.equal(appendLedger(db, scope, 0, [draft()])[0]?.ordinal, 0);
  } finally { db.close(); }
});

test("ledger rejects missing provenance, invalid JSON, time regression, future time and late older-revision writes", () => {
  const db = fresh();
  try {
    seed(db, { campaignId:"b",timelineId:"main" });
    insertLedgerSource(db,{campaignId:"b",sourceId:"other",locator:"other-source"});
    assert.throws(() => appendLedger(db, scope, 0,[draft("event",{sourceId:"other"})]), /FOREIGN KEY/);
    assert.throws(() => appendLedger(db, scope, 0,[draft("event",{correlationId:" "})]), /Invalid correlation/);
    assert.throws(() => appendLedger(db, scope, 0,[draft("event",{payloadJson:"not-json"})]), SyntaxError);
    assert.throws(() => appendLedger(db, scope, 0,[draft("event",{simulationTime:time+1})]), /after checkpoint/);
    appendLedger(db, scope, 0,[draft()]);
    assert.throws(() => appendLedger(db, scope, 0,[draft("event",{simulationTime:time-1})]), /backward/);
    appendLedger(db, scope, 1,[draft()]);
    assert.throws(() => appendLedger(db, scope, 0,[draft()]), /backward/);
    assert.throws(() => db.exec("INSERT INTO history (campaign_id,timeline_id,revision,ordinal,kind,simulation_time,payload_json) VALUES ('a','main',1,1,'action',0,'{}')"), /requires correlation and source/);
    assert.equal(db.prepare("SELECT count(*) AS n FROM history").get()?.n, 2);
  } finally { db.close(); }
});
