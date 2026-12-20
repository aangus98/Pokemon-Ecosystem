import type { PlayerIntent, ReasoningPlan } from "./contracts.js";

/** Host policy, not model authority. These are ceilings for one request, not
 * a provider call or token-cost estimate. Normal mechanics never need a model. */
export function reasoningPlan(intent?:PlayerIntent):ReasoningPlan {
  if(!intent||intent.kind==="dialogue"||intent.kind==="create_entity"){
    return {policyVersion:1,mode:"creative",reason:"Scene, dialogue or local creative proposal; engine validates consequential changes.",maxModelCalls:1,maxFacts:48,maxContextBytes:16384};
  }
  if(intent.kind==="submit_research"){
    return {policyVersion:1,mode:"interpretive",reason:"Interpret or explain evidence; the engine alone reviews reports and awards progression.",maxModelCalls:1,maxFacts:48,maxContextBytes:16384};
  }
  return {policyVersion:1,mode:"engine_only",reason:"Existing simulation rules determine routine actions and their outcomes.",maxModelCalls:0,maxFacts:24,maxContextBytes:8192};
}
export function intentFocus(intent?:PlayerIntent):{ids:string[];topics:string[]} {
  if(!intent)return {ids:[],topics:[]};
  switch(intent.kind){
    case "dialogue":return {ids:[intent.npcId],topics:["dialogue","legacy.dialogue","legacy.relationship","appointment"]};
    case "travel":case "travel_transport":return {ids:[intent.destinationId],topics:["action","transport"]};
    case "care":return {ids:[intent.companionId],topics:["action"]};
    case "survey":return {ids:intent.trackerId?[intent.trackerId]:[],topics:["survey","research"]};
    case "submit_research":return {ids:[],topics:["survey","research","legacy.study"]};
    case "learn":return {ids:[],topics:["education","action"]};
    case "buy":return {ids:[intent.shopId,intent.itemId],topics:["economy","action"]};
    case "create_entity":return {ids:[intent.locationId],topics:["creation"]};
    case "accept_job":case "complete_job":return {ids:[],topics:["job"]};
    case "resume_action":case "cancel_action":return {ids:[],topics:["action","decision"]};
    case "acknowledge_event":return {ids:[],topics:["decision"]};
    case "set_routine":case "remove_routine":case "advance_routine":return {ids:[],topics:["routine","decision"]};
    case "wait":case "advance_time":return {ids:[],topics:["decision","action"]};
  }
}
