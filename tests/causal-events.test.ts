import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { WorldState } from "../saves/worldstate.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType } from "../engine/types.js";
import { CAUSAL_ROUTE_CHECK,parseCausalProposal } from "../engine/causal-events.js";
import { CausalProposalCoordinator } from "../engine/gateway/causal-coordinator.js";
import { SqliteCampaignRepository } from "../saves/persistence/sqlite-repository.js";
import { inspectSnapshot } from "../saves/persistence/contracts.js";
import { TransactionalGateway } from "../engine/gateway/executor.js";
import type { GatewayProposal,PlayerIntent } from "../engine/gateway/contracts.js";
import { PlayerContextReader } from "../engine/gateway/context.js";
import { parseGatewayRequest } from "../engine/gateway/validation.js";

const scope={campaignId:"causal",timelineId:"main"};
function scenario(){
  const w=new WorldState({name:"Causal countryside",startDate:"2030-01-01T08:00:00Z",seed:42});
  const a=w.entities.create({name:"Village",type:EntityType.LOCATION,currentTime:0});
  const b=w.entities.create({name:"Ridge",type:EntityType.LOCATION,currentTime:0});
  const p=w.entities.create({name:"Player",type:EntityType.HUMAN,currentTime:0,locationId:a.id});
  const n=w.entities.create({name:"Ranger",type:EntityType.HUMAN,currentTime:0,locationId:a.id});
  const recipient=w.entities.create({name:"Caretaker",type:EntityType.HUMAN,currentTime:0,locationId:a.id});
  w.setPlayer(p.id);
  w.routes.add({originId:a.id,destinationId:b.id,durationSeconds:300});
  w.routes.add({originId:b.id,destinationId:a.id,durationSeconds:300});
  const s=new SimulationCoordinator(w);
  const source=w.routes.scheduleAccessChange(a.id,b.id,10,false,true);
  const proposal={kind:"route_check" as const,causeEventId:source.id,originId:a.id,witnessId:n.id};
  return {w,s,a,b,p,n,recipient,source,proposal};
}

test("only actual completed state transitions can ground a bounded causal proposal; quiet days need none",()=>{
  const {w,s,a,b,p,source,proposal}=scenario();
  const initial=s.checkpoint();
  assert.equal(w.causalEvents.validate(proposal),undefined);
  assert.deepEqual(s.checkpoint(),initial);
  assert.equal(parseCausalProposal({...proposal,priority:4,requiresPlayer:true}),undefined);
  assert.equal(parseCausalProposal({...proposal,text:"Invent disaster"}),undefined);
  assert.equal(parseGatewayRequest({...scope,version:1,kind:"propose",proposalId:"bad",expectedRevision:0,intent:proposal}).status,"rejected");
  s.advanceTo(10);
  const saved=s.checkpoint();
  assert.equal(w.causalEvents.validate({...proposal,causeEventId:"event-999"}),undefined);
  assert.equal(w.causalEvents.validate({...proposal,witnessId:p.id}),undefined);
  assert.equal(w.causalEvents.validate({...proposal,originId:b.id}),undefined);
  assert.deepEqual(s.checkpoint(),saved);
  const noop=w.routes.scheduleAccessChange(a.id,b.id,15,false,true);
  s.advanceTo(15);
  assert.equal(w.causalEvents.validate({...proposal,causeEventId:noop.id}),undefined);
  assert.equal(w.causalEvents.validate(proposal)?.causeEventId,source.id);
  // No proposal is necessary, and the NPC has not been forced into an incident.
  s.advanceTo(86410);
  assert.equal(w.events.getHistory().some(r=>r.event.type===CAUSAL_ROUTE_CHECK),false);
  assert.equal(w.knowledge.getReports(p.id).length,0);
  assert.equal(w.causalEvents.validate(proposal),undefined);
});

test("NPC handles a grounded event privately, without player interruption or RNG changes; persists once",()=>{
  const {w,s,p,n,recipient,proposal}=scenario();
  s.advanceTo(10);
  const random=w.random.exportSnapshot();
  const event=w.causalEvents.schedule({...proposal,recipientId:recipient.id});
  assert.equal(event.dueAt,70);
  assert.equal(event.requiresPlayer,false);
  assert.equal(w.causalEvents.validate(proposal),undefined);
  const restored=SimulationCoordinator.fromSnapshot(s.checkpoint());
  const processed=restored.advanceTo(180);
  assert.equal(processed.interruptedBy,null);
  assert.equal(restored.world.getTime(),180);
  assert.equal(restored.world.knowledge.getReports(n.id).length,1);
  assert.equal(restored.world.knowledge.getReports(recipient.id).length,1);
  assert.equal(restored.world.knowledge.getReports(p.id).length,0);
  assert.deepEqual(restored.world.random.exportSnapshot(),random);
  assert.equal(restored.world.causalEvents.validate(proposal),undefined);
  assert.equal(w.knowledge.getReports(recipient.id).length,0);
});

test("superseded evidence or relocated witness safely skips instead of inventing an observation",()=>{
  for(const mode of ["route","witness"]){
    const {w,s,a,b,n,proposal}=scenario();
    s.advanceTo(10);
    const check=w.causalEvents.schedule(proposal);
    if(mode==="route"){
      w.routes.scheduleAccessChange(a.id,b.id,30,true,true);
      w.routes.scheduleAccessChange(a.id,b.id,40,false,true);
    }else{
      w.entities.update(n.id,{locationId:b.id},w.getTime());
    }
    s.advanceTo(90);
    assert.equal(w.events.getHistory().find(r=>r.event.id===check.id)?.outcome,"skipped");
    assert.equal(w.knowledge.getReports(n.id).length,0);
    assert.equal(w.causalEvents.validate(proposal),undefined);
  }
});

test("routine wait remains uninterrupted by informational or stale delivered closure notices",()=>{
  for(const superseded of [false,true]){
    const {w,s,a,b,p,n,proposal}=scenario();
    if(superseded)w.relationships.makePromise(p.id,n.id,{scope:"meeting",description:"Meet at ridge",locationId:b.id,deadline:3600});
    s.advanceTo(10);
    w.causalEvents.schedule({...proposal,recipientId:p.id});
    if(superseded)w.routes.scheduleAccessChange(a.id,b.id,90,true,true);
    const result=s.submitAction({kind:"wait",actorId:p.id,durationSeconds:180});
    assert.equal(result.status,"succeeded");
    assert.equal(w.knowledge.getReports(p.id).length,1);
    assert.equal(w.events.getPending().some(e=>e.type==="knowledge.player-alert"),false);
  }
});

test("transactional causal proposal persists and replays, and material delivered notice pauses routine until separately acknowledged",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const {w,s,a,b,p,n,proposal}=scenario();
    const promise=w.relationships.makePromise(p.id,n.id,{scope:"meeting",description:"Meet at ridge",locationId:b.id,deadline:7200});
    s.advanceTo(10);
    const repository=new SqliteCampaignRepository(db);
    const original=await repository.initialize({...scope,name:"Causal",snapshot:inspectSnapshot(JSON.stringify(s.checkpoint()))});
    const coordinator=new CausalProposalCoordinator(repository,scope);
    const input={proposalId:"closure-check",expectedRevision:0,proposal:{...proposal,recipientId:p.id}};
    assert.deepEqual(await coordinator.commit({...input,proposal:{...input.proposal,priority:4}}),{status:"rejected",code:"malformed"});
    assert.deepEqual(await repository.load(scope),original);
    db.exec("CREATE TRIGGER fail_causal BEFORE INSERT ON commands BEGIN SELECT RAISE(ABORT,'synthetic failure'); END;");
    assert.deepEqual(await coordinator.commit(input),{status:"rejected",code:"storage_failure"});
    assert.deepEqual(await repository.load(scope),original);
    db.exec("DROP TRIGGER fail_causal");
    const committed=await coordinator.commit(input);
    assert.equal(committed.status,"committed");
    if(committed.status!=="committed")assert.fail();
    assert.deepEqual(await coordinator.commit(input),{...committed,status:"already_committed"});
    assert.deepEqual(await coordinator.commit({...input,proposal:{...proposal,recipientId:n.id}}),{status:"rejected",code:"command_conflict"});
    assert.deepEqual(await coordinator.commit({...input,proposalId:"stale"}),{status:"rejected",code:"revision_conflict"});
    const checkpoint=(await repository.load(scope))!;
    assert.equal(checkpoint.snapshot.simulationTime,10);
    const reader=new PlayerContextReader(repository);
    const ctx=(currentRevision:number)=>({...scope,playerId:p.id,currentRevision,playerAvailable:true});
    const request={...scope,version:1 as const,kind:"query" as const,requestId:"known",query:{kind:"knowledge" as const}};
    const before=await reader.query(request,ctx(1));
    assert.ok(!JSON.stringify(before).includes("route-access"));
    const proposals=new Map<string,GatewayProposal>();
    const gateway=new TransactionalGateway(repository,{load:async(_scope,id)=>proposals.get(id)??null});
    async function run(intent:PlayerIntent,revision:number,id:string){
      const candidate:GatewayProposal={...scope,version:1,kind:"propose",proposalId:id,expectedRevision:revision,intent};
      proposals.set(id,candidate);
      return gateway.execute({...scope,version:1,kind:"execute",commandId:id,proposalId:id,expectedRevision:revision},
        {...ctx(revision),approval:{...scope,playerId:p.id,proposalId:id,expectedRevision:revision,intent}});
    }
    const set=await run({kind:"set_routine",routine:{id:"later",name:"Routine",steps:[{minuteOfDay:600,action:{kind:"wait",requestedSeconds:60}}]}},1,"set");
    assert.equal(set.status,"committed");
    const stopped=await run({kind:"advance_routine",routineId:"later",requestedSeconds:600},2,"advance");
    assert.equal(stopped.status,"committed");
    if(stopped.status!=="committed")assert.fail();
    assert.equal(stopped.outcome.status,"interrupted");
    assert.equal(stopped.outcome.elapsedSeconds,120);
    assert.ok(stopped.outcome.pendingDecision);
    assert.ok(stopped.outcome.facts.some(f=>f.text.includes("The route from Village to Ridge is closed.")));
    for(const hidden of ["causal.route-check","causeEventId","sourceReportId","routes.access-change"])assert.equal(JSON.stringify(stopped).includes(hidden),false);
    const now=SimulationCoordinator.fromSnapshot(JSON.parse((await repository.load(scope))!.snapshot.json));
    assert.equal(now.world.relationships.getPromise(promise.id)?.status,"pending");
    assert.equal(now.world.getPlayer()?.locationId,a.id);
    assert.equal(now.world.actions.getPending(),null);
    const acknowledged=await run({kind:"acknowledge_event",eventId:stopped.outcome.pendingDecision!.id},3,"ack");
    assert.equal(acknowledged.status,"committed");
    assert.equal((await coordinator.commit(input)).status,"already_committed");
  }finally{db.close();}
});
