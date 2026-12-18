import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Expedition, EXPEDITION_DELIVERY_JOB_ID } from "../scenarios/expedition.js";
import { inspectSnapshot } from "../saves/persistence/contracts.js";
import { SqliteCampaignRepository } from "../saves/persistence/sqlite-repository.js";
import { TransactionalGateway } from "../engine/gateway/executor.js";
import type { GatewayProposal, PlayerIntent, GatewayExecutionResult } from "../engine/gateway/contracts.js";
const scope={campaignId:"campaign",timelineId:"main"};
function harness(repository:SqliteCampaignRepository,playerId:string){
  const proposals=new Map<string,GatewayProposal>();
  const store={async load(s:typeof scope,id:string){return s.campaignId===scope.campaignId&&s.timelineId===scope.timelineId?proposals.get(id)??null:null;}};
  const gateway=new TransactionalGateway(repository,store);
  function declare(intent:PlayerIntent,revision:number,commandId:string,proposalId=commandId){
    const proposal:GatewayProposal={...scope,version:1,kind:"propose",proposalId,expectedRevision:revision,intent};
    proposals.set(proposalId,proposal);
    const request={...scope,version:1 as const,kind:"execute" as const,commandId,proposalId,expectedRevision:revision};
    const context={...scope,playerId,playerAvailable:true,currentRevision:revision,approval:{...scope,playerId,proposalId,expectedRevision:revision,intent}};
    return {request,context,run:()=>gateway.execute(request,context)};
  }
  return {gateway,store,declare};
}
function committed(r:GatewayExecutionResult){
  if(r.status!=="committed")assert.fail(JSON.stringify(r));
  return r;
}
async function initialize(repo:SqliteCampaignRepository,e:Expedition){
  return repo.initialize({...scope,name:"Expedition",snapshot:inspectSnapshot(JSON.stringify(e.checkpoint()))});
}
async function restore(repo:SqliteCampaignRepository){return Expedition.fromSnapshot(JSON.parse((await repo.load(scope))!.snapshot.json));}

test("approved delivery, travel and payout persist once; original receipt survives reopening and later revisions",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"gateway-")),path=join(dir,"campaign.sqlite");
  const e=Expedition.start();
  let db=new DatabaseSync(path);
  try{
    let repository=new SqliteCampaignRepository(db);
    await initialize(repository,e);
    const h=harness(repository,e.playerId);
    committed(await h.declare({kind:"accept_job",jobId:EXPEDITION_DELIVERY_JOB_ID},0,"accept").run());
    const travel=committed(await h.declare({kind:"travel",destinationId:e.stops.office},1,"travel").run());
    assert.equal(travel.outcome.elapsedSeconds,35*60);
    const deliver=h.declare({kind:"complete_job",jobId:EXPEDITION_DELIVERY_JOB_ID},2,"deliver");
    const payout=committed(await deliver.run());
    assert.equal((await restore(repository)).world.economy.getWallet(e.playerId).balance,36);
    committed(await h.declare({kind:"wait",requestedSeconds:60},3,"wait").run());
    db.close();db=new DatabaseSync(path);repository=new SqliteCampaignRepository(db);
    const reopened=new TransactionalGateway(repository,h.store);
    assert.deepEqual(await reopened.execute(deliver.request,{...deliver.context,currentRevision:4}),{...payout,status:"already_committed"});
    const receipt=await repository.loadCommand(scope,"deliver");
    assert.equal(receipt?.records.filter(r=>r.kind==="transaction").length,1);
    assert.equal(receipt?.records.filter(r=>r.kind==="command").length,1);
    assert.equal(receipt?.records.filter(r=>r.kind==="outcome").length,1);
    assert.equal((await repository.load(scope))?.revision,4);
    assert.equal((await restore(repository)).world.economy.getWallet(e.playerId).balance,36);
    const replacement=h.declare({kind:"wait",requestedSeconds:1},4,"deliver","replacement");
    assert.equal((await reopened.execute(replacement.request,replacement.context)).status,"rejected");
  }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});

test("approval, scope, malformed intent, infeasibility and stale revision never mutate persisted state",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const repository=new SqliteCampaignRepository(db),e=Expedition.start(),h=harness(repository,e.playerId);
    const root=await initialize(repository,e);
    const wait=h.declare({kind:"wait",requestedSeconds:60},0,"wait");
    const rejects=[await h.gateway.execute(wait.request,{...wait.context,approval:undefined}),
      await h.gateway.execute({...wait.request,timelineId:"other"},wait.context),
      await h.gateway.execute({...wait.request,roll:20} as typeof wait.request,wait.context),
      await h.gateway.execute(wait.request,{...wait.context,approval:{...wait.context.approval,intent:{kind:"wait",requestedSeconds:1}}}),
      await h.declare({kind:"travel",destinationId:"missing"},0,"missing").run(),
      await h.declare({kind:"wait",requestedSeconds:60},1,"stale").run()];
    assert.deepEqual(rejects.map(r=>r.status==="rejected"?r.code:r.status),["approval_required","scope_mismatch","malformed","approval_mismatch","infeasible","revision_conflict"]);
    assert.deepEqual(await repository.load(scope),root);
    assert.equal(await repository.loadCommand(scope,"missing"),null);
    const [first,second]=await Promise.all([wait.run(),wait.run()]);
    assert.deepEqual([first.status,second.status].sort(),["already_committed","committed"]);
    assert.equal((await repository.load(scope))?.snapshot.simulationTime,60);
  }finally{db.close();}
});

test("care, field survey and research use persisted engine rules",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const repository=new SqliteCampaignRepository(db),e=Expedition.start(),h=harness(repository,e.playerId);
    e.buyRations(1);
    await initialize(repository,e);
    committed(await h.declare({kind:"care",companionId:e.companionId,task:"feed"},0,"feed").run());
    committed(await h.declare({kind:"travel",destinationId:e.stops.pond},1,"pond").run());
    const survey=committed(await h.declare({kind:"survey",requestedMinutes:15},2,"survey").run());
    assert.equal(survey.outcome.status,"succeeded");
    const reloaded=await restore(repository);
    assert.equal(reloaded.world.actions.getSurveyNotes(e.playerId).length,1);
    assert.equal(reloaded.world.economy.getItemQuantity(e.playerId,e.rationId),1);
    // Set up a separate revision-zero scenario with completed notes and reviewer present.
    const e2=Expedition.start();
    e2.travel("pond");e2.survey(15);const trip=e2.travel("office");
    if(trip.status==="interrupted"){e2.simulation.acknowledgeEvent(trip.event.id);e2.simulation.resumeAction();}
    e2.simulation.advanceTo(4*3600);
    const db2=new DatabaseSync(":memory:");
    try{
      const r2=new SqliteCampaignRepository(db2),h2=harness(r2,e2.playerId);
      await initialize(r2,e2);
      const review=committed(await h2.declare({kind:"submit_research",question:"Does tide affect wildlife?",hypothesis:"Low tide exposes food."},0,"report").run());
      assert.ok(review.outcome.facts.some(f=>f.topic==="research"));
      assert.equal((await restore(r2)).world.research.exportSnapshot().length,1);
    }finally{db2.close();}
  }finally{db.close();}
});

test("delivered interruption can be acknowledged and resumed or cancelled; hidden event payload stays private",async()=>{
  for(const mode of ["resume_action","cancel_action"] as const){
    const db=new DatabaseSync(":memory:");
    try{
      const repository=new SqliteCampaignRepository(db);
      const raw=readFileSync(new URL("./fixtures/baseline/interrupted-expedition.json",import.meta.url),"utf8");
      const e=Expedition.fromSnapshot(JSON.parse(raw)),h=harness(repository,e.playerId);
      await repository.importLegacy({...scope,name:"Paused",json:raw,locator:"fixture"});
      const pending=e.world.actions.getPending()!,alert=e.world.events.getPending().find(x=>x.type==="knowledge.player-alert")!;
      const denied=await h.declare({kind:"acknowledge_event",eventId:"hidden"},0,"hidden").run();
      assert.equal(denied.status,"rejected");
      committed(await h.declare({kind:"acknowledge_event",eventId:alert.id},0,"ack").run());
      const result=committed(await h.declare({kind:mode,actionId:pending.id},1,"finish").run());
      assert.equal(result.outcome.status,mode==="resume_action"?"blocked":"cancelled");
      assert.equal((await restore(repository)).world.actions.getPending(),null);
      for(const key of ["random","npcProfile","routes.access-change","sourceReportId","roll"])assert.equal(JSON.stringify(result).includes(key),false);
    }finally{db.close();}
  }
});

test("SQLite transaction failure rolls back all effects and retry commits exactly once",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const repository=new SqliteCampaignRepository(db),e=Expedition.start(),h=harness(repository,e.playerId);
    const original=await initialize(repository,e);
    db.exec("CREATE TRIGGER fail_gateway BEFORE INSERT ON commands BEGIN SELECT RAISE(ABORT,'private SQL error'); END;");
    const wait=h.declare({kind:"wait",requestedSeconds:60},0,"wait");
    const failed=await wait.run();
    assert.equal(failed.status==="rejected"&&failed.code,"storage_failure");
    assert.equal(JSON.stringify(failed).includes("private SQL"),false);
    assert.deepEqual(await repository.load(scope),original);
    assert.equal(await repository.loadCommand(scope,"wait"),null);
    db.exec("DROP TRIGGER fail_gateway");
    committed(await wait.run());
    assert.equal((await repository.load(scope))?.snapshot.simulationTime,60);
  }finally{db.close();}
});

test("new long wait commits interruption and resumes with incremental elapsed time",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const repository=new SqliteCampaignRepository(db),e=Expedition.start(),h=harness(repository,e.playerId);
    await initialize(repository,e);
    const wait=committed(await h.declare({kind:"wait",requestedSeconds:6*3600},0,"long").run());
    assert.equal(wait.outcome.status,"interrupted");
    assert.equal(wait.outcome.elapsedSeconds,80*60);
    assert.ok(wait.outcome.pendingDecision);
    const paused=await restore(repository);
    const actionId=paused.world.actions.getPending()!.id;
    committed(await h.declare({kind:"acknowledge_event",eventId:wait.outcome.pendingDecision.id},1,"ack").run());
    const resume=committed(await h.declare({kind:"resume_action",actionId},2,"resume").run());
    assert.equal(resume.outcome.status,"succeeded");
    assert.equal(resume.outcome.elapsedSeconds,6*3600-80*60);
    assert.equal((await repository.load(scope))?.snapshot.simulationTime,6*3600);
    assert.equal((await repository.loadCommand(scope,"long"))?.records.some(r=>r.kind==="event"),true);
  }finally{db.close();}
});
