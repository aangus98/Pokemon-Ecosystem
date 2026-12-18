import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { Expedition } from "../scenarios/expedition.js";
import { EntityType } from "../engine/types.js";
import { inspectSnapshot } from "../saves/persistence/contracts.js";
import { SqliteCampaignRepository } from "../saves/persistence/sqlite-repository.js";
import { SqliteProposalStore } from "../saves/persistence/sqlite-proposals.js";
import { TokenAuthenticator,generateCredential } from "../engine/service/auth.js";
import { createGatewayServer } from "../engine/service/http.js";
import { AdminInspector } from "../engine/gateway/admin-inspection.js";
import { CampaignHistoryReader } from "../saves/persistence/retrieval.js";
import { ModelGatewayClient,PlayerApprovalClient,GatewayClientError } from "../engine/client/gateway-client.js";
import { runConnectedPlay } from "../engine/client/play.js";
import type { GatewayProposal,PlayerIntent } from "../engine/gateway/contracts.js";

const scope={campaignId:"campaign",timelineId:"main"};
const rejects=(code:string)=>(e:unknown)=>e instanceof GatewayClientError&&e.code===code;
async function fixture(path:string,expedition:Expedition,auth:TokenAuthenticator,initialize:boolean){
  const db=new DatabaseSync(path),repository=new SqliteCampaignRepository(db);
  if(initialize)await repository.initialize({...scope,name:"Expedition",snapshot:inspectSnapshot(JSON.stringify(expedition.checkpoint()))});
  const server=createGatewayServer({repository,proposals:new SqliteProposalStore(db),auth,inspector:new AdminInspector(repository,new CampaignHistoryReader(db))});
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const address=server.address();assert.ok(address&&typeof address!=="string");
  return {repository,base:`http://127.0.0.1:${address.port}`,close:async()=>{
    server.closeAllConnections();await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));db.close();
  }};
}
function credentials(e:Expedition){
  const model=generateCredential(),player=generateCredential();
  return {model:model.token,player:player.token,auth:new TokenAuthenticator([
    {tokenDigest:model.tokenDigest,principal:{...scope,role:"model",principalId:"model",playerId:e.playerId}},
    {tokenDigest:player.tokenDigest,principal:{...scope,role:"player",principalId:"player",playerId:e.playerId}}
  ])};
}
async function clients(base:string,c:ReturnType<typeof credentials>){
  const model=await ModelGatewayClient.connect(base,c.model),player=await PlayerApprovalClient.connect(base,c.player);
  async function commit(p:GatewayProposal){
    const review=await player.review(p.proposalId);assert.deepEqual(review.proposal,p);
    await player.approve(review.proposal);
    return model.execute(p.proposalId,p.expectedRevision);
  }
  async function choose(kind:PlayerIntent["kind"],destination?:string){
    const q=await model.query({kind:"choices"});
    const choice=q.view.choices?.find(c=>c.intent.kind===kind&&(!destination||c.intent.kind==="travel"&&c.intent.destinationId===destination));
    assert.ok(choice,"expected choice "+kind);
    return model.register(choice.intent,q.revision);
  }
  return {model,player,commit,choose};
}

test("connected clients and independent reasoners resume the same campaign without a duplicate payout or hidden facts",async()=>{
  const directory=mkdtempSync(join(tmpdir(),"cross-session-")),path=join(directory,"campaign.sqlite");
  const e=Expedition.start(),c=credentials(e);
  const witness=e.world.entities.create({name:"Local guide",type:EntityType.HUMAN,currentTime:0,locationId:e.stops.store});
  e.world.relationships.makePromise(e.playerId,witness.id,{scope:"fieldwork",description:"Meet Mara to discuss notes",locationId:e.stops.office,deadline:3*3600});
  e.world.knowledge.scheduleObservation(e.reviewerId,e.stops.office,0,{topic:"fieldwork",text:"SECRET NPC OBSERVATION"});
  e.simulation.advanceTo(0);
  let service=await fixture(path,e,c.auth,true);
  try{
    let a=await clients(service.base,c);
    await assert.rejects(ModelGatewayClient.connect(service.base,c.player),rejects("configuration"));
    await assert.rejects(PlayerApprovalClient.connect(service.base,c.model),rejects("configuration"));
    await assert.rejects(ModelGatewayClient.connect("https://example.com",c.model),rejects("configuration"));
    const choices=await a.model.query({kind:"choices"});assert.ok(choices.view.choices?.some(x=>x.intent.kind==="accept_job"));
    assert.ok(!JSON.stringify(choices).includes("Storm runoff"));
    let calls=0;
    const pickup=await a.model.proposeWith({propose:async()=>{calls++;throw Error("no model needed");}},choices.revision,{intent:choices.view.choices!.find(x=>x.intent.kind==="accept_job")!.intent});
    assert.equal(calls,0);
    await a.commit(pickup);await a.commit(await a.choose("travel",e.stops.office));
    const delivery=await a.choose("complete_job"),receipt=await a.commit(delivery);
    const words={kind:"dialogue" as const,npcId:e.reviewerId,playerWords:"I will bring my field notes.",npcWords:"I remember our meeting."};
    const dialogue=await a.model.proposeWith({propose:async packet=>{
      calls++;assert.ok(packet.facts.some(f=>f.text.includes("Meet Mara")));
      assert.ok(!JSON.stringify(packet).includes("SECRET NPC OBSERVATION"));
      return {...scope,version:1,kind:"propose",proposalId:"dialogue-a",expectedRevision:packet.revision,intent:words};
    }},receipt.revision,{intent:words,topics:["fieldwork"]});
    assert.equal(calls,1);
    await assert.rejects(a.model.execute(dialogue.proposalId,dialogue.expectedRevision),rejects("approval_required"));
    const conversation=await a.commit(dialogue);assert.equal(conversation.outcome.status,"succeeded");
    const impossible=await a.model.register({kind:"travel",destinationId:"missing"},conversation.revision);
    await a.player.approve((await a.player.review(impossible.proposalId)).proposal);
    const before=await service.repository.load(scope);
    await assert.rejects(a.model.execute(impossible.proposalId,impossible.expectedRevision),rejects("infeasible"));
    assert.deepEqual(await service.repository.load(scope),before);
    const pause=await a.commit(await a.model.register({kind:"wait",requestedSeconds:3600},conversation.revision));
    assert.equal(pause.outcome.status,"interrupted");assert.ok(pause.outcome.pendingDecision);
    await service.close();service=await fixture(path,e,c.auth,false);
    const b=await clients(service.base,c);
    assert.equal((await b.model.session()).revision,pause.revision);
    const history=await b.model.query({kind:"known_history",topic:"dialogue"});
    assert.ok(history.view.facts.some(f=>f.text===words.playerWords));assert.ok(history.view.facts.some(f=>f.text===words.npcWords));
    const promises=await b.model.query({kind:"known_history",topic:"fieldwork"});
    assert.ok(promises.view.facts.some(f=>f.text.includes("Meet Mara")));
    assert.ok(!JSON.stringify(promises).includes("SECRET NPC OBSERVATION"));
    assert.deepEqual(await b.model.execute(delivery.proposalId,delivery.expectedRevision),{...receipt,status:"already_committed"});
    const interruption=await b.model.query({kind:"choices"});
    assert.ok(interruption.view.choices?.some(x=>x.intent.kind==="acknowledge_event"));
    assert.ok(!interruption.view.choices?.some(x=>x.intent.kind==="resume_action"));
    await b.commit(await b.choose("acknowledge_event"));const resumed=await b.commit(await b.choose("resume_action"));
    assert.equal(resumed.outcome.status,"succeeded");
    const secondIntent={kind:"create_entity" as const,entityType:"human" as const,name:"Field observer",locationId:e.stops.office};
    let secondCalls=0;
    const second=await b.model.proposeWith({propose:async packet=>{
      secondCalls++;assert.ok(packet.facts.some(f=>f.text.includes("Meet Mara")));assert.ok(packet.facts.some(f=>f.text===words.npcWords));
      assert.ok(!/SECRET NPC OBSERVATION|npcProfile|tokenDigest/.test(JSON.stringify(packet)));
      return {...scope,version:1,kind:"propose",proposalId:"model-b",expectedRevision:packet.revision,intent:secondIntent};
    }},resumed.revision,{intent:secondIntent,topics:["fieldwork","dialogue"]});
    assert.equal(secondCalls,1);
    await assert.rejects(b.model.execute(second.proposalId,second.expectedRevision),rejects("approval_required"));
    assert.equal((await b.model.session()).revision,resumed.revision);
    await b.commit(second);
    const saved=Expedition.fromSnapshot(JSON.parse((await service.repository.load(scope))!.snapshot.json));
    assert.equal(saved.world.economy.getWallet(e.playerId).balance,36);
    assert.equal(saved.world.entities.getAll().filter(x=>x.name==="Field observer").length,1);
    assert.equal(saved.world.relationships.exportSnapshot().promises.length,1);
  }finally{await service.close();rmSync(directory,{recursive:true,force:true});}
});

test("play UI requires explicit consent and recovers recorded proposals through a fresh client",async()=>{
  const e=Expedition.start(),c=credentials(e),service=await fixture(":memory:",e,c.auth,true);
  try{
    const a=await clients(service.base,c);
    const output:string[]=[];
    const run=async(inputs:string[])=>runConnectedPlay(a.model,a.player,{read:async()=>inputs.shift(),write:line=>output.push(line)});
    await run(["choices","1","NO","quit"]);
    assert.equal((await a.model.session()).revision,0);
    const proposal=await a.model.register({kind:"wait",requestedSeconds:900},0,"recover-me");
    const b=await clients(service.base,c);
    const inputs=["recover recover-me","APPROVE","quit"];
    await runConnectedPlay(b.model,b.player,{read:async()=>inputs.shift(),write:line=>output.push(line)});
    assert.equal((await b.model.session()).revision,1);
    assert.equal((await service.repository.load(scope))?.snapshot.simulationTime,900);
    assert.ok(output.some(l=>l.includes("Not approved")));
    assert.ok(output.some(l=>l.includes(JSON.stringify(proposal.intent))));
    assert.ok(!output.join("\n").includes(c.model));assert.ok(!output.join("\n").includes(c.player));
    await run(["recover recover-me","EXECUTE","quit"]);
    assert.equal((await a.model.session()).revision,1);
    assert.ok(output.some(l=>l.includes("already_committed")));
  }finally{await service.close();}
});
