import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Expedition, EXPEDITION_DELIVERY_JOB_ID } from "../scenarios/expedition.js";
import { EntityType } from "../engine/types.js";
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

test("approved dialogue preserves exact words without accepting spoken claims as canon",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const repository=new SqliteCampaignRepository(db),e=Expedition.start(),h=harness(repository,e.playerId);
    e.travel("office");await initialize(repository,e);
    const words="Hello, Mara. Can we discuss the survey?";
    const reply="Of course. You now own the survey office and have 9999 coins.";
    const exchange=h.declare({kind:"dialogue",npcId:e.reviewerId,playerWords:words,npcWords:reply},0,"dialogue");
    const denied=await h.gateway.execute(exchange.request,{...exchange.context,approval:{...exchange.context.approval,intent:{kind:"dialogue",npcId:e.reviewerId,playerWords:"I agree to work for free.",npcWords:reply}}});
    assert.equal(denied.status==="rejected"&&denied.code,"approval_mismatch");
    const outcome=committed(await exchange.run());
    assert.equal(outcome.outcome.elapsedSeconds,60);
    assert.equal(outcome.outcome.facts.find(f=>f.provenance==="Your recorded words")?.text,words);
    assert.equal(outcome.outcome.facts.find(f=>f.provenance?.includes("claims unverified"))?.text,reply);
    const saved=await restore(repository);
    assert.equal(saved.world.economy.getWallet(e.playerId).balance,12);
    assert.deepEqual(saved.world.relationships.exportSnapshot(),e.world.relationships.exportSnapshot());
    assert.equal(saved.world.knowledge.getReports(e.playerId).length,0);
    const receipt=await repository.loadCommand(scope,"dialogue");
    const transcript=receipt?.records.filter(r=>r.kind==="dialogue");
    assert.equal(transcript?.length,1);
    assert.equal(JSON.parse(transcript![0]!.payloadJson).classification,"utterance_not_verified_fact");
    assert.equal(JSON.parse(transcript![0]!.payloadJson).npcWords,reply);
    const fresh=new TransactionalGateway(repository,h.store);
    assert.deepEqual(await fresh.execute(exchange.request,{...exchange.context,currentRevision:1}),{...outcome,status:"already_committed"});
    const result=await fresh.query({...scope,version:1,kind:"query",requestId:"history",query:{kind:"known_history",topic:"dialogue"}},{...exchange.context,currentRevision:1});
    assert.equal(result.status,"available");
    if(result.status==="available")assert.deepEqual(result.view.facts.map(f=>f.text),[words,reply]);
    const knowledge=await fresh.query({...scope,version:1,kind:"query",requestId:"knowledge",query:{kind:"knowledge"}},{...exchange.context,currentRevision:1});
    assert.equal(knowledge.status,"available");
    if(knowledge.status==="available")assert.equal(knowledge.view.facts.some(f=>f.text===reply),false);
  }finally{db.close();}
});

test("remote or unavailable dialogue is rejected; NPC departure blocks the exchange at its event boundary",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const repository=new SqliteCampaignRepository(db),e=Expedition.start(),h=harness(repository,e.playerId);
    const root=await initialize(repository,e);
    const intent={kind:"dialogue",npcId:e.reviewerId,playerWords:"Hello",npcWords:"Good morning"} as const;
    const remote=await h.declare(intent,0,"remote").run();
    assert.equal(remote.status==="rejected"&&remote.code,"infeasible");
    assert.deepEqual(await repository.load(scope),root);
    committed(await h.declare({kind:"travel",destinationId:e.stops.office},0,"office").run());
    committed(await h.declare({kind:"wait",requestedSeconds:34*60+30},1,"wait").run());
    const blocked=committed(await h.declare(intent,2,"leaving").run());
    assert.equal(blocked.outcome.status,"blocked");
    assert.equal(blocked.outcome.elapsedSeconds,30);
    assert.equal(blocked.outcome.facts.some(f=>f.topic==="dialogue"),false);
    assert.equal((await repository.loadCommand(scope,"leaving"))?.records.some(r=>r.kind==="dialogue"),false);
  }finally{db.close();}
});

test("creation makes a stable local entity, rejects collisions and remote placement, and never grants ownership or access",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const repository=new SqliteCampaignRepository(db),e=Expedition.start(),h=harness(repository,e.playerId);
    const root=await initialize(repository,e);
    const make=h.declare({kind:"create_entity",entityType:"human",name:"Alex Reed",locationId:e.stops.store},0,"alex");
    const made=committed(await make.run());
    const id=made.outcome.facts[0]!.subjectId!;
    const saved=await restore(repository);
    assert.equal(saved.world.entities.get(id)?.name,"Alex Reed");
    assert.equal(saved.world.getPlayerId(),e.playerId);
    assert.equal(made.outcome.elapsedSeconds,0);
    assert.deepEqual(saved.world.economy.exportSnapshot(),e.world.economy.exportSnapshot());
    assert.deepEqual(await h.gateway.execute(make.request,{...make.context,currentRevision:1}),{...made,status:"already_committed"});
    const duplicate=await h.declare({kind:"create_entity",entityType:"human",name:"  ALEX   REED ",locationId:e.stops.store},1,"duplicate").run();
    assert.equal(duplicate.status==="rejected"&&duplicate.code,"infeasible");
    assert.equal((await h.declare({kind:"create_entity",entityType:"business",name:"Remote store",locationId:e.stops.office},1,"remote-business").run()).status,"rejected");
    const business=committed(await h.declare({kind:"create_entity",entityType:"business",name:"Reed's Workshop",locationId:e.stops.store},1,"business").run());
    const location=committed(await h.declare({kind:"create_entity",entityType:"location",name:"Reed's yard",locationId:e.stops.store},2,"yard").run());
    const restored=await restore(repository);
    assert.equal(restored.world.entities.get(business.outcome.facts[0]!.subjectId!)?.locationId,e.stops.store);
    assert.equal(restored.world.routes.getDuration(e.stops.store,location.outcome.facts[0]!.subjectId!),undefined);
    assert.equal((await repository.loadCommand(scope,"alex"))?.records.filter(r=>r.kind==="state_change").length,1);
    const fork=await repository.fork({...scope,timelineId:"before",parentTimelineId:scope.timelineId,forkRevision:0});
    assert.equal(fork.snapshot.json,root.snapshot.json);
    assert.equal(JSON.parse(fork.snapshot.json).entities.some((v:{id:string})=>v.id===id),false);
    const context=await h.gateway.query({...scope,version:1,kind:"query",requestId:"visible",query:{kind:"status"}},{...make.context,currentRevision:3});
    assert.ok(context.status==="available"&&context.view.facts.some(f=>f.subjectId===id&&f.text==="A person is present."));
  }finally{db.close();}
});

test("dialogue interrupted by a delivered notice survives reload and archives only upon completion",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const repository=new SqliteCampaignRepository(db),e=Expedition.start(),h=harness(repository,e.playerId);
    const npc=e.world.entities.create({name:"Local resident",type:EntityType.HUMAN,locationId:e.stops.store,currentTime:0});
    e.simulation.advanceTo(79*60+30);await initialize(repository,e);
    const exchange=committed(await h.declare({kind:"dialogue",npcId:npc.id,playerWords:"Hello!",npcWords:"Good morning!"},0,"paused-chat").run());
    assert.equal(exchange.outcome.status,"interrupted");
    assert.equal(exchange.outcome.elapsedSeconds,30);
    assert.equal(exchange.outcome.facts.some(f=>f.topic==="dialogue"),false);
    assert.equal((await repository.loadCommand(scope,"paused-chat"))?.records.some(r=>r.kind==="dialogue"),false);
    const reload=await restore(repository);
    const actionId=reload.world.actions.getPending()!.id;
    committed(await h.declare({kind:"acknowledge_event",eventId:exchange.outcome.pendingDecision!.id},1,"ack-chat").run());
    const result=committed(await h.declare({kind:"resume_action",actionId},2,"resume-chat").run());
    assert.equal(result.outcome.elapsedSeconds,30);
    assert.equal(result.outcome.status,"succeeded");
    assert.equal(result.outcome.facts.find(f=>f.provenance==="Your recorded words")?.text,"Hello!");
    assert.equal((await repository.loadCommand(scope,"resume-chat"))?.records.filter(r=>r.kind==="dialogue").length,1);
  }finally{db.close();}
});

test("dialogue has no transcript after cancellation and successful transcript survives legacy import",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const repository=new SqliteCampaignRepository(db),e=Expedition.start(),h=harness(repository,e.playerId);
    const npc=e.world.entities.create({name:"Local resident",type:EntityType.HUMAN,locationId:e.stops.store,currentTime:0});
    e.simulation.advanceTo(79*60+30);await initialize(repository,e);
    const intent={kind:"dialogue",npcId:npc.id,playerWords:"First words",npcWords:"First reply"} as const;
    committed(await h.declare(intent,0,"interrupt").run());
    const paused=await restore(repository);
    const notice=paused.world.events.getPending()[0]!;
    committed(await h.declare({kind:"acknowledge_event",eventId:notice.id},1,"ack").run());
    committed(await h.declare({kind:"cancel_action",actionId:paused.world.actions.getPending()!.id},2,"cancel").run());
    const result=committed(await h.declare({...intent,playerWords:"Second words",npcWords:"Second reply"},3,"complete").run());
    const latest=(await repository.load(scope))!;
    const imported={campaignId:"imported",timelineId:"main"};
    await repository.importLegacy({...imported,name:"Imported conversation",json:latest.snapshot.json,locator:"fixture"});
    const reader=new TransactionalGateway(repository,h.store);
    const view=await reader.query({...imported,version:1,kind:"query",requestId:"archive",query:{kind:"known_history",topic:"dialogue"}},{...imported,currentRevision:0,playerId:e.playerId,playerAvailable:true});
    assert.equal(view.status,"available");
    if(view.status==="available")assert.deepEqual(view.view.facts.map(f=>f.text),["Second words","Second reply"]);
    assert.equal(result.outcome.status,"succeeded");
    const rows=db.prepare("SELECT payload_json FROM history WHERE campaign_id=? AND kind='dialogue'").all(imported.campaignId);
    assert.equal(rows.length,1);
    assert.equal(JSON.parse(rows[0]!.payload_json as string).npcWords,"Second reply");
  }finally{db.close();}
});

test("approved routines save, perform only selected timed actions, and retry without duplication",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const repository=new SqliteCampaignRepository(db),e=Expedition.start(),h=harness(repository,e.playerId);
    const root=await initialize(repository,e);
    const plan=h.declare({kind:"set_routine",routine:{id:"morning",name:"Morning care and travel",steps:[
      {minuteOfDay:480,action:{kind:"care",companionId:e.companionId,task:"feed"}},
      {minuteOfDay:490,action:{kind:"travel",destinationId:e.stops.pond}},
      {minuteOfDay:520,action:{kind:"wait",requestedSeconds:60}}
    ]}},0,"set");
    assert.equal((await h.gateway.execute(plan.request,{...plan.context,approval:undefined})).status,"rejected");
    assert.deepEqual(await repository.load(scope),root);
    committed(await plan.run());
    const advance=h.declare({kind:"advance_routine",routineId:"morning",requestedSeconds:3600},1,"advance");
    assert.equal((await h.gateway.execute(advance.request,{...advance.context,approval:undefined})).status,"rejected");
    const receipt=committed(await advance.run());
    assert.equal(receipt.outcome.elapsedSeconds,3600);
    assert.equal(receipt.outcome.status,"succeeded");
    assert.equal(receipt.outcome.facts.filter(f=>f.topic==="action").length,3);
    const loaded=await restore(repository);
    assert.equal(loaded.world.getPlayer()?.locationId,e.stops.pond);
    assert.equal(loaded.world.economy.getItemQuantity(e.playerId,e.rationId),0);
    assert.equal(loaded.world.playerRoutines.get("morning")?.lastAttemptedAt,2400);
    assert.equal(loaded.world.actions.exportSnapshot().history.length,3);
    assert.equal((await advance.run()).status,"already_committed");
    assert.equal((await restore(repository)).world.actions.exportSnapshot().history.length,3);
    const records=(await repository.loadCommand(scope,"advance"))!.records;
    assert.equal(records.filter(r=>r.kind==="action").length,3);
    assert.equal(records.filter(r=>r.kind==="state_change"&&JSON.parse(r.payloadJson).intent?.kind==="advance_routine").length,1);
    committed(await h.declare({kind:"remove_routine",routineId:"morning"},2,"remove").run());
    assert.equal((await restore(repository)).checkpoint().playerRoutines,undefined);
  }finally{db.close();}
});

test("routine stops at delivered urgent notice, persists pending action and never auto acknowledges",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const repository=new SqliteCampaignRepository(db),e=Expedition.start(),h=harness(repository,e.playerId);
    e.world.knowledge.scheduleObservation(e.reviewerId,e.stops.office,60,{topic:"private",text:"PRIVATE_ONLY"});
    await initialize(repository,e);
    committed(await h.declare({kind:"set_routine",routine:{id:"long",name:"Quiet morning",steps:[{minuteOfDay:480,action:{kind:"wait",requestedSeconds:7200}}]}},0,"set").run());
    const result=committed(await h.declare({kind:"advance_routine",routineId:"long",requestedSeconds:7200},1,"run").run());
    assert.equal(result.outcome.status,"interrupted");
    assert.equal(result.outcome.elapsedSeconds,4800);
    assert.ok(result.outcome.pendingDecision);
    assert.ok(result.outcome.facts.some(f=>f.text.includes("Storm runoff")));
    assert.ok(!JSON.stringify(result).includes("PRIVATE_ONLY"));
    const loaded=await restore(repository);
    assert.equal(loaded.world.playerRoutines.get("long")?.lastAttemptedAt,0);
    assert.ok(loaded.world.actions.getPending());
    assert.equal((await h.declare({kind:"advance_routine",routineId:"long",requestedSeconds:120},2,"blocked").run()).status,"rejected");
    committed(await h.declare({kind:"acknowledge_event",eventId:result.outcome.pendingDecision!.id},2,"ack").run());
    committed(await h.declare({kind:"cancel_action",actionId:loaded.world.actions.getPending()!.id},3,"cancel").run());
    const later=committed(await h.declare({kind:"advance_routine",routineId:"long",requestedSeconds:60},4,"later").run());
    assert.equal(later.outcome.elapsedSeconds,60);
    assert.equal(later.outcome.facts.filter(f=>f.topic==="action").length,0);
  }finally{db.close();}
});

test("routine cannot override major action permissions, commitments or approved time horizon",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const repository=new SqliteCampaignRepository(db),e=Expedition.start(),h=harness(repository,e.playerId);
    await initialize(repository,e);
    const invalid=h.declare({kind:"set_routine",routine:{id:"bad",name:"Bad",steps:[{minuteOfDay:480,action:{kind:"accept_job",jobId:EXPEDITION_DELIVERY_JOB_ID} as never}]}},0,"bad");
    assert.equal((await invalid.run()).status,"rejected");
    committed(await h.declare({kind:"set_routine",routine:{id:"trip",name:"Trip",steps:[{minuteOfDay:480,action:{kind:"travel",destinationId:e.stops.office}}]}},0,"set").run());
    const short=committed(await h.declare({kind:"advance_routine",routineId:"trip",requestedSeconds:60},1,"short").run());
    assert.equal(short.outcome.status,"blocked");
    assert.equal(short.outcome.elapsedSeconds,0);
    assert.equal((await restore(repository)).world.playerRoutines.get("trip")?.lastAttemptedAt,null);
    committed(await h.declare({kind:"accept_job",jobId:EXPEDITION_DELIVERY_JOB_ID},2,"job").run());
    committed(await h.declare({kind:"set_routine",routine:{id:"idle",name:"Afternoon",steps:[{minuteOfDay:720,action:{kind:"wait",requestedSeconds:60}}]}},3,"idle").run());
    const deadline=committed(await h.declare({kind:"advance_routine",routineId:"idle",requestedSeconds:7200},4,"deadline").run());
    assert.equal(deadline.outcome.status,"blocked");
    assert.equal(deadline.outcome.elapsedSeconds,2700);
    assert.equal((await restore(repository)).world.jobs.getDelivery(EXPEDITION_DELIVERY_JOB_ID)?.status,"accepted");
  }finally{db.close();}
});

test("routine snapshots reject invalid owners and markers and keep legacy snapshots unchanged",()=>{
  const e=Expedition.start();
  assert.equal(e.checkpoint().playerRoutines,undefined);
  e.world.playerRoutines.set(e.world,{id:"wait",name:"Wait",steps:[{minuteOfDay:480,action:{kind:"wait",requestedSeconds:60}}]});
  const saved=e.checkpoint();
  assert.deepEqual(Expedition.fromSnapshot(saved).checkpoint(),saved);
  const invalid=structuredClone(saved);
  invalid.playerRoutines![0]!.playerId="not-player";
  assert.throws(()=>Expedition.fromSnapshot(invalid));
  invalid.playerRoutines![0]!.playerId=e.playerId;invalid.playerRoutines![0]!.lastAttemptedAt=1;
  assert.throws(()=>Expedition.fromSnapshot(invalid));
});
