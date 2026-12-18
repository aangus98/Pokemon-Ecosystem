import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { canonBaseline,extendCanon,validateCanon } from "../engine/canon.js";
import { EntityType,EntityStatus } from "../engine/types.js";
import { Expedition } from "../scenarios/expedition.js";
import { WorldState } from "../saves/worldstate.js";
import type { WorldSnapshot } from "../saves/worldstate.js";
import { SqliteCampaignRepository } from "../saves/persistence/sqlite-repository.js";
import { inspectSnapshot } from "../saves/persistence/contracts.js";
import { TransactionalGateway } from "../engine/gateway/executor.js";
import { PlayerContextReader } from "../engine/gateway/context.js";
import type { GatewayProposal,PlayerIntent } from "../engine/gateway/contracts.js";

const scope={campaignId:"canon",timelineId:"main"};
const envelope=(s:WorldSnapshot)=>inspectSnapshot(JSON.stringify(s));
const request=(s:WorldSnapshot,expectedRevision:number,commandId:string)=>({...scope,expectedRevision,commandId,snapshot:envelope(s),sources:[{sourceId:"test",locator:"test:canon"}],history:[{kind:"outcome" as const,sourceId:"test",simulationTime:s.clock.currentTime,correlationId:commandId,payloadJson:"{}"}]});
const restore=(s:WorldSnapshot)=>WorldState.fromSnapshot(s);

test("foundation provenance is explicitly adopted; legacy identities are not assigned fictional sources or events",()=>{
  const e=Expedition.start(),raw=e.checkpoint(),time=raw.clock.currentTime;
  assert.equal(raw.canonRegistry,undefined);
  assert.deepEqual(restore(raw).exportSnapshot(),e.simulation.checkpoint());
  const baseline=canonBaseline(raw.entities,time,new Map([[e.stops.store,"PRIVATE FOUNDATION SOURCE"]]));
  const store=baseline.identities.find(r=>r.entityId===e.stops.store)!;
  assert.equal(store.layer,"foundational");assert.deepEqual(store.origin,{kind:"foundation",sourceId:"PRIVATE FOUNDATION SOURCE"});
  assert.equal(baseline.identities.find(r=>r.entityId===e.playerId)?.origin.kind,"checkpoint");
  assert.deepEqual(baseline.history,[]);
  assert.throws(()=>canonBaseline(raw.entities,time,new Map([["missing","source"]])),/foundational source/);
  raw.canonRegistry=baseline;
  const restored=restore(raw);
  restored.entities.move(e.playerId,e.stops.office,0);
  const updated=restored.exportSnapshot();
  assert.deepEqual(updated.canonRegistry,baseline);
  assert.equal(updated.entities.find(r=>r.id===e.playerId)?.locationId,e.stops.office);
  const newPerson=restored.entities.create({type:EntityType.HUMAN,name:"New researcher",locationId:e.stops.office,currentTime:0});
  const added=restored.exportSnapshot().canonRegistry!;
  assert.equal(added.identities.find(r=>r.entityId===newPerson.id)?.layer,"campaign");
  assert.deepEqual(added.history,[{layer:"evolving_history",kind:"identity_established",entityId:newPerson.id,at:0}]);
  assert.deepEqual(restore(restored.exportSnapshot()).exportSnapshot().canonRegistry,added);
});

test("canon rejects dangling references, geographic cycles and cross-type sibling duplicates without requiring unique personal names",()=>{
  const e=Expedition.start(),raw=e.checkpoint();
  const store=raw.entities.find(r=>r.id===e.stops.store)!;
  const office=raw.entities.find(r=>r.id===e.stops.office)!;
  const habitat=raw.entities.find(r=>r.id===e.stops.pond)!;
  const duplicate=structuredClone(raw.entities);
  duplicate.push({...habitat,id:"duplicate-place",name:"  GENERAL   STORE "});
  assert.throws(()=>canonBaseline(duplicate,0),/Conflicting location/);
  duplicate.at(-1)!.locationId=office.id;
  assert.doesNotThrow(()=>canonBaseline(duplicate,0));
  const cycle=structuredClone(raw.entities);
  cycle.find(r=>r.id===store.id)!.locationId=office.id;
  cycle.find(r=>r.id===office.id)!.locationId=store.id;
  assert.throws(()=>canonBaseline(cycle,0),/cycle/);
  const person=raw.entities.find(r=>r.id===e.playerId)!;
  const sameName=[...raw.entities,{...person,id:"distinct-person"}];
  assert.doesNotThrow(()=>canonBaseline(sameName,0));
  const registry=canonBaseline(raw.entities,0);
  registry.identities[0]!.establishedLocationId="missing";
  assert.throws(()=>validateCanon(registry,raw.entities,0),/location reference/);
});

test("ordinary repository commits reject geography revisions, provenance changes and removed registry; forks preserve original canon",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const repo=new SqliteCampaignRepository(db),e=Expedition.start(),original=e.checkpoint();
    original.canonRegistry=canonBaseline(original.entities,0,new Map([[e.stops.store,"scenario:expedition-v1"]]));
    const root=await repo.initialize({...scope,name:"Canon",snapshot:envelope(original)});
    const rename=structuredClone(original);
    rename.entities.find(r=>r.id===e.stops.store)!.name="Changed store";
    await assert.rejects(repo.commit(request(rename,0,"rename")),/silently revised/);
    const forged=structuredClone(original);
    forged.canonRegistry!.identities[0]!.origin={kind:"foundation",sourceId:"invented"};
    await assert.rejects(repo.commit(request(forged,0,"provenance")),/rewritten/);
    const dropped=structuredClone(original);delete dropped.canonRegistry;
    await assert.rejects(repo.commit(request(dropped,0,"drop")),/cannot be removed/);
    assert.deepEqual(await repo.load(scope),root);
    const world=restore(original);
    const newEntity=world.entities.create({name:"Workshop",type:EntityType.BUSINESS,locationId:e.stops.store,currentTime:0});
    const next=world.exportSnapshot();
    next.canonRegistry=extendCanon(original.canonRegistry,next.entities,0,"new-business");
    const spoof=structuredClone(next);
    const entry=spoof.canonRegistry!.identities.at(-1)!;
    entry.origin={kind:"engine",commandId:"different-command"};
    spoof.canonRegistry!.history[0]!.commandId="different-command";
    await assert.rejects(repo.commit(request(spoof,0,"new-business")),/new canon provenance/);
    assert.equal((await repo.commit(request(next,0,"new-business"))).status,"committed");
    const fork=await repo.fork({...scope,timelineId:"before",parentTimelineId:"main",forkRevision:0});
    assert.equal(JSON.parse(fork.snapshot.json).canonRegistry.identities.some((r:{entityId:string})=>r.entityId===newEntity.id),false);
    assert.equal(JSON.parse((await repo.load(scope))!.snapshot.json).canonRegistry.history[0].entityId,newEntity.id);
    const tampered=structuredClone(next);
    tampered.canonRegistry!.history[0]!.commandId="replacement";
    tampered.canonRegistry!.identities.at(-1)!.origin={kind:"engine",commandId:"replacement"};
    await assert.rejects(repo.commit(request(tampered,1,"tamper")),/rewritten/);
    const afterFork=await repo.fork({...scope,timelineId:"after",parentTimelineId:"main",forkRevision:1});
    assert.deepEqual(JSON.parse(afterFork.snapshot.json).canonRegistry,next.canonRegistry);
  }finally{db.close();}
});

test("gateway rejects cross-type location collision, preserves retired places, and commits only approved new identity provenance",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const repo=new SqliteCampaignRepository(db),e=Expedition.start();
    const habitat=e.world.entities.create({name:"Hidden Marsh",type:EntityType.HABITAT,locationId:e.stops.store,currentTime:0});
    // An unprofiled habitat is a valid location identity, even when retired.
    e.world.entities.setStatus(habitat.id,EntityStatus.INACTIVE,0);
    const raw=e.checkpoint();
    raw.canonRegistry=canonBaseline(raw.entities,0,new Map([[e.stops.office,"PRIVATE FOUNDATION SOURCE"]]));
    const root=await repo.initialize({...scope,name:"Canon",snapshot:envelope(raw)});
    const proposals=new Map<string,GatewayProposal>(),gateway=new TransactionalGateway(repo,{load:async(_s,id)=>proposals.get(id)??null});
    const run=async(intent:PlayerIntent,id:string,revision:number,approve=true)=>{
      proposals.set(id,{...scope,version:1,kind:"propose",proposalId:id,expectedRevision:revision,intent});
      return gateway.execute({...scope,version:1,kind:"execute",proposalId:id,commandId:id,expectedRevision:revision},
        {...scope,currentRevision:revision,playerId:e.playerId,playerAvailable:true,...(approve&&{approval:{...scope,playerId:e.playerId,proposalId:id,expectedRevision:revision,intent}})});
    };
    const collision=await run({kind:"create_entity",entityType:"location",name:" HIDDEN   MARSH ",locationId:e.stops.store},"conflict",0);
    assert.equal(collision.status==="rejected"&&collision.code,"infeasible");
    const intent={kind:"create_entity" as const,entityType:"location" as const,name:"Meadow trail",locationId:e.stops.store};
    const denied=await run(intent,"no-approval",0,false);assert.equal(denied.status==="rejected"&&denied.code,"approval_required");
    assert.deepEqual(await repo.load(scope),root);
    const created=await run(intent,"create",0);assert.equal(created.status,"committed");
    if(created.status!=="committed")assert.fail();
    const id=created.outcome.facts[0]!.subjectId!;
    const saved=JSON.parse((await repo.load(scope))!.snapshot.json) as WorldSnapshot;
    assert.equal(saved.canonRegistry?.identities.at(-1)?.entityId,id);
    assert.deepEqual(saved.canonRegistry?.history,[{layer:"evolving_history",kind:"identity_established",entityId:id,at:0,commandId:"create"}]);
    assert.equal((await run(intent,"create",0)).status,"already_committed");
    const receipt=await repo.loadCommand(scope,"create");
    assert.ok(receipt?.records.some(r=>r.kind==="state_change"&&r.payloadJson.includes('"commandId":"create"')));
    const context=await new PlayerContextReader(repo).query({...scope,version:1,kind:"query",requestId:"q",query:{kind:"status"}},
      {...scope,playerId:e.playerId,playerAvailable:true,currentRevision:1});
    assert.ok(!JSON.stringify(context).includes("PRIVATE FOUNDATION SOURCE"));
    assert.ok(!JSON.stringify(context).includes("canonRegistry"));
  }finally{db.close();}
});

test("legacy campaign first transaction materializes exactly the existing identities without claiming foundational provenance",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const e=Expedition.start(),repo=new SqliteCampaignRepository(db),raw=e.checkpoint();
    const root=await repo.initialize({...scope,name:"Legacy",snapshot:envelope(raw)});
    const rename=structuredClone(raw);
    rename.entities.find(r=>r.id===e.stops.store)!.name="Silently replaced";
    await assert.rejects(repo.commit(request(rename,0,"rename")),/silently revised/);
    assert.deepEqual(await repo.load(scope),root);
    const intent={kind:"wait" as const,requestedSeconds:60},p:GatewayProposal={...scope,version:1,kind:"propose",proposalId:"wait",expectedRevision:0,intent};
    const gateway=new TransactionalGateway(repo,{load:async()=>p});
    const result=await gateway.execute({...scope,version:1,kind:"execute",proposalId:"wait",expectedRevision:0,commandId:"wait"},
      {...scope,currentRevision:0,playerId:e.playerId,playerAvailable:true,approval:{...scope,playerId:e.playerId,proposalId:"wait",expectedRevision:0,intent}});
    assert.equal(result.status,"committed");
    const saved=JSON.parse((await repo.load(scope))!.snapshot.json) as WorldSnapshot;
    assert.deepEqual(saved.canonRegistry,canonBaseline(raw.entities,0));
    assert.equal(JSON.parse((await repo.load(scope,0))!.snapshot.json).canonRegistry,undefined);
  }finally{db.close();}
});
