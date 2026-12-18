import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Expedition, TRAIL_NOTICE_TOPIC } from "../scenarios/expedition.js";
import { WorldState } from "../saves/worldstate.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType } from "../engine/types.js";
import { GATEWAY_VERSION } from "../engine/gateway/contracts.js";
import type { ContextQuery, GatewayQueryResult, TrustedPlayerContext } from "../engine/gateway/contracts.js";
import { PlayerContextReader } from "../engine/gateway/context.js";
import { AdminInspector } from "../engine/gateway/admin-inspection.js";
import type { TrustedAdminContext } from "../engine/gateway/admin-inspection.js";
import { inspectSnapshot } from "../saves/persistence/contracts.js";
import { SqliteCampaignRepository } from "../saves/persistence/sqlite-repository.js";
import { CampaignHistoryReader } from "../saves/persistence/retrieval.js";

const scope={campaignId:"campaign",timelineId:"main"};
const admin:TrustedAdminContext={...scope,adminId:"operator",canInspect:true};
const raw=(name:string)=>readFileSync(new URL(`./fixtures/baseline/${name}.json`,import.meta.url),"utf8");
const context=(playerId:string,currentRevision=0):TrustedPlayerContext=>({...scope,playerId,currentRevision,playerAvailable:true});
function request(query:ContextQuery){return {...scope,version:GATEWAY_VERSION,kind:"query" as const,requestId:"q",query};}
function view(result:GatewayQueryResult){
  if(result.status!=="available")assert.fail(result.message);
  return result.view;
}
function repo(db:DatabaseSync){return new SqliteCampaignRepository(db);}
function json(x:unknown){return JSON.stringify(x);}

test("status shows owned state and only delivered due notices; no raw RNG or pending schedule",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const repository=repo(db);
    const snapshot=raw("interrupted-expedition");
    const e=Expedition.fromSnapshot(JSON.parse(snapshot));
    await repository.importLegacy({...scope,name:"Paused",json:snapshot,locator:"fixture"});
    const reader=new PlayerContextReader(repository);
    const result=view(await reader.query(request({kind:"status"}),context(e.playerId)));
    assert.ok(result.facts.some(f=>f.text.includes("36 coins")));
    assert.ok(result.facts.some(f=>f.subjectId===e.world.getPlayer()!.locationId));
    assert.ok(result.facts.some(f=>f.text.includes("action is pending")));
    const alert=e.world.events.getPending().find(v=>v.type==="knowledge.player-alert")!;
    assert.ok(result.facts.some(f=>f.factId===alert.id&&f.topic==="decision"));
    const serialized=json(result);
    for(const hidden of ["random","npcProfile","personality","routes.access-change","repeatEvery","sourceReportId"])assert.equal(serialized.includes(hidden),false);
    assert.equal((await repository.load(scope))?.snapshot.json,snapshot);
  }finally{db.close();}
});

test("NPC observation remains unknown before delivery; later delivered report becomes known",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const repository=repo(db);
    const e=Expedition.start();
    e.simulation.advanceTo(65*60);
    assert.equal(e.world.knowledge.getReports(e.reviewerId,TRAIL_NOTICE_TOPIC).length,1);
    assert.equal(e.world.knowledge.getReports(e.playerId,TRAIL_NOTICE_TOPIC).length,0);
    const snapshot=inspectSnapshot(json(e.checkpoint()));
    await repository.initialize({...scope,name:"Undelivered",snapshot});
    const reader=new PlayerContextReader(repository);
    const ctx=context(e.playerId);
    assert.deepEqual(view(await reader.query(request({kind:"knowledge",topic:TRAIL_NOTICE_TOPIC}),ctx)).facts,[]);
    const status=view(await reader.query(request({kind:"status"}),ctx));
    assert.equal(status.facts.some(f=>f.topic==="decision"),false);
    assert.equal(json(status).includes("Storm runoff"),false);
    e.simulation.advanceTo(80*60);
    assert.equal(e.world.knowledge.getReports(e.playerId,TRAIL_NOTICE_TOPIC).length,1);
    await repository.commit({...scope,expectedRevision:0,commandId:"advance",snapshot:inspectSnapshot(json(e.checkpoint())),sources:[{sourceId:"engine",locator:"engine"}],
      history:[{kind:"outcome",simulationTime:e.world.getTime(),sourceId:"engine",correlationId:"advance",payloadJson:"{}"}]});
    const after=view(await reader.query(request({kind:"knowledge",topic:TRAIL_NOTICE_TOPIC}),context(e.playerId,1)));
    assert.equal(after.facts.length,1);
    assert.ok(after.facts[0]?.text.includes("Storm runoff"));
    assert.equal(after.facts[0]?.provenance,"Report delivered to you");
    assert.equal(json(after).includes("sourceReportId"),false);
  }finally{db.close();}
});

test("unknown existing entities and nonexistent IDs have identical answers; remote known NPC details remain private",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const repository=repo(db);
    const snapshot=raw("active-field-campaign");
    const e=Expedition.fromSnapshot(JSON.parse(snapshot));
    await repository.importLegacy({...scope,name:"Field",json:snapshot,locator:"fixture"});
    const reader=new PlayerContextReader(repository),ctx=context(e.playerId);
    const wild=e.world.entities.getAll().find(v=>v.type===EntityType.POKEMON&&v.id!==e.companionId)!;
    const hidden=await reader.query(request({kind:"known_entity",entityId:wild.id}),ctx);
    assert.deepEqual(hidden,await reader.query(request({kind:"known_entity",entityId:"not-found"}),ctx));
    assert.equal(hidden.status,"rejected");
    const known=view(await reader.query(request({kind:"known_entity",entityId:e.reviewerId}),ctx));
    assert.equal(known.facts[0]?.subjectId,e.reviewerId);
    assert.equal(json(known).includes("Mara, field coordinator"),false);
    assert.equal(json(known).includes("npcProfile"),false);
    const history=view(await reader.query(request({kind:"known_history",topic:"saltmarsh fieldwork"}),ctx));
    assert.ok(history.facts.some(f=>f.text.includes("Post-storm estuary follow-up")));
    const self=view(await reader.query(request({kind:"known_entity",entityId:e.playerId}),ctx));
    assert.ok(self.facts.some(f=>f.text.includes("Field researcher")));
  }finally{db.close();}
});

test("even player's own raw history roll, hidden reason and arbitrary ledger secrets are not exposed",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const repository=repo(db);
    const world=new WorldState({name:"Private",startDate:"2027-01-01",seed:7});
    const home=world.entities.create({name:"Home",type:EntityType.LOCATION,currentTime:0});
    const coast=world.entities.create({name:"Coast",type:EntityType.LOCATION,currentTime:0});
    const player=world.entities.create({name:"Player",type:EntityType.HUMAN,currentTime:0,locationId:home.id});
    world.setPlayer(player.id);
    const simulation=new SimulationCoordinator(world);
    await repository.initialize({...scope,name:"Private",snapshot:inspectSnapshot(json(simulation.checkpoint()))});
    simulation.submitAction({kind:"move",actorId:player.id,destinationId:coast.id,durationSeconds:60,check:{
      attribute:"dexterity",attributeModifier:0,skill:{id:"trail",rank:1},circumstances:[],difficulty:10,
      stakes:{success:"Secret success reason",failure:"Secret failure reason"}
    }});
    world.events.schedule({type:"secret.npc-plan",kind:"scheduled",dueAt:120,payload:"SECRET_SCHEDULE"});
    await repository.commit({...scope,expectedRevision:0,commandId:"private",snapshot:inspectSnapshot(json(simulation.checkpoint())),
      sources:[{sourceId:"private",locator:"SECRET_LOCATOR"}],
      history:[{kind:"roll",simulationTime:60,sourceId:"private",correlationId:"private",actorId:player.id,entityIds:[player.id],topic:"action",payloadJson:'{"secret":"SECRET_LEDGER"}'}]});
    const reader=new PlayerContextReader(repository);
    const personal=view(await reader.query(request({kind:"known_history"}),context(player.id,1)));
    assert.ok(personal.facts.some(f=>f.text.includes("Your move action")));
    for(const secret of ["Secret success","Secret failure","SECRET_SCHEDULE","SECRET_LEDGER","SECRET_LOCATOR","difficulty","rolls","attributeModifier"])
      assert.equal(json(personal).includes(secret),false);
    const inspect=new AdminInspector(repository,new CampaignHistoryReader(db));
    const full=await inspect.checkpoint(scope,admin);
    assert.equal(full.status,"available");
    if(full.status==="available")assert.ok(full.checkpoint.snapshot.json.includes("SECRET_SCHEDULE"));
    const ledger=inspect.inspectHistory(scope,admin);
    assert.equal(ledger.status,"available");
    if(ledger.status==="available")assert.ok(json(ledger.history).includes("SECRET_LEDGER"));
    const forbidden=inspect.inspectHistory(scope,{...admin,canInspect:false} as unknown as TrustedAdminContext);
    assert.equal(forbidden.status,"rejected");
    assert.equal((await inspect.checkpoint({...scope,timelineId:"fork"},admin)).status,"rejected");
  }finally{db.close();}
});

test("scope, player identity and stale revision are rejected before disclosure; raw admin query is not a public request",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const repository=repo(db);
    const snapshot=raw("interrupted-expedition");
    const e=Expedition.fromSnapshot(JSON.parse(snapshot));
    await repository.initialize({...scope,name:"Paused",snapshot:inspectSnapshot(snapshot)});
    const reader=new PlayerContextReader(repository),q=request({kind:"status"}),ctx=context(e.playerId);
    assert.equal((await reader.query({...q,campaignId:"another"},ctx)).status,"rejected");
    assert.equal((await reader.query({...q,timelineId:"fork"},ctx)).status,"rejected");
    assert.equal((await reader.query(q,{...ctx,playerId:e.reviewerId})).status,"rejected");
    assert.equal((await reader.query(q,{...ctx,currentRevision:1})).status,"rejected");
    assert.equal((await reader.query({...q,role:"admin"},ctx)).status,"rejected");
    assert.equal((await reader.query({...q,query:{kind:"raw_world"}},ctx)).status,"rejected");
    assert.equal((await reader.query({...q,query:{kind:"knowledge",characterId:e.reviewerId}},ctx)).status,"rejected");
  }finally{db.close();}
});

test("visible history pagination is bound to query, player, timeline and revision",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const repository=repo(db),snapshot=raw("active-field-campaign");
    const e=Expedition.fromSnapshot(JSON.parse(snapshot));
    await repository.initialize({...scope,name:"Field",snapshot:inspectSnapshot(snapshot)});
    const reader=new PlayerContextReader(repository),ctx=context(e.playerId);
    const first=view(await reader.query(request({kind:"known_history",limit:1}),ctx));
    assert.equal(first.facts.length,1);
    assert.ok(first.continuation);
    const second=view(await reader.query(request({kind:"known_history",limit:1,after:first.continuation}),ctx));
    assert.equal(second.facts.length,1);
    assert.notDeepEqual(first.facts,second.facts);
    assert.equal((await reader.query(request({kind:"knowledge",limit:1,after:first.continuation}),ctx)).status,"rejected");
    assert.equal((await reader.query(request({kind:"known_history",topic:"unrelated",limit:1,after:first.continuation}),ctx)).status,"rejected");
    const branch={...scope,timelineId:"fork"};
    await repository.fork({...branch,parentTimelineId:"main",forkRevision:0});
    assert.equal((await reader.query({...request({kind:"known_history",after:first.continuation}),...branch},{...ctx,...branch})).status,"rejected");
    await repository.commit({...scope,expectedRevision:0,commandId:"update",snapshot:inspectSnapshot(snapshot),sources:[{sourceId:"engine",locator:"engine"}],
      history:[{kind:"outcome",simulationTime:e.world.getTime(),sourceId:"engine",correlationId:"update",payloadJson:"{}"}]});
    assert.equal((await reader.query(request({kind:"known_history",after:first.continuation}),context(e.playerId,1))).status,"rejected");
  }finally{db.close();}
});
