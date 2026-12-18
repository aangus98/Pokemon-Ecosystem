import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Expedition } from "../scenarios/expedition.js";
import { TransactionalGateway } from "../engine/gateway/executor.js";
import { ReasoningCoordinator } from "../engine/gateway/reasoning-coordinator.js";
import { reasoningPlan } from "../engine/gateway/reasoning.js";
import { parseGatewayRequest } from "../engine/gateway/validation.js";
import type { ContextAssemblyRequest,GatewayProposal,PlayerIntent,TrustedPlayerContext } from "../engine/gateway/contracts.js";
import { inspectSnapshot } from "../saves/persistence/contracts.js";
import { SqliteCampaignRepository } from "../saves/persistence/sqlite-repository.js";
import { SqliteProposalStore } from "../saves/persistence/sqlite-proposals.js";
import { SQLITE_SCHEMA_V1,SQLITE_MIGRATION_V2,SQLITE_MIGRATION_V3,SQLITE_MIGRATION_V4 } from "../saves/persistence/sqlite-schema.js";
const scope={campaignId:"campaign",timelineId:"main"};
const ctx=(e:Expedition,currentRevision=0):TrustedPlayerContext=>({...scope,currentRevision,playerId:e.playerId,playerAvailable:true});
const assembly=(intent?:PlayerIntent):ContextAssemblyRequest=>({...scope,version:1,kind:"assemble",requestId:"assemble",expectedRevision:0,...(intent&&{intent})});
const proposal=(intent:PlayerIntent,proposalId="p",expectedRevision=0):GatewayProposal=>({...scope,version:1,kind:"propose",proposalId,expectedRevision,intent});
const exec=(p:GatewayProposal,commandId="cmd")=>({...scope,version:1 as const,kind:"execute" as const,proposalId:p.proposalId,expectedRevision:p.expectedRevision,commandId});
const approval=(p:GatewayProposal,e:Expedition):TrustedPlayerContext=>({...ctx(e,p.expectedRevision),approval:{...scope,playerId:e.playerId,proposalId:p.proposalId,expectedRevision:p.expectedRevision,intent:p.intent}});
async function initialize(repo:SqliteCampaignRepository,e:Expedition){
  return repo.initialize({...scope,name:"Expedition",snapshot:inspectSnapshot(JSON.stringify(e.checkpoint()))});
}

test("context assembly bounds serialized UTF-8 bytes, prioritizes focused evidence and does not leak hidden data",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const repo=new SqliteCampaignRepository(db),store=new SqliteProposalStore(db),gateway=new TransactionalGateway(repo,store),e=Expedition.start();
    e.world.knowledge.scheduleObservation(e.playerId,e.stops.store,0,{topic:"target",text:"A relevant early observation."});
    e.world.knowledge.scheduleObservation(e.reviewerId,e.stops.office,0,{topic:"target",text:"SECRET NPC OBSERVATION"});
    for(let i=0;i<60;i++)e.world.knowledge.scheduleObservation(e.playerId,e.stops.store,0,{topic:"noise",text:`Observation ${i}: `+"🌊".repeat(800)});
    e.world.knowledge.scheduleObservation(e.playerId,e.stops.store,0,{topic:"target",text:"OVERSIZED "+"🌿".repeat(10000)});
    e.world.knowledge.scheduleObservation(e.playerId,e.stops.store,100,{topic:"target",text:"FUTURE OBSERVATION"});
    e.simulation.advanceTo(0);
    const root=await initialize(repo,e);
    const input={...assembly({kind:"wait",requestedSeconds:10}),topics:["target"]};
    const packet=await gateway.assemble(input,ctx(e));
    assert.equal(packet.status,"available");
    assert.equal(packet.plan.mode,"engine_only");
    assert.ok(packet.facts.length<=packet.plan.maxFacts);
    assert.ok(Buffer.byteLength(JSON.stringify(packet))<=packet.plan.maxContextBytes);
    assert.ok(packet.facts.some(f=>f.text==="A relevant early observation."));
    assert.ok(packet.facts.some(f=>f.text.startsWith("Your character:")));
    assert.ok(packet.omitted>0);
    for(const secret of ["SECRET NPC OBSERVATION","FUTURE OBSERVATION","OVERSIZED","npcProfile","random","sourceReportId"])assert.equal(JSON.stringify(packet).includes(secret),false);
    assert.deepEqual(await gateway.assemble({...input,requestId:"another"},ctx(e)),packet);
    assert.deepEqual(await repo.load(scope),root);
    assert.equal((await gateway.assemble({...input,expectedRevision:1},ctx(e))).status,"rejected");
    assert.equal((await gateway.assemble({...input,timelineId:"fork"},ctx(e))).status,"rejected");
    assert.equal((await gateway.assemble(input,{...ctx(e),playerId:e.reviewerId})).status,"rejected");
  }finally{db.close();}
});

test("reasoning calls are bypassed for routine work and limited to one validated proposal for creative work",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const repo=new SqliteCampaignRepository(db),store=new SqliteProposalStore(db),gateway=new TransactionalGateway(repo,store),e=Expedition.start();
    const root=await initialize(repo,e);
    const coordinator=new ReasoningCoordinator(gateway);
    let calls=0;
    const create={kind:"create_entity",entityType:"human",name:"New Resident",locationId:e.stops.store} as const;
    const provider={async propose(packet:import("../engine/gateway/contracts.js").AssembledPlayerContext,focus:ContextAssemblyRequest){
      calls++;assert.equal(packet.playerId,e.playerId);assert.equal(focus.intent?.kind,"create_entity");
      assert.equal("approval" in packet,false);assert.equal("snapshot" in packet,false);
      return proposal(create);
    }};
    assert.equal((await coordinator.propose(assembly({kind:"wait",requestedSeconds:60}),ctx(e),provider)).status,"engine_only");
    assert.equal(calls,0);
    assert.equal((await coordinator.propose(assembly(create),ctx(e),provider)).status,"proposed");
    assert.equal(calls,1);
    const bad=await coordinator.propose(assembly(create),ctx(e),{async propose(){calls++;return {...proposal(create),timelineId:"other"};}});
    assert.equal(bad.status==="rejected"&&bad.code,"scope_mismatch");
    const injected=await coordinator.propose(assembly(create),ctx(e),{async propose(){calls++;return {...proposal(create),approval:true};}});
    assert.equal(injected.status==="rejected"&&injected.code,"malformed");
    const failure=await coordinator.propose(assembly(create),ctx(e),{async propose(){calls++;throw new Error("provider secret");}});
    assert.equal(failure.status==="rejected"&&failure.code,"unsupported");
    assert.equal(JSON.stringify(failure).includes("provider secret"),false);
    assert.equal(calls,4);
    assert.deepEqual(await repo.load(scope),root);
    assert.equal(await store.load(scope,"p"),null);
    assert.equal(reasoningPlan({kind:"submit_research",question:"Q",hypothesis:"H"}).mode,"interpretive");
    for(const input of [{...assembly(),maxModelCalls:999},{...assembly(),entityIds:Array(9).fill("x")},{...assembly(),playerId:"other"},{...assembly(),topics:["x","x"]}])
      assert.equal(parseGatewayRequest(input).status,"rejected");
  }finally{db.close();}
});

test("durable registration is not consent; exact recorded approval and accepted proposal survive reopening",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"proposals-")),path=join(dir,"world.sqlite"),e=Expedition.start();
  let db=new DatabaseSync(path);
  try{
    let repo=new SqliteCampaignRepository(db),store=new SqliteProposalStore(db),gateway=new TransactionalGateway(repo,store);
    const root=await initialize(repo,e);
    const p=proposal({kind:"wait",requestedSeconds:60});
    assert.equal((await store.register(p,ctx(e))).status,"recorded");
    assert.equal((await store.register(p,ctx(e))).status,"already_recorded");
    assert.equal((await store.register({...p,intent:{kind:"wait",requestedSeconds:1}},ctx(e))).status,"rejected");
    assert.equal((await gateway.execute(exec(p),approval(p,e))).status,"rejected"); // supplied approval cannot bypass durable record
    assert.deepEqual(await repo.load(scope),root);
    assert.equal((await store.recordApproval(scope,p.proposalId,ctx(e))).status,"rejected");
    assert.equal((await store.recordApproval(scope,p.proposalId,{...approval(p,e),approval:{...approval(p,e).approval!,intent:{kind:"wait",requestedSeconds:1}}})).status,"rejected");
    assert.equal((await store.recordApproval(scope,p.proposalId,approval(p,e))).status,"recorded");
    assert.equal((await store.recordApproval(scope,p.proposalId,approval(p,e))).status,"already_recorded");
    db.close();db=new DatabaseSync(path);
    repo=new SqliteCampaignRepository(db);store=new SqliteProposalStore(db);gateway=new TransactionalGateway(repo,store);
    assert.deepEqual(await store.load(scope,p.proposalId),p);
    assert.equal(await store.loadApproval(scope,p.proposalId,e.reviewerId),null);
    const first=await gateway.execute(exec(p),ctx(e));
    assert.equal(first.status,"committed");
    const receipt=await repo.loadCommand(scope,"cmd");
    const record=JSON.parse(receipt!.records.find(r=>r.kind==="command")!.payloadJson);
    assert.deepEqual(record.proposal,p);
    assert.equal(record.reasoningPlan.mode,"engine_only");
    assert.deepEqual(await gateway.execute(exec(p),ctx(e,1)),{...first,status:"already_committed"});
    assert.equal((await repo.load(scope))?.snapshot.simulationTime,60);
    assert.equal((await store.register(proposal({kind:"wait",requestedSeconds:10},"stale"),ctx(e))).status,"rejected");
    assert.throws(()=>db.exec("UPDATE gateway_proposals SET proposal_json='{}'"),/immutable/);
    assert.throws(()=>db.exec("DELETE FROM gateway_approvals"),/immutable/);
  }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});

test("proposal approvals are timeline-local and stale unapproved proposals cannot acquire consent",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const repo=new SqliteCampaignRepository(db),store=new SqliteProposalStore(db),gateway=new TransactionalGateway(repo,store),e=Expedition.start();
    await initialize(repo,e);
    const p=proposal({kind:"wait",requestedSeconds:90},"old"),q=proposal({kind:"wait",requestedSeconds:60},"new");
    assert.equal((await store.register(p,ctx(e))).status,"recorded");
    assert.equal((await store.register(q,ctx(e))).status,"recorded");
    await repo.fork({...scope,timelineId:"fork",parentTimelineId:"main",forkRevision:0});
    assert.equal(await store.load({...scope,timelineId:"fork"},p.proposalId),null);
    assert.equal((await store.recordApproval({...scope,timelineId:"fork"},p.proposalId,approval(p,e))).status,"rejected");
    assert.equal((await store.recordApproval(scope,q.proposalId,approval(q,e))).status,"recorded");
    assert.equal((await gateway.execute(exec(q),ctx(e))).status,"committed");
    const stale=await store.recordApproval(scope,p.proposalId,approval(p,e));
    assert.equal(stale.status==="rejected"&&stale.code,"revision_conflict");
    assert.equal(await store.loadApproval(scope,p.proposalId,e.playerId),null);
    assert.equal((await repo.load({...scope,timelineId:"fork"}))?.revision,0);
  }finally{db.close();}
});

test("v4 migration preserves published state and creates proposal constraints",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    db.exec("PRAGMA foreign_keys=ON");
    db.exec(SQLITE_SCHEMA_V1);db.exec(SQLITE_MIGRATION_V2);db.exec(SQLITE_MIGRATION_V3);db.exec(SQLITE_MIGRATION_V4);
    db.exec("PRAGMA user_version=4");
    const e=Expedition.start(),raw=JSON.stringify(e.checkpoint()),s=inspectSnapshot(raw);
    db.prepare("INSERT INTO campaigns VALUES (?,?,?)").run(scope.campaignId,"Legacy",s.worldId);
    db.prepare("INSERT INTO timelines VALUES (?,?,NULL,NULL)").run(scope.campaignId,scope.timelineId);
    db.prepare("INSERT INTO checkpoints VALUES (?,?,0,?,?,?)").run(scope.campaignId,scope.timelineId,s.snapshotSchemaVersion,s.simulationTime,raw);
    const repo=new SqliteCampaignRepository(db);
    assert.equal((await repo.load(scope))?.snapshot.json,raw);
    assert.equal(db.prepare("PRAGMA user_version").get()?.user_version,5);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(),[]);
    assert.equal(db.prepare("SELECT count(*) FROM gateway_proposals").get()?.["count(*)"],0);
  }finally{db.close();}
});

test("approved AI proposal records the originating bounded context and commits canon only after consent",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const repo=new SqliteCampaignRepository(db),store=new SqliteProposalStore(db),gateway=new TransactionalGateway(repo,store),e=Expedition.start();
    await initialize(repo,e);
    const intent={kind:"create_entity",entityType:"human",name:"New Resident",locationId:e.stops.store} as const;
    const reasoning=new ReasoningCoordinator(gateway);
    const generated=await reasoning.propose(assembly(intent),ctx(e),{async propose(packet,focus){
      assert.equal(packet.plan.mode,"creative");
      assert.equal(focus.campaignId,scope.campaignId);
      return proposal(intent,"creative");
    }});
    assert.equal(generated.status,"proposed");
    const {proposal:p,context:packet}=generated;
    assert.equal((await store.register(p,ctx(e),{...packet,inWorldTime:1})).status,"rejected");
    assert.equal((await store.register(p,ctx(e),packet)).status,"recorded");
    assert.equal((await store.register(p,ctx(e),packet)).status,"already_recorded");
    assert.equal((await gateway.execute(exec(p),ctx(e))).status,"rejected");
    assert.equal((await store.recordApproval(scope,p.proposalId,approval(p,e))).status,"recorded");
    assert.equal((await gateway.execute(exec(p),ctx(e))).status,"committed");
    const receipt=await repo.loadCommand(scope,"cmd");
    const accepted=JSON.parse(receipt!.records.find(r=>r.kind==="command")!.payloadJson);
    assert.deepEqual(accepted.proposal,p);
    assert.deepEqual(accepted.origin,{contextDigest:packet.contextDigest,plan:packet.plan});
    assert.equal(JSON.parse(receipt!.checkpoint.snapshot.json).entities.filter((x:{name:string})=>x.name==="New Resident").length,1);
    assert.equal((await gateway.execute(exec(p),ctx(e,1))).status,"already_committed");
  }finally{db.close();}
});

test("focused context retains paired prior dialogue and pending decisions without retrieving private NPC records",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const repo=new SqliteCampaignRepository(db),store=new SqliteProposalStore(db),gateway=new TransactionalGateway(repo,store),e=Expedition.start();
    e.travel("office");
    const words="Do you remember our agreement?";
    const reply="Of course, meet me later.";
    const chat=e.simulation.submitAction({kind:"dialogue",actorId:e.playerId,npcId:e.reviewerId,playerWords:words,npcWords:reply,durationSeconds:60});
    assert.equal(chat.status,"succeeded");
    e.world.relationships.makePromise(e.playerId,e.reviewerId,{scope:"fieldwork",description:"Meet Mara to discuss notes",locationId:e.stops.office,deadline:120*60});
    e.simulation.advanceTo(80*60);
    await initialize(repo,e);
    const packet=await gateway.assemble({...assembly({kind:"dialogue",npcId:e.reviewerId,playerWords:"Hello",npcWords:"Hello"}),topics:["fieldwork"]},ctx(e));
    assert.equal(packet.status,"available");
    assert.ok(packet.facts.some(f=>f.topic==="decision"));
    assert.ok(packet.facts.some(f=>f.text.includes("Pending promise: Meet Mara")));
    assert.deepEqual(packet.facts.filter(f=>f.topic==="dialogue").map(f=>f.text),[words,reply]);
    assert.equal(JSON.stringify(packet).includes("npcProfile"),false);
  }finally{db.close();}
});
