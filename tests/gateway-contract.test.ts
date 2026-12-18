import assert from "node:assert/strict";
import { test } from "node:test";
import { Expedition } from "../scenarios/expedition.js";
import { GATEWAY_VERSION } from "../engine/gateway/contracts.js";
import type { GatewayExecute, GatewayProposal, PlayerIntent, TrustedPlayerContext } from "../engine/gateway/contracts.js";
import { parseGatewayRequest, parsePlayerIntent, validateAuthorization } from "../engine/gateway/validation.js";

const scope={campaignId:"campaign",timelineId:"main"};
const base={...scope,version:GATEWAY_VERSION};
const proposal:GatewayProposal={...base,kind:"propose",proposalId:"proposal-1",expectedRevision:4,intent:{kind:"travel",destinationId:"pond"}};
const execution:GatewayExecute={...base,kind:"execute",commandId:"command-1",proposalId:"proposal-1",expectedRevision:4};
const context:TrustedPlayerContext={...scope,currentRevision:4,playerId:"player",playerAvailable:true,approval:{
  ...scope,proposalId:"proposal-1",expectedRevision:4,playerId:"player",intent:{kind:"travel",destinationId:"pond"}
}};

test("versioned gateway parses typed query, proposal and execution envelopes",()=>{
  const query={...base,kind:"query",requestId:"q1",query:{kind:"knowledge",topic:"estuary",limit:20}};
  for(const request of [query,proposal,execution]) assert.deepEqual(parseGatewayRequest(JSON.parse(JSON.stringify(request))),{status:"parsed",request});
  assert.equal(parseGatewayRequest({...query,version:2}).status,"rejected");
  assert.equal(parseGatewayRequest({...proposal,expectedRevision:-1}).status,"rejected");
  assert.equal(parseGatewayRequest({...execution,commandId:" "}).status,"rejected");
  assert.equal(parseGatewayRequest({...query,query:{kind:"knowledge",limit:101}}).status,"rejected");
  assert.equal(parseGatewayRequest(null).status,"rejected");
});

test("player intentions encode requests only; all planned action adapter variants parse",()=>{
  const intents:PlayerIntent[]=[
    {kind:"travel",destinationId:"pond"},{kind:"wait",requestedSeconds:120},
    {kind:"survey",requestedMinutes:15,trackerId:"companion",station:"blind"},
    {kind:"care",companionId:"companion",task:"feed"},{kind:"care",companionId:"companion",task:"rest"},
    {kind:"accept_job",jobId:"parcel"},{kind:"complete_job",jobId:"parcel"},
    {kind:"submit_research",question:"What changes with tide?",hypothesis:"Feeding varies with tide."},
    {kind:"resume_action",actionId:"action-1"},{kind:"cancel_action",actionId:"action-1"},
    {kind:"acknowledge_event",eventId:"event-1"},
    {kind:"dialogue",npcId:"npc",playerWords:"Hello",npcWords:"Welcome"},
    {kind:"create_entity",entityType:"human",name:"Resident",locationId:"town"}
  ];
  for(const intent of intents) assert.deepEqual(parsePlayerIntent(intent),intent);
  for(const invalid of [{kind:"wait",requestedSeconds:0},{kind:"wait",requestedSeconds:1.5},
    {kind:"survey",requestedMinutes:-1},{kind:"survey",requestedMinutes:Number.MAX_SAFE_INTEGER},
    {kind:"care",companionId:"companion",task:"heal"},{kind:"travel",destinationId:""},
    {kind:"submit_research",question:"",hypothesis:"a"},{kind:"teleport",destinationId:"pond"}]) {
    assert.throws(()=>parsePlayerIntent(invalid));
  }
});

test("AI cannot supply dice, elapsed time, consequences, extra authority or hidden inspection",()=>{
  for(const injected of [
    {...proposal,intent:{...proposal.intent,roll:20}},
    {...proposal,intent:{...proposal.intent,durationSeconds:1}},
    {...proposal,intent:{...proposal.intent,check:{difficulty:1}}},
    {...proposal,intent:{...proposal.intent,actorId:"npc"}},
    {...proposal,intent:{kind:"complete_job",jobId:"parcel",payout:9999}},
    {...proposal,intent:{kind:"submit_research",question:"x",hypothesis:"y",grade:"accepted"}},
    {...proposal,intent:{kind:"dialogue",npcId:"npc",playerWords:"Hi",npcWords:"Hello",trust:100}},
    {...proposal,intent:{kind:"dialogue",npcId:"npc",playerWords:"Hi",npcWords:"Hello",durationSeconds:0}},
    {...proposal,intent:{kind:"create_entity",entityType:"human",name:"Resident",locationId:"town",id:"existing"}},
    {...proposal,intent:{kind:"create_entity",entityType:"business",name:"Workshop",locationId:"town",balance:100000}},
    {...proposal,playerApproved:true},
    {...execution,approval:context.approval},
    {...execution,snapshot:{wallet:9999}},
    {...execution,outcome:{status:"succeeded"}},
    {...base,kind:"query",requestId:"q",query:{kind:"status"},role:"admin"},
    {...base,kind:"query",requestId:"q",query:{kind:"raw_world"}},
    {...base,kind:"query",requestId:"q",query:{kind:"knowledge",characterId:"npc"}}
  ]) {
    const result=parseGatewayRequest(injected);
    assert.equal(result.status,"rejected");
    if(result.status==="rejected")assert.equal(result.code,"malformed");
  }
});

test("only an exact trusted approval produces an authorized intent; result does not resolve gameplay",()=>{
  const approved=validateAuthorization(execution,proposal,context);
  assert.equal(approved.status,"approved_for_engine_validation");
  if(approved.status!=="approved_for_engine_validation")assert.fail();
  assert.deepEqual(approved.authorized,{...scope,commandId:"command-1",proposalId:"proposal-1",expectedRevision:4,playerId:"player",intent:proposal.intent});
  assert.equal("outcome" in approved,false);
  const without=validateAuthorization(execution,proposal,{...context,approval:undefined});
  assert.equal(without.status,"rejected");
  if(without.status==="rejected")assert.equal(without.code,"approval_required");
});

test("approval cannot transfer between actors, proposals, revisions, timelines or altered intentions",()=>{
  const cases=[
    {candidate:proposal,request:{...execution,timelineId:"fork"},ctx:context,code:"scope_mismatch"},
    {candidate:{...proposal,campaignId:"other"},request:execution,ctx:context,code:"scope_mismatch"},
    {candidate:proposal,request:{...execution,proposalId:"wrong"},ctx:context,code:"proposal_mismatch"},
    {candidate:proposal,request:execution,ctx:{...context,currentRevision:5},code:"revision_conflict"},
    {candidate:proposal,request:execution,ctx:{...context,playerAvailable:false},code:"player_unavailable"},
    {candidate:proposal,request:execution,ctx:{...context,playerId:"npc"},code:"approval_mismatch"},
    {candidate:proposal,request:execution,ctx:{...context,approval:{...context.approval!,timelineId:"fork"}},code:"approval_mismatch"},
    {candidate:proposal,request:execution,ctx:{...context,approval:{...context.approval!,expectedRevision:3}},code:"approval_mismatch"},
    {candidate:proposal,request:execution,ctx:{...context,approval:{...context.approval!,proposalId:"other"}},code:"approval_mismatch"},
    {candidate:{...proposal,intent:{kind:"travel",destinationId:"office"} as const},request:execution,ctx:context,code:"approval_mismatch"}
  ];
  for(const {candidate,request,ctx,code} of cases){
    const result=validateAuthorization(request,candidate,ctx);
    assert.equal(result.status,"rejected");
    if(result.status==="rejected")assert.equal(result.code,code);
  }
});

test("authorization is pure, including approved impossible actions; engine remains feasibility authority",()=>{
  const e=Expedition.start();
  const before=e.checkpoint();
  const candidate:GatewayProposal={...proposal,intent:{kind:"travel",destinationId:"does-not-exist"}};
  const ctx:TrustedPlayerContext={...context,playerId:e.playerId,approval:{...context.approval!, playerId:e.playerId,intent:candidate.intent}};
  assert.equal(validateAuthorization(execution,candidate,ctx).status,"approved_for_engine_validation");
  assert.deepEqual(e.checkpoint(),before);
  assert.equal(e.simulation.travelTo(e.playerId,"does-not-exist").status,"rejected");
  assert.deepEqual(e.checkpoint(),before);
});
