import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { Expedition } from "../scenarios/expedition.js";
import { SqliteCampaignRepository } from "../saves/persistence/sqlite-repository.js";
import { inspectSnapshot } from "../saves/persistence/contracts.js";
import type { Checkpoint, CampaignRepository } from "../saves/persistence/contracts.js";
import { diagnoseCheckpoint,diagnoseTimeline } from "../engine/diagnostics.js";
import { PlayerContextReader } from "../engine/gateway/context.js";
import { AdminInspector } from "../engine/gateway/admin-inspection.js";
import { CampaignHistoryReader } from "../saves/persistence/retrieval.js";

const scope={campaignId:"diagnostics",timelineId:"main"};
const source={sourceId:"verification",locator:"test:diagnostics"};
function checkpoint(raw:object,revision=0):Checkpoint{
  return {...scope,revision,snapshot:inspectSnapshot(JSON.stringify(raw))};
}
test("clean campaign and appended wait pass diagnostics without altering the database",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const repo=new SqliteCampaignRepository(db),e=Expedition.start();
    await repo.initialize({...scope,name:"Audit",snapshot:inspectSnapshot(JSON.stringify(e.checkpoint()))});
    const original=await repo.load(scope);
    const ran=e.simulation.submitAction({kind:"wait",actorId:e.playerId,durationSeconds:60});
    assert.equal(ran.status,"succeeded");
    assert.equal((await repo.commit({...scope,expectedRevision:0,commandId:"wait-one",snapshot:inspectSnapshot(JSON.stringify(e.checkpoint())),sources:[source],
      history:[{kind:"outcome",simulationTime:e.world.getTime(),sourceId:source.sourceId,correlationId:"wait-one",payloadJson:"{}"}]})).status,"committed");
    const before=await repo.load(scope);
    const report=await diagnoseTimeline(repo,scope);
    assert.equal(report.ready,true,JSON.stringify(report.findings));
    assert.equal(report.checkedRevisions,2);
    assert.equal(report.headRevision,1);
    assert.match(report.fingerprint!,/^[a-f0-9]{64}$/);
    assert.deepEqual(await repo.load(scope),before);
    assert.deepEqual(await repo.load(scope,0),original);
    assert.deepEqual(await diagnoseTimeline(repo,scope),report);
    const limited=await diagnoseTimeline(repo,scope,1);
    assert.equal(limited.ready,false);
    assert.ok(limited.findings.some(f=>f.code==="INCOMPLETE_AUDIT"));
  }finally{db.close();}
});
test("release gate fails closed on invalid history, time regressions, broken references and replay drift",async()=>{
  const e=Expedition.start(),root=checkpoint(e.checkpoint());
  const raw=e.checkpoint();
  raw.events.history.push({
    event:{id:"event-999",sequence:999,type:"test",kind:"scheduled",dueAt:100,priority:1,entityIds:[],payload:null,probability:1,repeatEvery:null,requiresPlayer:false},
    outcome:"completed",processedAt:0,reason:null
  });
  assert.ok(diagnoseCheckpoint(checkpoint(raw)).some(f=>f.code==="EVENT_CHRONOLOGY"));
  // An event cancelled before it fell due (a job completed early) is ordinary history; one cancelled after the checkpoint is not.
  const early=e.checkpoint();
  early.events.history.push({
    event:{id:"event-998",sequence:998,type:"test",kind:"scheduled",dueAt:100,priority:1,entityIds:[],payload:null,probability:1,repeatEvery:null,requiresPlayer:false},
    outcome:"cancelled",processedAt:0,reason:"Cancelled before processing."
  });
  assert.ok(!diagnoseCheckpoint(checkpoint(early)).some(f=>f.code==="EVENT_CHRONOLOGY"));
  early.events.history.at(-1)!.processedAt=early.clock.currentTime+1;
  assert.ok(diagnoseCheckpoint(checkpoint(early)).some(f=>f.code==="EVENT_CHRONOLOGY"));
  const dup=e.checkpoint();
  dup.entities.push(structuredClone(dup.entities[0]!));
  assert.ok(diagnoseCheckpoint(checkpoint(dup)).some(f=>f.code==="DUPLICATE_ID"));
  const missing=e.checkpoint();
  missing.playerId="not-registered";
  assert.ok(diagnoseCheckpoint(checkpoint(missing)).some(f=>f.code==="MISSING_PLAYER"));
  const child=structuredClone(root);
  const changed=JSON.parse(child.snapshot.json);
  changed.clock.currentTime=10;
  const r1=checkpoint(changed,1);
  const later=structuredClone(changed);later.clock.currentTime=5;
  const r2=checkpoint(later,2);
  const history=[root,r1,r2];
  const fake={
    load:async(_ref:typeof scope,revision?:number)=>revision===undefined?history[2]!:history[revision]??null,
    replay:async(_ref:typeof scope,after=-1,limit=50)=>({checkpoints:history.filter(c=>c.revision>after).slice(0,limit),nextAfterRevision:null})
  };
  const report=await diagnoseTimeline(fake,scope);
  assert.equal(report.ready,false);
  assert.ok(report.findings.some(f=>f.code==="TIME_REVERSED"));
  assert.ok(report.findings.some(f=>f.code==="RESTORE_FAILED")===false);
  const altered={...fake,load:async(_ref:typeof scope,revision?:number)=>revision===1?root:revision===undefined?r2:history[revision]??null};
  assert.ok((await diagnoseTimeline(altered,scope)).findings.some(f=>f.code==="REPLAY_DRIFT"));
});
test("privacy and permission audit: model/player cannot inspect hidden NPC records; separate authorized admin can",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const repo=new SqliteCampaignRepository(db),e=Expedition.start();
    e.world.knowledge.scheduleObservation(e.reviewerId,e.stops.office,0,{topic:"secret",text:"PRIVATE_NPC_CANARY"});
    e.simulation.advanceTo(0);
    await repo.initialize({...scope,name:"Privacy",snapshot:inspectSnapshot(JSON.stringify(e.checkpoint()))});
    const reader=new PlayerContextReader(repo);
    const player={...scope,playerId:e.playerId,currentRevision:0,playerAvailable:true};
    for(const query of [{kind:"status"},{kind:"knowledge"},{kind:"known_history"},{kind:"known_entity",entityId:e.reviewerId}]){
      const response=await reader.query({...scope,version:1,kind:"query",requestId:"privacy",query},player);
      assert.equal(JSON.stringify(response).includes("PRIVATE_NPC_CANARY"),false);
    }
    const inspector=new AdminInspector(repo,new CampaignHistoryReader(db));
    const blocked=await inspector.checkpoint(scope,{...scope,adminId:"intruder",canInspect:false} as never);
    assert.equal(blocked.status,"rejected");
    const admin=await inspector.checkpoint(scope,{...scope,adminId:"auditor",canInspect:true});
    assert.equal(admin.status,"available");
    assert.ok(JSON.stringify(admin).includes("PRIVATE_NPC_CANARY"));
    assert.equal((await inspector.checkpoint({...scope,timelineId:"other"},{...scope,adminId:"auditor",canInspect:true})).status,"rejected");
  }finally{db.close();}
});
test("missing campaign never receives a release-ready report",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const repo=new SqliteCampaignRepository(db);
    const report=await diagnoseTimeline(repo,scope);
    assert.equal(report.ready,false);
    assert.equal(report.headRevision,null);
    assert.ok(report.findings.some(f=>f.code==="NO_HEAD"));
  }finally{db.close();}
});
