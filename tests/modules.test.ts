import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { ModuleCatalog,ModuleConfigurationError,assertModuleContinuity,createModuleManifest,moduleCatalog,resolveModules } from "../engine/modules.js";
import type { OptionalModuleId } from "../engine/modules.js";
import { WorldState } from "../saves/worldstate.js";
import type { WorldSnapshot } from "../saves/worldstate.js";
import { EntityType } from "../engine/types.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { DIALOGUE_DURATION } from "../systems/dialogue.js";
import { Expedition } from "../scenarios/expedition.js";
import { inspectSnapshot } from "../saves/persistence/contracts.js";
import { SqliteCampaignRepository } from "../saves/persistence/sqlite-repository.js";
import { TransactionalGateway } from "../engine/gateway/executor.js";
import type { GatewayProposal,PlayerIntent } from "../engine/gateway/contracts.js";

const scope={campaignId:"modules",timelineId:"main"};
const envelope=(s:WorldSnapshot)=>inspectSnapshot(JSON.stringify(s));
function make(optional:readonly OptionalModuleId[]){
  const w=new WorldState({name:"Custom campaign",startDate:"2030-01-01T00:00:00Z",seed:"module-config",configuration:{modules:createModuleManifest(optional)}});
  const a=w.entities.create({name:"Station",type:EntityType.LOCATION,currentTime:0});
  const b=w.entities.create({name:"Marsh",type:EntityType.HABITAT,habitatProfileId:"freshwater-pond",currentTime:0});
  const p=w.entities.create({name:"Explorer",type:EntityType.HUMAN,locationId:a.id,currentTime:0});w.setPlayer(p.id);
  const npc=w.entities.create({name:"Guide",type:EntityType.HUMAN,locationId:a.id,currentTime:0});
  w.routes.add({originId:a.id,destinationId:b.id,durationSeconds:60});
  return {w,a,b,p,npc,s:new SimulationCoordinator(w)};
}
test("versioned catalog rejects required module omissions, incompatible dependency pins, unknown modules and graph cycles",()=>{
  const minimal=createModuleManifest([]);
  assert.deepEqual(Object.keys(minimal.enabled),["core","routes","knowledge"]);
  assert.throws(()=>createModuleManifest(["wildlife"]),/wildlife requires enabled ecology/);
  assert.throws(()=>createModuleManifest(["jobs"]),/jobs requires enabled economy/);
  assert.throws(()=>createModuleManifest(["companions"]),/companions requires enabled economy/);
  assert.throws(()=>createModuleManifest(["ecology","research"]),/research requires enabled wildlife/);
  assert.throws(()=>resolveModules({version:1,enabled:{core:1,knowledge:1}}),/Required module is disabled: routes/);
  assert.throws(()=>resolveModules({version:1,enabled:{...minimal.enabled,ecology:2}}),/Unsupported module or version: ecology/);
  assert.throws(()=>resolveModules({version:1,enabled:{...minimal.enabled,combat:1}}),/Unsupported module or version: combat/);
  assert.throws(()=>resolveModules({version:2,enabled:minimal.enabled}),/Invalid module manifest/);
  assert.throws(()=>assertModuleContinuity(createModuleManifest(),undefined),/module configuration cannot change/);
  assert.throws(()=>new ModuleCatalog([
    {id:"a",version:1,required:false,dependencies:[{id:"b",version:1}]},
    {id:"b",version:1,required:false,dependencies:[{id:"a",version:1}]}
  ]),/dependency cycle/);
  assert.throws(()=>new ModuleCatalog([{id:"a",version:1,required:true,dependencies:[{id:"missing",version:1}]}]),/Incompatible module dependency/);
  const full=resolveModules(createModuleManifest(["research","wildlife","ecology","jobs","economy"]));
  assert.ok(full.order().indexOf("ecology")<full.order().indexOf("wildlife"));
  assert.ok(full.order().indexOf("wildlife")<full.order().indexOf("research"));
  assert.ok(full.order().indexOf("economy")<full.order().indexOf("jobs"));
  assert.equal(full.enabled("companions"),false);
  assert.throws(()=>full.require("companions"),ModuleConfigurationError);
});

test("minimal campaign has real core gameplay and no disabled service, event handler, action, or fictitious state",()=>{
  const {w,a,b,p,npc,s}=make([]);
  for(const id of ["human","relationships","ecology","wildlife","economy","companions","jobs","research"] as const){
    assert.equal(w.optionalModule(id),undefined);
  }
  assert.throws(()=>w.economy.getWallet(p.id),/Module is disabled: economy/);
  assert.throws(()=>w.humanRoutines.setProfile(npc.id,"reviewer"),/Module is disabled: human/);
  assert.throws(()=>w.events.schedule({type:"wildlife.behavior",kind:"scheduled",dueAt:0}),/Module is disabled: wildlife/);
  assert.throws(()=>w.events.registerHandler("jobs.delivery-expiry",{execute:()=>{}}),/Module is disabled: jobs/);
  const initial=s.checkpoint();
  const declined=s.careFor(p.id,npc.id,"feed");
  assert.equal(declined.status,"rejected");
  if(declined.status==="rejected")assert.match(declined.issue.message,/care is unavailable/);
  assert.deepEqual(s.checkpoint(),initial);
  const talk=s.submitAction({kind:"dialogue",actorId:p.id,npcId:npc.id,playerWords:"Hello",npcWords:"Welcome",durationSeconds:DIALOGUE_DURATION});
  assert.equal(talk.status,"succeeded");
  assert.equal(s.travelTo(p.id,b.id).status,"succeeded");
  const before=s.checkpoint();
  assert.equal(s.submitAction({kind:"survey",actorId:p.id,durationSeconds:900}).status,"rejected");
  assert.deepEqual(s.checkpoint(),before);
  w.knowledge.scheduleObservation(p.id,b.id,w.getTime(),{topic:"field",text:"A quiet arrival."});
  s.advanceTo(w.getTime());
  assert.equal(w.knowledge.getReports(p.id).length,1);
  const snapshot=s.checkpoint();
  assert.equal(snapshot.economy,undefined);assert.equal(snapshot.relationships,undefined);
  assert.equal(snapshot.companions,undefined);assert.equal(snapshot.deliveries,undefined);assert.equal(snapshot.researchReports,undefined);
  const restored=SimulationCoordinator.fromSnapshot(snapshot);
  assert.deepEqual(restored.checkpoint(),snapshot);
  assert.equal(restored.world.getPlayer()?.locationId,b.id);
  assert.equal(restored.world.routes.getDuration(a.id,b.id),60);
  assert.equal(restored.submitAction({kind:"wait",actorId:p.id,durationSeconds:30}).status,"succeeded");
});

test("compatible optional combinations execute real enabled systems while disabled modules remain unavailable",()=>{
  const {w,p,s}=make(["economy","ecology","wildlife"]);
  w.economy.openWallet(p.id,25);
  assert.equal(w.economy.getWallet(p.id).balance,25);
  assert.throws(()=>w.jobs.exportSnapshot(),/Module is disabled: jobs/);
  assert.throws(()=>w.research.exportSnapshot(),/Module is disabled: research/);
  assert.equal(w.isModuleEnabled("wildlife"),true);
  const b=w.entities.getAll().find(e=>e.type===EntityType.HABITAT)!;
  assert.equal(s.travelTo(p.id,b.id).status,"succeeded");
  assert.equal(s.submitAction({kind:"survey",actorId:p.id,durationSeconds:900}).status,"succeeded");
  assert.equal(w.actions.getSurveyNotes(p.id).length,1);
  assert.deepEqual(SimulationCoordinator.fromSnapshot(s.checkpoint()).checkpoint(),s.checkpoint());
  const copied=w.getModuleManifest();
  (copied.enabled as Record<string,number>).jobs=1;
  assert.equal(w.isModuleEnabled("jobs"),false);
  (w.getConfiguration().modules!.enabled as Record<string,number>).jobs=1;
  assert.equal(w.isModuleEnabled("jobs"),false);
});

test("restore refuses disabled-module state and event/action history instead of silently dropping data",()=>{
  const {w,p,s}=make([]);
  const minimal=s.checkpoint();
  const wrong=structuredClone(minimal);wrong.economy={wallets:[],shops:[]};
  assert.throws(()=>WorldState.fromSnapshot(wrong),/Module is disabled: economy/);
  const event=structuredClone(minimal);
  event.events.pending=[{id:"event-1",sequence:1,type:"human.daily-routine",kind:"scheduled",dueAt:10,priority:1,entityIds:[],payload:null,probability:1,repeatEvery:null,requiresPlayer:false}];event.events.nextSequence=2;
  assert.throws(()=>WorldState.fromSnapshot(event),/Module is disabled: human/);
  event.events.history=[{event:event.events.pending[0]!,outcome:"cancelled",processedAt:0,reason:null}];event.events.pending=[];
  assert.throws(()=>WorldState.fromSnapshot(event),/Module is disabled: human/);
  const full=make(["ecology","wildlife"]);
  assert.equal(full.s.travelTo(full.p.id,full.b.id).status,"succeeded");
  assert.equal(full.s.submitAction({kind:"survey",actorId:full.p.id,durationSeconds:900}).status,"succeeded");
  const captured=full.s.checkpoint();captured.configuration.modules=createModuleManifest([]);
  assert.throws(()=>WorldState.fromSnapshot(captured),/Module is disabled: wildlife/);
  assert.equal(w.getPlayerId(),p.id);
  const demo=Expedition.start().checkpoint();demo.configuration.modules=createModuleManifest([]);
  assert.throws(()=>Expedition.fromSnapshot(demo),/Module is disabled|requires module/);
});

test("legacy saves stay byte-equivalent after restore and new campaigns pin explicit independent module profiles",()=>{
  const raw=JSON.parse(readFileSync(new URL("./fixtures/baseline/interrupted-expedition.json",import.meta.url),"utf8")) as WorldSnapshot;
  assert.equal(raw.configuration.modules,undefined);
  const old=Expedition.fromSnapshot(raw);
  assert.equal(old.world.isModuleEnabled("research"),true);assert.deepEqual(old.checkpoint(),raw);
  const modern=Expedition.start();
  assert.deepEqual(modern.checkpoint().configuration.modules,moduleCatalog.create());
  const minimal=make([]),alternate=make(["economy"]);
  assert.equal(minimal.w.isModuleEnabled("economy"),false);
  assert.equal(alternate.w.isModuleEnabled("economy"),true);
  assert.notDeepEqual(minimal.w.getModuleManifest(),alternate.w.getModuleManifest());
});

test("gateway projects only enabled features and rejects disabled intents; module pins survive commits and forks",async()=>{
  const db=new DatabaseSync(":memory:"),{w,p,npc,s}=make([]);
  try{
    const repo=new SqliteCampaignRepository(db),raw=s.checkpoint();
    const root=await repo.initialize({...scope,name:"Minimal",snapshot:envelope(raw)});
    const other=make(["economy"]);other.w.economy.openWallet(other.p.id,10);
    const alternate=await repo.initialize({campaignId:"alternate",timelineId:"main",name:"Economy enabled",snapshot:envelope(other.s.checkpoint())});
    const proposals=new Map<string,GatewayProposal>(),gateway=new TransactionalGateway(repo,{load:async(_ref,id)=>proposals.get(id)??null});
    const context={...scope,playerId:p.id,playerAvailable:true,currentRevision:0};
    const status=await gateway.query({...scope,version:1,kind:"query",requestId:"status",query:{kind:"status"}},context);
    assert.equal(status.status,"available");
    assert.ok(!JSON.stringify(status).includes("Balance:"));
    const choices=await gateway.query({...scope,version:1,kind:"query",requestId:"choices",query:{kind:"choices"}},context);
    assert.equal(choices.status,"available");
    if(choices.status!=="available")assert.fail();
    assert.deepEqual(choices.view.choices?.map(c=>c.intent.kind),["wait","wait","advance_time"]);
    const run=async(intent:PlayerIntent,id:string)=>{
      proposals.set(id,{...scope,version:1,kind:"propose",proposalId:id,expectedRevision:0,intent});
      return gateway.execute({...scope,version:1,kind:"execute",commandId:id,proposalId:id,expectedRevision:0},{...context,approval:{...scope,playerId:p.id,proposalId:id,expectedRevision:0,intent}});
    };
    const denied=await run({kind:"care",companionId:npc.id,task:"feed"},"care");
    assert.equal(denied.status==="rejected"&&denied.code,"unsupported");
    assert.deepEqual(await repo.load(scope),root);
    assert.equal((await run({kind:"wait",requestedSeconds:60},"wait")).status,"committed");
    const head=await repo.load(scope);assert.ok(head);
    const saved=JSON.parse(head.snapshot.json) as WorldSnapshot;
    assert.deepEqual(saved.configuration.modules,raw.configuration.modules);
    const changed=structuredClone(saved);
    changed.configuration.modules=createModuleManifest(["economy"]);
    await assert.rejects(repo.commit({...scope,expectedRevision:1,commandId:"switch",snapshot:envelope(changed),sources:[{sourceId:"test",locator:"test:modules"}],
      history:[{kind:"outcome",simulationTime:changed.clock.currentTime,sourceId:"test",correlationId:"switch",payloadJson:"{}"}]}),/module configuration cannot change/);
    assert.deepEqual(await repo.load(scope),head);
    const fork=await repo.fork({...scope,timelineId:"branch",parentTimelineId:"main",forkRevision:1});
    assert.deepEqual(JSON.parse(fork.snapshot.json).configuration.modules,raw.configuration.modules);
    assert.deepEqual(await repo.load({campaignId:"alternate",timelineId:"main"}),alternate);
    assert.equal(w.isModuleEnabled("economy"),false);
  }finally{db.close();}
});

test("core routines recur only during explicit bounded advancement and protect disabled care",async()=>{
  const {w,p,s,npc}=make([]);
  const {advanceRoutine}=await import("../engine/player-routines.js");
  assert.throws(()=>w.playerRoutines.set(w,{id:"care",name:"Care",steps:[{minuteOfDay:0,action:{kind:"care",companionId:npc.id,task:"feed"}}]}));
  w.playerRoutines.set(w,{id:"daily",name:"Daily pause",steps:[{minuteOfDay:0,action:{kind:"wait",requestedSeconds:60}}]});
  assert.equal(advanceRoutine(s,p.id,"daily",86400).status,"succeeded");
  assert.equal(w.actions.exportSnapshot().history.length,1);
  const saved=s.checkpoint(),loaded=SimulationCoordinator.fromSnapshot(saved);
  assert.equal(advanceRoutine(loaded,p.id,"daily",60).status,"succeeded");
  assert.equal(loaded.world.actions.exportSnapshot().history.length,2);
  assert.equal(loaded.world.playerRoutines.get("daily")?.lastAttemptedAt,86400);
  // Ordinary time advancement does not trigger routine actions.
  loaded.advanceTo(3*86400);
  assert.equal(loaded.world.actions.exportSnapshot().history.length,2);
  assert.equal(w.actions.exportSnapshot().history.length,1);
});
