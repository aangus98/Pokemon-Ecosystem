import assert from "node:assert/strict";
import {test} from "node:test";
import {DatabaseSync} from "node:sqlite";
import {WorldState} from "../saves/worldstate.js";
import {EntityType} from "../engine/types.js";
import {SimulationCoordinator} from "../engine/simulation.js";
import {addTransportConnection,calculateTravelSeconds,transportQuote} from "../engine/transport.js";
import {SqliteCampaignRepository} from "../saves/persistence/sqlite-repository.js";
import {inspectSnapshot} from "../saves/persistence/contracts.js";
import {TransactionalGateway} from "../engine/gateway/executor.js";
import {parseGatewayRequest} from "../engine/gateway/validation.js";
import type {GatewayProposal,PlayerIntent} from "../engine/gateway/contracts.js";
const scope={campaignId:"transport",timelineId:"main"};
function scenario(){
 const w=new WorldState({name:"Transport field test",startDate:"2030-03-01T00:00:00Z",seed:13});
 const coast=w.entities.create({name:"Port",type:EntityType.LOCATION,currentTime:0});
 const island=w.entities.create({name:"Island",type:EntityType.LOCATION,currentTime:0});
 const ridge=w.entities.create({name:"Ridge",type:EntityType.LOCATION,currentTime:0});
 const p=w.entities.create({name:"Voyager",type:EntityType.HUMAN,locationId:coast.id,currentTime:0});
 w.setPlayer(p.id);w.economy.openWallet(p.id,100);
 return {w,coast,island,ridge,p,s:new SimulationCoordinator(w)};
}
function harness(db:DatabaseSync,playerId:string){
 const repo=new SqliteCampaignRepository(db),proposals=new Map<string,GatewayProposal>();
 const gate=new TransactionalGateway(repo,{load:async (_scope,id)=>proposals.get(id)??null});
 async function act(intent:PlayerIntent,revision:number,id:string){
   const proposal:GatewayProposal={...scope,version:1,kind:"propose",proposalId:id,expectedRevision:revision,intent};
   proposals.set(id,proposal);
   return gate.execute({...scope,version:1,kind:"execute",commandId:id,proposalId:id,expectedRevision:revision},
     {...scope,currentRevision:revision,playerId,playerAvailable:true,approval:{...scope,proposalId:id,expectedRevision:revision,playerId,intent}});
 }
 return {repo,gate,act};
}
test("terrain/mode duration is deterministic, bidirectional link uses explicit geography and rejects invalid modes",()=>{
 const {w,coast,island,ridge}=scenario();
 assert.equal(calculateTravelSeconds({distanceKm:10,mode:"walk",terrain:"mountain"}),20000);
 const links=addTransportConnection(w,{originId:coast.id,destinationId:island.id,distanceKm:24,mode:"ferry",terrain:"sea",fareCoins:20,bidirectional:true});
 assert.equal(links.length,2);
 assert.equal(links[0]!.durationSeconds,3960);
 assert.equal(w.routes.getDuration(coast.id,island.id),undefined);
 assert.equal(w.routes.getDuration(island.id,coast.id),undefined);
 assert.equal(w.routes.getTransport(coast.id,island.id)?.transport?.fareCoins,20);
 assert.throws(()=>addTransportConnection(w,{originId:coast.id,destinationId:ridge.id,distanceKm:5,mode:"walk",terrain:"sea",fareCoins:0}),/Invalid/);
 assert.throws(()=>addTransportConnection(w,{originId:coast.id,destinationId:ridge.id,distanceKm:5,mode:"walk",terrain:"road",fareCoins:1}),/Invalid/);
 assert.throws(()=>addTransportConnection(w,{originId:coast.id,destinationId:ridge.id,distanceKm:5,mode:"ferry",terrain:"forest",fareCoins:1}),/Invalid/);
 const before=w.routes.exportSnapshot();
 assert.throws(()=>addTransportConnection(w,{originId:coast.id,destinationId:island.id,distanceKm:5,mode:"walk",terrain:"road",fareCoins:0,bidirectional:true}),/overlaps/);
 assert.deepEqual(w.routes.exportSnapshot(),before);
});
test("costless explicitly authored road routes remain compatible with ordinary engine movement",()=>{
 const {w,coast,ridge,p,s}=scenario();
 const [link]=addTransportConnection(w,{originId:coast.id,destinationId:ridge.id,distanceKm:2,mode:"walk",terrain:"forest",fareCoins:0});
 assert.equal(w.routes.getDuration(coast.id,ridge.id),link!.durationSeconds);
 assert.equal(s.travelTo(p.id,ridge.id).status,"succeeded");
 assert.equal(w.economy.getWallet(p.id).balance,100);
 assert.deepEqual(SimulationCoordinator.fromSnapshot(s.checkpoint()).checkpoint(),s.checkpoint());
});
test("transport paid gateway action saves one fare, persists through reload, and blocks free shortcut",async()=>{
 const db=new DatabaseSync(":memory:");
 try{
  const {w,coast,island,p,s}=scenario(),h=harness(db,p.id);
  addTransportConnection(w,{originId:coast.id,destinationId:island.id,distanceKm:24,mode:"ferry",terrain:"sea",fareCoins:20});
  await h.repo.initialize({...scope,name:"Ferry",snapshot:inspectSnapshot(JSON.stringify(s.checkpoint()))});
  assert.equal(transportQuote(w,p.id,island.id,"ferry")?.fareCoins,20);
  assert.equal((await h.act({kind:"travel",destinationId:island.id},0,"free")).status,"rejected");
  assert.equal((await h.act({kind:"travel_transport",destinationId:island.id,mode:"rail"},0,"wrong-mode")).status,"rejected");
  assert.equal(parseGatewayRequest({...scope,version:1,kind:"propose",proposalId:"bad",expectedRevision:0,intent:{kind:"travel_transport",destinationId:island.id,mode:"ferry",fareCoins:0}}).status,"rejected");
  const paid=await h.act({kind:"travel_transport",destinationId:island.id,mode:"ferry"},0,"ferry-1");
  assert.equal(paid.status,"committed",JSON.stringify(paid));
  if(paid.status!=="committed")assert.fail();
  assert.equal(paid.outcome.elapsedSeconds,3960);
  assert.ok(paid.outcome.facts.some(f=>f.topic==="transport"&&f.text.includes("20 coins")));
  const retry=await h.act({kind:"travel_transport",destinationId:island.id,mode:"ferry"},0,"ferry-1");
  assert.equal(retry.status,"already_committed");
  const head=(await h.repo.load(scope))!;
  const restored=SimulationCoordinator.fromSnapshot(JSON.parse(head.snapshot.json));
  assert.equal(restored.world.economy.getWallet(p.id).balance,80);
  assert.equal(restored.world.getPlayer()?.locationId,island.id);
  assert.equal((await h.repo.loadCommand(scope,"ferry-1"))?.records.some(r=>r.kind==="transaction"),true);
  assert.deepEqual(restored.checkpoint(),JSON.parse(head.snapshot.json));
  const fork=await h.repo.fork({...scope,timelineId:"before-trip",parentTimelineId:"main",forkRevision:0});
  assert.equal(JSON.parse(fork.snapshot.json).economy.wallets[0].balance,100);
 }finally{db.close();}
});
test("lack of funds or route closure rejects boarding without mutations and duplicate fare",async()=>{
 const db=new DatabaseSync(":memory:");
 try{
  const {w,coast,island,p,s}=scenario(),h=harness(db,p.id);
  addTransportConnection(w,{originId:coast.id,destinationId:island.id,distanceKm:24,mode:"ferry",terrain:"sea",fareCoins:101});
  const root=await h.repo.initialize({...scope,name:"Insufficient fare",snapshot:inspectSnapshot(JSON.stringify(s.checkpoint()))});
  assert.equal((await h.act({kind:"travel_transport",destinationId:island.id,mode:"ferry"},0,"insufficient")).status,"rejected");
  assert.deepEqual(await h.repo.load(scope),root);
  w.routes.scheduleAccessChange(coast.id,island.id,0,false);
  s.advanceTo(0);
  assert.equal(transportQuote(w,p.id,island.id,"ferry"),undefined);
 }finally{db.close();}
});

test("mid-journey closure stops a paid service without refunding an already boarded fare",async()=>{
 const db=new DatabaseSync(":memory:");
 try{
  const {w,coast,island,p,s}=scenario(),h=harness(db,p.id);
  addTransportConnection(w,{originId:coast.id,destinationId:island.id,distanceKm:24,mode:"ferry",terrain:"sea",fareCoins:20});
  w.routes.scheduleAccessChange(coast.id,island.id,60,false);
  await h.repo.initialize({...scope,name:"Closure",snapshot:inspectSnapshot(JSON.stringify(s.checkpoint()))});
  const result=await h.act({kind:"travel_transport",destinationId:island.id,mode:"ferry"},0,"blocked-ferry");
  assert.equal(result.status,"committed");
  if(result.status!=="committed")assert.fail();
  assert.equal(result.outcome.status,"blocked");
  assert.equal(result.outcome.elapsedSeconds,60);
  const persisted=SimulationCoordinator.fromSnapshot(JSON.parse((await h.repo.load(scope))!.snapshot.json));
  assert.equal(persisted.world.economy.getWallet(p.id).balance,80);
  assert.equal(persisted.world.getPlayer()?.locationId,coast.id);
  assert.equal(persisted.world.routes.getTransport(coast.id,island.id)?.closed,true);
  const again=await h.act({kind:"travel_transport",destinationId:island.id,mode:"ferry"},0,"blocked-ferry");
  assert.equal(again.status,"already_committed");
  assert.equal((await h.repo.load(scope))?.revision,1);
 }finally{db.close();}
});
