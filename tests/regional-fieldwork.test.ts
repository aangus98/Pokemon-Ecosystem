import assert from "node:assert/strict";
import {test} from "node:test";
import {DatabaseSync} from "node:sqlite";
import {createRegionalFieldworkScenario,FIELDWORK_PLACES,FIELDWORK_WORLD_NAME} from "../scenarios/regional-fieldwork.js";
import {SqliteCampaignRepository} from "../saves/persistence/sqlite-repository.js";
import {inspectSnapshot} from "../saves/persistence/contracts.js";
import {TransactionalGateway} from "../engine/gateway/executor.js";
import {SimulationCoordinator} from "../engine/simulation.js";
import {diagnoseTimeline} from "../engine/diagnostics.js";
import {EntityType} from "../engine/types.js";
import {REGION_IDS,atlasEntityId} from "../engine/geography.js";
import type {GatewayProposal,PlayerIntent,GatewayExecutionResult} from "../engine/gateway/contracts.js";

const scope={campaignId:"regional-fieldwork-playtest",timelineId:"main"};
function harness(){
  const db=new DatabaseSync(":memory:"),scenario=createRegionalFieldworkScenario();
  const repository=new SqliteCampaignRepository(db),proposals=new Map<string,GatewayProposal>();
  const gateway=new TransactionalGateway(repository,{load:async (_scope,id)=>proposals.get(id)??null});
  const playerId=scenario.profile.entityId;
  const auth=(revision:number)=>({...scope,currentRevision:revision,playerId,playerAvailable:true});
  const query=(kind:"status"|"choices",revision:number)=>gateway.query({...scope,version:1,kind:"query",requestId:"playtest",query:{kind}},auth(revision));
  async function action(intent:PlayerIntent,revision:number,id:string,approved=true):Promise<GatewayExecutionResult>{
    const proposal:GatewayProposal={...scope,version:1,kind:"propose",proposalId:id,expectedRevision:revision,intent};
    proposals.set(id,proposal);
    return gateway.execute({...scope,version:1,kind:"execute",commandId:id,proposalId:id,expectedRevision:revision},
      {...auth(revision),...(approved&&{approval:{...scope,proposalId:id,expectedRevision:revision,playerId,intent}})});
  }
  return {db,scenario,repository,gateway,query,action,playerId};
}
test("full nine-region starter is grounded in persistent atlas identities without invented network or rewards",()=>{
  const {scenario,db}=harness();
  try{
    const w=scenario.simulation.world;
    assert.equal(w.getMetadata().name,FIELDWORK_WORLD_NAME);
    assert.equal(scenario.ids.size,103);
    assert.equal(scenario.review.approvedCoins,70);
    assert.equal(w.economy.getWallet(scenario.profile.entityId).balance,70);
    assert.equal(w.economy.getItemQuantity(scenario.profile.entityId,scenario.notebookId),1);
    assert.equal(w.entities.getByType(EntityType.POKEMON).length,0);
    assert.equal(w.getPlayer()?.locationId,FIELDWORK_PLACES.sandgem);
    assert.deepEqual(scenario.review.unresolvedClaims.map(x=>x.type),["position","relationship"]);
    assert.equal(w.relationships.exportSnapshot().promises.length,0);
    assert.equal(w.routes.exportSnapshot().length,4);
    assert.equal(w.routes.getTransport(FIELDWORK_PLACES.sandgem,atlasEntityId("settlement:paldea:mesagoza")),undefined);
    for(const region of REGION_IDS)assert.ok(w.entities.has(scenario.ids.get("region:"+region)!));
    assert.deepEqual(SimulationCoordinator.fromSnapshot(scenario.simulation.checkpoint()).checkpoint(),scenario.simulation.checkpoint());
  }finally{db.close();}
});
test("gateway plays a signed-off fieldwork day: local dialogue, walk, paid rail, wait, save, retry and fork",async()=>{
  const h=harness(),{scenario,repository,gateway,query,action,playerId,db}=h;
  try{
    const initial=await repository.initialize({...scope,name:"Fieldwork",snapshot:inspectSnapshot(JSON.stringify(scenario.simulation.checkpoint()))});
    assert.equal(initial.revision,0);
    const start=await query("status",0);
    assert.equal(start.status,"available");
    assert.ok(JSON.stringify(start).includes("Independent ecological researcher"));
    assert.ok(!JSON.stringify(start).includes("approved as a research assistant"));
    const choices=await query("choices",0);
    assert.equal(choices.status,"available");
    if(choices.status!=="available")assert.fail();
    assert.ok(choices.view.choices?.some(c=>c.intent.kind==="travel"&&c.intent.destinationId===FIELDWORK_PLACES.jubilife));
    assert.equal(choices.view.choices?.some(c=>c.intent.kind==="travel"&&c.intent.destinationId===FIELDWORK_PLACES.oreburgh),false);
    const unapproved=await action({kind:"travel",destinationId:FIELDWORK_PLACES.jubilife},0,"unapproved",false);
    assert.equal(unapproved.status,"rejected");
    assert.equal((await repository.load(scope))?.revision,0);
    const dialogue=await action({kind:"dialogue",npcId:scenario.supervisorId,
      playerWords:"Could you recommend a field site?",npcWords:"You should look at your own field notes first."},0,"discussion");
    assert.equal(dialogue.status,"committed",JSON.stringify(dialogue));
    if(dialogue.status!=="committed")assert.fail();
    assert.equal(dialogue.outcome.status,"succeeded");
    const walked=await action({kind:"travel",destinationId:FIELDWORK_PLACES.jubilife},1,"walk");
    assert.equal(walked.status,"committed",JSON.stringify(walked));
    const atJubilife=await query("choices",2);
    assert.equal(atJubilife.status,"available");
    if(atJubilife.status!=="available")assert.fail();
    assert.ok(atJubilife.view.choices?.some(c=>c.intent.kind==="travel_transport"&&c.intent.destinationId===FIELDWORK_PLACES.oreburgh));
    const freeRail=await action({kind:"travel",destinationId:FIELDWORK_PLACES.oreburgh},2,"free-rail");
    assert.equal(freeRail.status,"rejected");
    const fare=await action({kind:"travel_transport",destinationId:FIELDWORK_PLACES.oreburgh,mode:"rail"},2,"rail");
    assert.equal(fare.status,"committed",JSON.stringify(fare));
    if(fare.status!=="committed")assert.fail();
    assert.equal(fare.outcome.status,"succeeded");
    assert.equal(fare.outcome.elapsedSeconds,400);
    assert.ok(fare.outcome.facts.some(f=>f.topic==="transport"&&f.text.includes("25")));
    assert.equal((await action({kind:"travel_transport",destinationId:FIELDWORK_PLACES.oreburgh,mode:"rail"},2,"rail")).status,"already_committed");
    const waiting=await action({kind:"wait",requestedSeconds:900},3,"quiet-time");
    assert.equal(waiting.status,"committed",JSON.stringify(waiting));
    const head=(await repository.load(scope))!;
    assert.equal(head.revision,4);
    const loaded=SimulationCoordinator.fromSnapshot(JSON.parse(head.snapshot.json));
    assert.equal(loaded.world.getPlayer()?.locationId,FIELDWORK_PLACES.oreburgh);
    assert.equal(loaded.world.economy.getWallet(playerId).balance,45);
    assert.deepEqual(loaded.world.getCharacterProfile(),scenario.profile);
    assert.deepEqual(loaded.world.getStartingReview(),scenario.review);
    assert.equal(loaded.world.economy.getItemQuantity(playerId,scenario.notebookId),1);
    assert.equal(loaded.world.getTime(),60+1600+400+900);
    assert.equal((await repository.loadCommand(scope,"rail"))?.records.filter(r=>r.kind==="transaction").length,1);
    const fork=await repository.fork({...scope,timelineId:"alternate",parentTimelineId:"main",forkRevision:1});
    const parent=SimulationCoordinator.fromSnapshot(JSON.parse(fork.snapshot.json));
    assert.equal(parent.world.getPlayer()?.locationId,FIELDWORK_PLACES.sandgem);
    assert.equal(parent.world.economy.getWallet(playerId).balance,70);
    const report=await diagnoseTimeline(repository,scope);
    assert.equal(report.ready,true,JSON.stringify(report.findings));
    assert.equal(report.checkedRevisions,5);
    assert.deepEqual(await repository.load(scope),head);
    assert.ok(!JSON.stringify(await query("status",4)).includes("sourceReportId"));
    const history=await gateway.query({...scope,version:1,kind:"query",requestId:"history",query:{kind:"known_history",topic:"dialogue"}},h.query?{...scope,currentRevision:4,playerId,playerAvailable:true}:never());
    assert.equal(history.status,"available");
    if(history.status==="available")assert.equal(history.view.facts.length,2);
  }finally{db.close();}
});
test("forked characters and an unrelated campaign cannot inherit a second timeline's travel, money or knowledge",async()=>{
 const h=harness();
 try{
  await h.repository.initialize({...scope,name:"Fieldwork",snapshot:inspectSnapshot(JSON.stringify(h.scenario.simulation.checkpoint()))});
  const other=createRegionalFieldworkScenario({seed:"separate-world",occupation:"Teacher"});
  const alternative={campaignId:"unrelated",timelineId:"main"};
  await h.repository.initialize({...alternative,name:"Separate",snapshot:inspectSnapshot(JSON.stringify(other.simulation.checkpoint()))});
  const root=(await h.repository.load(alternative))!;
  const first=await h.action({kind:"wait",requestedSeconds:120},0,"wait");
  assert.equal(first.status,"committed");
  assert.deepEqual(await h.repository.load(alternative),root);
  const branch=await h.repository.fork({...scope,timelineId:"branch",parentTimelineId:"main",forkRevision:0});
  assert.equal(branch.snapshot.simulationTime,0);
  const differentWorld=SimulationCoordinator.fromSnapshot(JSON.parse(root.snapshot.json));
  assert.equal(differentWorld.world.getCharacterProfile()?.occupation,"Teacher");
  assert.equal(differentWorld.world.economy.getWallet(other.profile.entityId).balance,70);
 }finally{h.db.close();}
});
test("representative campaign refuses unapproved movement and material misrepresentation without modifying its checkpoint",async()=>{
 const h=harness();
 try{
  const root=await h.repository.initialize({...scope,name:"Fieldwork",snapshot:inspectSnapshot(JSON.stringify(h.scenario.simulation.checkpoint()))});
  const invalid=await h.action({kind:"travel",destinationId:atlasEntityId("settlement:paldea:mesagoza")},0,"teleport");
  assert.equal(invalid.status,"rejected");
  const forged=await h.action({kind:"travel_transport",destinationId:FIELDWORK_PLACES.oreburgh,mode:"rail"},0,"rail-from-wrong-origin");
  assert.equal(forged.status,"rejected");
  assert.deepEqual(await h.repository.load(scope),root);
  const selected=await h.query("choices",0);
  assert.equal(selected.status,"available");
  if(selected.status==="available")assert.ok(!JSON.stringify(selected).includes("Signposted rail to Oreburgh"));
 }finally{h.db.close();}
});
