import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Expedition } from "../scenarios/expedition.js";
import type { ExpeditionSnapshot } from "../scenarios/expedition.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";
import type { WorldSnapshot } from "../saves/worldstate.js";
import { inspectSnapshot, PERSISTENCE_SCHEMA_VERSION } from "../saves/persistence/contracts.js";
import type { CommitCheckpoint, HistoryDraft, TimelineRef } from "../saves/persistence/contracts.js";
import { appendLedger } from "../saves/persistence/ledger.js";
import { SQLITE_SCHEMA_V1, SQLITE_MIGRATION_V2 } from "../saves/persistence/sqlite-schema.js";
import { SqliteCampaignRepository } from "../saves/persistence/sqlite-repository.js";

const scope = {campaignId:"a",timelineId:"main"};
const source = {sourceId:"engine",locator:"engine:action",sourceJson:'{"origin":"simulation"}'};
const fixture = (name: string): string => readFileSync(new URL(`./fixtures/baseline/${name}.json`, import.meta.url), "utf8");
const envelope = (snapshot: WorldSnapshot) => inspectSnapshot(JSON.stringify(snapshot));
const repoFor = (db: DatabaseSync) => new SqliteCampaignRepository(db, {
  validateScenario: s => { if (s.metadata.name === "Saltmarsh Expedition") Expedition.fromSnapshot(s); }
});
function request(snapshot: WorldSnapshot, expectedRevision: number, commandId: string, history?: readonly HistoryDraft[], ref: TimelineRef = scope): CommitCheckpoint {
  return { ...ref, expectedRevision, commandId, snapshot:envelope(snapshot), sources:[source],
    history:history ?? [{kind:"outcome",simulationTime:snapshot.clock.currentTime,sourceId:source.sourceId,correlationId:commandId,payloadJson:'{"status":"success"}'}] };
}
function count(db: DatabaseSync, table: string): number {
  return Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n);
}
const state = (db: DatabaseSync) => Object.fromEntries(["campaigns","timelines","checkpoints","entities","commands","history","sources"].map(t=>[t,count(db,t)]));

test("initialization, exact legacy JSON, campaign isolation, and on-disk reopen", async () => {
  const dir = mkdtempSync(join(tmpdir(),"campaign-repo-"));
  const path = join(dir,"campaign.sqlite");
  try {
    const db = new DatabaseSync(path);
    try {
      const repo = repoFor(db);
      const raw = fixture("interrupted-expedition");
      const initial = await repo.initialize({...scope,name:"Expedition",snapshot:inspectSnapshot(raw)});
      assert.equal(initial.revision,0);
      assert.equal(initial.snapshot.json,raw);
      assert.equal(count(db,"entities"), JSON.parse(raw).entities.length);
      assert.equal(await repo.load({campaignId:"missing",timelineId:"main"}),null);
      assert.equal(await repo.load(scope,1),null);
      await assert.rejects(repo.initialize({...scope,timelineId:"another",name:"Duplicate campaign",snapshot:inspectSnapshot(raw)}), /UNIQUE/);
      assert.equal(count(db,"timelines"),1);
      const other = {...scope,campaignId:"b"};
      const field = fixture("active-field-campaign");
      await repo.initialize({...other,name:"Field",snapshot:inspectSnapshot(field)});
      assert.equal((await repo.load(other))?.snapshot.json,field);
    } finally { db.close(); }
    const reopened = new DatabaseSync(path);
    try {
      const repo = repoFor(reopened);
      const loaded = await repo.load(scope);
      assert.equal(loaded?.snapshot.json,fixture("interrupted-expedition"));
      assert.deepEqual(Expedition.fromSnapshot(JSON.parse(loaded!.snapshot.json)).checkpoint(),JSON.parse(loaded!.snapshot.json));
      assert.deepEqual(reopened.prepare("PRAGMA foreign_key_check").all(),[]);
    } finally { reopened.close(); }
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test("real delivery action commits wallet, clock, projections and ledger once; retry later returns original revision", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    const repo = repoFor(db);
    const expedition = Expedition.start();
    await repo.initialize({...scope,name:"Delivery",snapshot:envelope(expedition.checkpoint())});
    expedition.acceptDelivery();
    const travel = expedition.travel("office");
    assert.equal(travel.status,"succeeded");
    const payout = expedition.deliver();
    assert.equal(payout.status,"delivered");
    const snapshot = expedition.checkpoint();
    const commit = request(snapshot,0,"delivery",[
      { kind:"action",simulationTime:0,actorId:expedition.playerId,sourceId:"engine",correlationId:"delivery",payloadJson:'{"action":"accept delivery"}' },
      { kind:"outcome",simulationTime:snapshot.clock.currentTime,actorId:expedition.playerId,sourceId:"engine",correlationId:"delivery",payloadJson:JSON.stringify(travel) },
      { kind:"transaction",simulationTime:snapshot.clock.currentTime,actorId:expedition.playerId,sourceId:"engine",correlationId:"delivery",payloadJson:JSON.stringify(payout) }
    ]);
    const result = await repo.commit(commit);
    assert.equal(result.status,"committed");
    const loaded = await repo.load(scope);
    assert.equal(loaded?.revision,1);
    const restored = Expedition.fromSnapshot(JSON.parse(loaded!.snapshot.json));
    assert.deepEqual(restored.checkpoint(),snapshot);
    assert.equal(restored.world.economy.getWallet(restored.playerId).balance,36);
    restored.deliver();
    assert.equal(restored.world.economy.getWallet(restored.playerId).balance,36);
    const projection = db.prepare("SELECT updated_revision,entity_json FROM entities WHERE campaign_id='a' AND timeline_id='main' AND entity_id=?").get(restored.playerId);
    assert.equal(projection?.updated_revision,1);
    assert.equal(JSON.parse(String(projection?.entity_json)).locationId,restored.stops.office);
    assert.equal(count(db,"history"),3);
    assert.equal(restored.simulation.careFor(restored.playerId,restored.companionId,"feed").status,"succeeded");
    assert.equal((await repo.commit(request(restored.checkpoint(),1,"feed"))).status,"committed");
    assert.equal((await repo.load(scope))?.revision,2);
    const before = state(db);
    const retry = await repo.commit(structuredClone(commit));
    assert.equal(retry.status,"already_committed");
    if (retry.status === "already_committed") assert.equal(retry.checkpoint.revision,1);
    assert.deepEqual(state(db),before);
    assert.equal((await repo.commit({...commit,history:[{...commit.history[0]!,payloadJson:'{"changed":true}'}]})).status,"command_conflict");
    assert.deepEqual(state(db),before);
  } finally { db.close(); }
});

test("failed ledger insert rolls back checkpoint, identity projections, new provenance and receipt; retry can succeed", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    const repo = repoFor(db);
    const e = Expedition.start();
    const initial = await repo.initialize({...scope,name:"Rollback",snapshot:envelope(e.checkpoint())});
    const before = state(db);
    e.acceptDelivery(); e.travel("office"); e.deliver();
    const next = e.checkpoint();
    const valid = request(next,0,"delivery");
    const bad = {...valid,history:[valid.history[0]!,{...valid.history[0]!,actorId:"unknown-actor"}]};
    await assert.rejects(repo.commit(bad),/FOREIGN KEY/);
    assert.deepEqual(state(db),before);
    assert.deepEqual(await repo.load(scope),initial);
    assert.equal(db.prepare("SELECT MAX(updated_revision) AS n FROM entities").get()?.n,0);
    assert.equal((await repo.commit(valid)).status,"committed");
    assert.equal(count(db,"history"),1);
    assert.equal(count(db,"commands"),1);
    assert.equal(count(db,"sources"),1);
  } finally { db.close(); }
});

test("two connection writers reject stale revision and identical retry never re-applies state", async () => {
  const dir = mkdtempSync(join(tmpdir(),"campaign-conflict-"));
  const path = join(dir,"campaign.sqlite");
  const a = new DatabaseSync(path);
  const b = new DatabaseSync(path);
  try {
    const first = repoFor(a); const second = repoFor(b);
    const e = Expedition.start();
    await first.initialize({...scope,name:"Two writers",snapshot:envelope(e.checkpoint())});
    const original = await second.load(scope);
    const copy = Expedition.fromSnapshot(JSON.parse(original!.snapshot.json));
    e.buyRations(1);
    const win = request(e.checkpoint(),0,"purchase");
    assert.equal((await first.commit(win)).status,"committed");
    copy.acceptDelivery();
    assert.deepEqual(await second.commit(request(copy.checkpoint(),0,"stale")),{status:"revision_conflict",currentRevision:1});
    assert.equal((await second.commit(win)).status,"already_committed");
    assert.equal((await second.load(scope))?.snapshot.json,win.snapshot.json);
    assert.equal(count(a,"commands"),1);
    assert.equal(count(b,"history"),1);
    assert.deepEqual(await second.commit(request(copy.checkpoint(),0,"unknown",undefined,{campaignId:"missing",timelineId:"main"})),{status:"not_found"});
  } finally { b.close(); a.close(); rmSync(dir,{recursive:true,force:true}); }
});

test("consequential rolls retain exact RNG and time after failure and retry", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    const repo = new SqliteCampaignRepository(db);
    const w = new WorldState({name:"RNG",startDate:"2027-01-01",seed:42});
    const home = w.entities.create({name:"Home",type:EntityType.LOCATION,currentTime:0});
    const coast = w.entities.create({name:"Coast",type:EntityType.LOCATION,currentTime:0});
    const actor = w.entities.create({name:"Researcher",type:EntityType.HUMAN,locationId:home.id,currentTime:0});
    w.setPlayer(actor.id);
    const s = new SimulationCoordinator(w);
    const root = await repo.initialize({...scope,name:"RNG",snapshot:envelope(s.checkpoint())});
    const action = s.submitAction({kind:"move",actorId:actor.id,destinationId:coast.id,durationSeconds:60,check:{
      attribute:"dexterity",attributeModifier:2,skill:{id:"trailcraft",rank:1},circumstances:[],difficulty:10,
      stakes:{success:"Reach coast",failure:"Return home"}
    }});
    assert.ok(action.status==="succeeded" || action.status==="failed");
    assert.equal(w.random.getDrawCount(),1);
    const after = s.checkpoint();
    const good = request(after,0,"roll",[{kind:"roll",simulationTime:60,actorId:actor.id,sourceId:"engine",correlationId:"roll",payloadJson:JSON.stringify(action)}]);
    await assert.rejects(repo.commit({...good,history:[{...good.history[0]!,sourceId:"missing"}]}),/FOREIGN KEY/);
    assert.deepEqual(await repo.load(scope),root);
    assert.equal(JSON.parse((await repo.load(scope))!.snapshot.json).random.draws,0);
    assert.equal((await repo.commit(good)).status,"committed");
    const saved = JSON.parse((await repo.load(scope))!.snapshot.json);
    assert.deepEqual(saved.random,after.random);
    assert.deepEqual(saved.clock,after.clock);
    assert.equal((await repo.commit(good)).status,"already_committed");
    assert.equal(count(db,"history"),1);
    assert.deepEqual(SimulationCoordinator.fromSnapshot(saved).checkpoint(),after);
  } finally { db.close(); }
});

test("invalid world, clock regression, history interval and conflicting source are rejected without state writes", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    const repo = repoFor(db);
    const raw: ExpeditionSnapshot = JSON.parse(fixture("interrupted-expedition"));
    await repo.initialize({...scope,name:"Valid",snapshot:envelope(raw)});
    const before = state(db);
    const invalid = structuredClone(raw);
    invalid.metadata.worldId = "wrong";
    await assert.rejects(repo.commit(request(invalid,0,"wrong-world")),/scope or world/);
    const earlier = structuredClone(raw);
    earlier.clock.currentTime--;
    await assert.rejects(repo.commit(request(earlier,0,"backward")),/time cannot move backward/);
    const badLocation = structuredClone(raw);
    badLocation.entities[0]!.locationId = "unknown";
    await assert.rejects(repo.commit(request(badLocation,0,"bad-place")),/Unknown entity/);
    const badHistory = request(raw,0,"early");
    await assert.rejects(repo.commit({...badHistory,history:[{...badHistory.history[0]!,simulationTime:raw.clock.currentTime-1}]}),/outside the committed/);
    assert.deepEqual(state(db),before);
    assert.equal((await repo.commit(request(raw,0,"record"))).status,"committed");
    const after = state(db);
    await assert.rejects(repo.commit({...request(raw,1,"source-conflict"),sources:[{...source,locator:"changed"}]}),/conflicts with existing/);
    assert.deepEqual(state(db),after);
  } finally { db.close(); }
});

test("v2 migration preserves history and seals existing command receipts; immutable state rejects raw rewrites", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys=ON");
    db.exec(SQLITE_SCHEMA_V1);
    db.exec(SQLITE_MIGRATION_V2);
    db.exec("PRAGMA user_version=2");
    const raw = inspectSnapshot(fixture("interrupted-expedition"));
    db.prepare("INSERT INTO campaigns VALUES ('a','legacy',?)").run(raw.worldId);
    db.exec("INSERT INTO timelines VALUES ('a','main',NULL,NULL)");
    db.prepare("INSERT INTO checkpoints VALUES ('a','main',0,?,?,?)").run(raw.snapshotSchemaVersion,raw.simulationTime,raw.json);
    db.prepare("INSERT INTO checkpoints VALUES ('a','main',1,?,?,?)").run(raw.snapshotSchemaVersion,raw.simulationTime,raw.json);
    db.exec("INSERT INTO sources VALUES ('a','engine','legacy',NULL,NULL)");
    db.prepare("INSERT INTO history (campaign_id,timeline_id,revision,ordinal,kind,simulation_time,source_id,payload_json,correlation_id) VALUES ('a','main',1,0,'event',?,'engine','{}','legacy')").run(raw.simulationTime);
    db.exec("INSERT INTO commands VALUES ('a','main','legacy','old-digest',1)");
    const oldHistory = db.prepare("SELECT * FROM history").all();
    const repo = new SqliteCampaignRepository(db);
    assert.equal(db.prepare("PRAGMA user_version").get()?.user_version,PERSISTENCE_SCHEMA_VERSION);
    assert.deepEqual(db.prepare("SELECT campaign_id,timeline_id,revision,ordinal,kind,simulation_time,actor_id,source_id,payload_json,correlation_id,correction_revision,correction_ordinal FROM history").all(),oldHistory);
    assert.equal((await repo.load(scope))?.revision,1);
    const h = {kind:"event" as const,simulationTime:raw.simulationTime,sourceId:"engine",correlationId:"legacy",payloadJson:"{}"};
    assert.throws(()=>appendLedger(db,scope,1,[h]),/sealed/);
    assert.throws(()=>db.exec("UPDATE checkpoints SET simulation_time=0"),/immutable/);
    assert.throws(()=>db.exec("DELETE FROM checkpoints"),/immutable/);
    assert.throws(()=>db.exec("INSERT OR REPLACE INTO checkpoints SELECT * FROM checkpoints"),/already exists/);
    assert.throws(()=>db.exec("UPDATE commands SET request_digest='changed'"),/immutable/);
    assert.throws(()=>db.exec("DELETE FROM commands"),/immutable/);
    assert.throws(()=>db.exec("INSERT OR REPLACE INTO commands SELECT * FROM commands"),/already exists/);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(),[]);
  } finally { db.close(); }
});

test("committed checkpoint and receipt survive disk reopen with opaque extension bytes intact", async () => {
  const dir = mkdtempSync(join(tmpdir(),"campaign-reopen-"));
  const path = join(dir,"campaign.sqlite");
  const original = fixture("active-field-campaign");
  const raw = JSON.parse(original);
  raw.futureExtension = { note:"Preserve unknown data", records:[1,2,3] };
  const opaque = inspectSnapshot(JSON.stringify(raw,null,2));
  const commit = {...request(raw,0,"checkpoint"),snapshot:opaque};
  try {
    const first = new DatabaseSync(path);
    try {
      const repo = repoFor(first);
      await repo.initialize({...scope,name:"Field",snapshot:inspectSnapshot(original)});
      assert.equal((await repo.commit(commit)).status,"committed");
    } finally { first.close(); }
    const second = new DatabaseSync(path);
    try {
      const repo = repoFor(second);
      assert.equal((await repo.load(scope))?.snapshot.json,opaque.json);
      assert.equal((await repo.load(scope,0))?.snapshot.json,original);
      assert.equal((await repo.commit(commit)).status,"already_committed");
      assert.equal(count(second,"commands"),1);
      assert.equal(count(second,"history"),1);
      // A direct, unsealed checkpoint must not become a published revision.
      second.prepare("INSERT INTO checkpoints VALUES ('a','main',2,?,?,?)")
        .run(opaque.snapshotSchemaVersion,opaque.simulationTime,opaque.json);
      assert.equal((await repo.load(scope))?.revision,1);
      assert.equal(await repo.load(scope,2),null);
    } finally { second.close(); }
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
