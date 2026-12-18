import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Expedition, TRAIL_NOTICE_TOPIC } from "../scenarios/expedition.js";
import type { ExpeditionSnapshot } from "../scenarios/expedition.js";
import { importLegacyFile } from "../saves/persistence/legacy.js";
import { CampaignHistoryReader } from "../saves/persistence/retrieval.js";
import { SqliteCampaignRepository } from "../saves/persistence/sqlite-repository.js";
import { inspectSnapshot } from "../saves/persistence/contracts.js";
import type { TimelineRef, HistoryDraft, CommitCheckpoint } from "../saves/persistence/contracts.js";
import { appendLedger } from "../saves/persistence/ledger.js";
import { SQLITE_SCHEMA_V1, SQLITE_MIGRATION_V2, SQLITE_MIGRATION_V3 } from "../saves/persistence/sqlite-schema.js";

const scope={campaignId:"campaign",timelineId:"main"};
const source={sourceId:"sim",locator:"engine:expedition"};
const fixture=(name:string)=>readFileSync(new URL(`./fixtures/baseline/${name}.json`,import.meta.url),"utf8");
const envelope=(e:Expedition)=>inspectSnapshot(JSON.stringify(e.checkpoint()));
function repository(db:DatabaseSync) {
  return new SqliteCampaignRepository(db,{validateScenario:s=>{ if(s.metadata.name==="Saltmarsh Expedition") Expedition.fromSnapshot(s); }});
}
function commit(e:Expedition,ref:TimelineRef,revision:number,id:string,extra:Partial<HistoryDraft>={}):CommitCheckpoint {
  return {...ref,expectedRevision:revision,commandId:id,snapshot:envelope(e),sources:[source],history:[{
    kind:"outcome",simulationTime:e.world.getTime(),actorId:e.playerId,payloadJson:JSON.stringify({command:id}),sourceId:"sim",correlationId:id,...extra
  }]};
}
function loaded(json:string):Expedition {return Expedition.fromSnapshot(JSON.parse(json));}

test("phase exit: branch before delivery, preserve original payout, replay immutable states and retry once",async()=>{
  const db=new DatabaseSync(":memory:");
  try {
    const repo=repository(db);
    const e=Expedition.start();
    const initial=await repo.initialize({...scope,name:"Campaign",snapshot:envelope(e)});
    e.acceptDelivery(); e.travel("office"); e.deliver();
    const delivered=commit(e,scope,0,"deliver",{kind:"transaction",topic:"delivery"});
    assert.equal((await repo.commit(delivered)).status,"committed");
    assert.equal((await repo.commit(delivered)).status,"already_committed");
    const original=(await repo.load(scope))!;
    assert.equal(loaded(original.snapshot.json).world.economy.getWallet(e.playerId).balance,36);
    const branch={...scope,timelineId:"alternate"};
    const fork=await repo.fork({...branch,parentTimelineId:scope.timelineId,forkRevision:0});
    assert.equal(fork.snapshot.json,initial.snapshot.json);
    const alternate=loaded(fork.snapshot.json);
    assert.equal(alternate.world.economy.getWallet(e.playerId).balance,12);
    alternate.travel("pond");
    assert.equal((await repo.commit(commit(alternate,branch,0,"detour"))).status,"committed");
    assert.equal((await repo.load(scope))?.snapshot.json,original.snapshot.json);
    assert.equal(loaded((await repo.load(branch))!.snapshot.json).world.economy.getWallet(e.playerId).balance,12);
    const first=await repo.replay(scope,-1,1);
    assert.equal(first.checkpoints[0]?.snapshot.json,initial.snapshot.json);
    assert.equal(first.nextAfterRevision,0);
    const second=await repo.replay(scope,first.nextAfterRevision!,1);
    assert.equal(second.checkpoints[0]?.snapshot.json,original.snapshot.json);
    assert.equal(second.nextAfterRevision,null);
    assert.equal(new CampaignHistoryReader(db).query(branch).records.some(r=>r.correlationId==="deliver"),false);
    await assert.rejects(repo.fork({...scope,timelineId:"invalid",parentTimelineId:"main",forkRevision:99}),/Published parent/);
    await assert.rejects(repo.fork({...branch,parentTimelineId:"main",forkRevision:0}),/already exists/);
    assert.throws(()=>db.exec("UPDATE timelines SET parent_timeline_id=NULL,fork_revision=NULL WHERE timeline_id='alternate'"),/immutable/);
  }finally{db.close();}
});

test("phase exit: interrupted checkpoint survives simulated crash and deterministically resumes",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"campaign-recovery-"));
  const path=join(dir,"campaign.sqlite");
  const raw=fixture("interrupted-expedition");
  try {
    const db=new DatabaseSync(path);
    try {
      const repo=repository(db);
      await repo.importLegacy({...scope,name:"Paused",json:raw,locator:"fixture:paused"});
      // Simulate an abandoned writer transaction that never commits.
      db.exec("BEGIN IMMEDIATE");
      const env=inspectSnapshot(raw);
      db.prepare("INSERT INTO checkpoints VALUES (?, ?, 1, ?, ?, ?)").run(scope.campaignId,scope.timelineId,env.snapshotSchemaVersion,env.simulationTime,env.json);
    }finally{db.close();}
    const reopened=new DatabaseSync(path);
    try {
      const repo=repository(reopened);
      const paused=(await repo.load(scope))!;
      assert.equal(paused.snapshot.json,raw);
      assert.equal(paused.revision,0);
      const a=loaded(paused.snapshot.json),b=loaded(paused.snapshot.json);
      for(const e of [a,b]){
        const alert=e.world.events.getPending().find(v=>v.type==="knowledge.player-alert")!;
        e.simulation.acknowledgeEvent(alert.id);
        assert.equal(e.simulation.resumeAction().status,"blocked");
        e.deliver();
        assert.equal(e.world.economy.getWallet(e.playerId).balance,36);
      }
      assert.deepEqual(a.checkpoint(),b.checkpoint());
      assert.equal((await repo.commit(commit(a,scope,0,"resume"))).status,"committed");
      assert.deepEqual(JSON.parse((await repo.load(scope))!.snapshot.json),b.checkpoint());
      assert.equal((await repo.load(scope))?.revision,1);
    }finally{reopened.close();}
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test("legacy imports preserve exact files, unknown fields, history, RNG, pending state and provenance",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"legacy-import-"));
  const db=new DatabaseSync(":memory:");
  try{
    const repo=repository(db);
    for(const name of ["interrupted-expedition","active-field-campaign"]){
      const original:ExpeditionSnapshot & {future?:unknown}=JSON.parse(fixture(name));
      original.future={unknown:["preserve"]};
      const json=JSON.stringify(original,null,3)+"\n";
      const path=join(dir,name+".json");writeFileSync(path,json);
      const ref={campaignId:name,timelineId:"main"};
      const imported=await importLegacyFile(repo,{...ref,name,path});
      assert.equal(imported.snapshot.json,json);
      assert.equal(readFileSync(path,"utf8"),json);
      const reloaded=JSON.parse((await repo.load(ref))!.snapshot.json);
      assert.deepEqual(reloaded,original);
      assert.deepEqual(loaded(imported.snapshot.json).world.random.exportSnapshot(),original.random);
      assert.deepEqual(loaded(imported.snapshot.json).world.events.exportSnapshot(),original.events);
      const page=new CampaignHistoryReader(db).query({...ref,limit:100,kind:"event"});
      assert.equal(page.records.length,original.events.history.length);
      assert.equal(page.records[0]?.source?.contentDigest,createHash("sha256").update(json).digest("hex"));
      assert.equal(page.records[0]?.source?.locator,path);
      assert.throws(()=>appendLedger(db,ref,0,[{kind:"event",simulationTime:imported.snapshot.simulationTime,sourceId:page.records[0]!.source!.sourceId,correlationId:"late",payloadJson:"{}"}]),/sealed/);
    }
  }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});

test("invalid legacy references, unsupported snapshot schemas and malformed UTF-8 leave no campaign",async()=>{
  const db=new DatabaseSync(":memory:");
  const dir=mkdtempSync(join(tmpdir(),"bad-import-"));
  try{
    const repo=repository(db);
    const raw=JSON.parse(fixture("interrupted-expedition"));
    raw.events.history[0].event.entityIds.push("missing");
    await assert.rejects(repo.importLegacy({...scope,name:"Bad",locator:"fixture",json:JSON.stringify(raw)}),/legacy event entity reference/);
    const old=JSON.parse(fixture("interrupted-expedition"));old.metadata.schemaVersion=2;
    await assert.rejects(repo.importLegacy({...scope,name:"Old",locator:"fixture",json:JSON.stringify(old)}),/unsupported/);
    const path=join(dir,"bad.json");writeFileSync(path,Buffer.from([0xff]));
    await assert.rejects(importLegacyFile(repo,{...scope,name:"Bad bytes",path}),/UTF-8/);
    assert.equal(db.prepare("SELECT count(*) AS n FROM campaigns").get()?.n,0);
    assert.equal(db.prepare("SELECT count(*) AS n FROM sources").get()?.n,0);
  }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});

test("query imported history by entity, date, event and topic with exact source provenance",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const repo=repository(db);
    const raw=fixture("interrupted-expedition");
    await repo.importLegacy({...scope,name:"Paused",locator:"fixture:paused",json:raw});
    const parsed:ExpeditionSnapshot=JSON.parse(raw);
    const e=loaded(raw);
    const reader=new CampaignHistoryReader(db);
    const event=parsed.events.history.find(r=>r.event.type==="knowledge.notice-delivery")!;
    const matches=reader.query({...scope,eventId:event.event.id,topic:TRAIL_NOTICE_TOPIC,entityId:e.playerId,kind:"event"});
    assert.equal(matches.records.length,1);
    assert.equal(matches.records[0]?.eventId,event.event.id);
    assert.deepEqual(JSON.parse(matches.records[0]!.payloadJson),event);
    assert.equal(matches.records[0]?.source?.locator,"fixture:paused");
    assert.ok(matches.records[0]?.entityIds.includes(e.playerId));
    const date=matches.records[0]!.inWorldDate;
    assert.ok(reader.query({...scope,fromDate:date,throughDate:date}).records.some(r=>r.eventId===event.event.id));
    assert.equal(reader.query({...scope,fromTime:event.processedAt+1,eventId:event.event.id}).records.length,0);
    assert.equal(reader.query({...scope,campaignId:"missing"}).records.length,0);
  }finally{db.close();}
});

test("keyset pagination has a fixed head, rejects changed filters and excludes sibling and postfork history",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const repo=repository(db);
    const e=Expedition.start();
    await repo.initialize({...scope,name:"Timeline",snapshot:envelope(e)});
    await repo.commit(commit(e,scope,0,"shared",{topic:"shared",entityIds:[e.companionId],eventId:"event-shared"}));
    const branch={...scope,timelineId:"fork"};
    await repo.fork({...branch,parentTimelineId:"main",forkRevision:1});
    await repo.commit(commit(e,scope,1,"parent-future",{topic:"secret"}));
    const fork=loaded((await repo.load(branch))!.snapshot.json);
    await repo.commit(commit(fork,branch,0,"branch-one",{topic:"branch"}));
    const reader=new CampaignHistoryReader(db);
    const query={...branch,limit:1};
    const first=reader.query(query);
    assert.equal(first.records[0]?.correlationId,"shared");
    assert.equal(first.records[0]?.timelineId,"main");
    assert.ok(first.next);
    await repo.commit(commit(fork,branch,1,"branch-two",{topic:"branch"}));
    const second=reader.query({...query,after:first.next!});
    assert.equal(second.records[0]?.correlationId,"branch-one");
    assert.equal(second.next,null);
    assert.deepEqual(reader.query({...branch,entityId:e.companionId}).records.map(r=>r.correlationId),["shared"]);
    assert.equal(reader.query({...branch,eventId:"event-shared"}).records.length,1);
    assert.deepEqual(reader.query({...branch,includeAncestors:false}).records.map(r=>r.correlationId),["branch-one","branch-two"]);
    assert.equal(reader.query({...branch,topic:"secret"}).records.length,0);
    const nested={...scope,timelineId:"nested"};
    await repo.fork({...nested,parentTimelineId:"fork",forkRevision:1});
    assert.deepEqual(reader.query(nested).records.map(r=>r.correlationId),["shared","branch-one"]);
    assert.throws(()=>reader.query({...query,topic:"branch",after:first.next!}),/does not match/);
    assert.throws(()=>reader.query({...scope,after:first.next!}),/does not match/);
    const other={...scope,campaignId:"different"};
    await repo.initialize({...other,name:"Different",snapshot:envelope(e)});
    await repo.commit(commit(e,other,0,"foreign",{topic:"shared"}));
    assert.deepEqual(reader.query({...branch,topic:"shared"}).records.map(r=>r.correlationId),["shared"]);
  }finally{db.close();}
});

test("v3 receipt digest remains retry-compatible after v4 metadata migration",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    db.exec("PRAGMA foreign_keys=ON");db.exec(SQLITE_SCHEMA_V1);db.exec(SQLITE_MIGRATION_V2);db.exec(SQLITE_MIGRATION_V3);db.exec("PRAGMA user_version=3");
    const e=Expedition.start();
    const root=envelope(e);
    const req=commit(e,scope,0,"old-receipt");
    const oldTuple=[scope.campaignId,scope.timelineId,req.commandId,0,req.snapshot.worldId,req.snapshot.snapshotSchemaVersion,req.snapshot.simulationTime,req.snapshot.json,
      req.sources!.map(s=>[s.sourceId,s.locator,s.contentDigest??null,s.sourceJson??null]),
      req.history.map(h=>[h.kind,h.simulationTime,h.actorId??null,h.payloadJson,h.sourceId,h.correlationId,null])];
    const digest=createHash("sha256").update(JSON.stringify(oldTuple)).digest("hex");
    db.prepare("INSERT INTO campaigns VALUES (?, ?, ?)").run(scope.campaignId,"Legacy",root.worldId);
    db.prepare("INSERT INTO timelines VALUES (?,?,NULL,NULL)").run(scope.campaignId,scope.timelineId);
    for(const revision of [0,1])db.prepare("INSERT INTO checkpoints VALUES (?,?,?,?,?,?)").run(scope.campaignId,scope.timelineId,revision,root.snapshotSchemaVersion,root.simulationTime,root.json);
    db.prepare("INSERT INTO commands VALUES (?,?,?,?,?)").run(scope.campaignId,scope.timelineId,req.commandId,digest,1);
    const repo=repository(db);
    assert.equal((await repo.commit(req)).status,"already_committed");
    assert.equal((await repo.load(scope))?.revision,1);
  }finally{db.close();}
});
