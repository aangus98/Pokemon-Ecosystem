import { parseRoutineDefinition, ROUTINE_HORIZON } from "../player-routines.js";
import { isDeepStrictEqual } from "node:util";
import { DASHBOARD_SECTIONS,GATEWAY_VERSION } from "./contracts.js";
import type {
  ContextQuery, DashboardSection, GatewayExecute, GatewayFailure, GatewayProposal, GatewayRequest,
  GatewayValidation, PlayerIntent, TrustedPlayerContext
} from "./contracts.js";

type RecordValue = Record<string, unknown>;
function object(value:unknown):RecordValue {
  if (value===null || typeof value!=="object" || Array.isArray(value)) throw new Error("Expected an object.");
  const proto=Object.getPrototypeOf(value);
  if (proto!==Object.prototype && proto!==null) throw new Error("Expected a JSON object.");
  return value as RecordValue;
}
function exact(value:RecordValue, required:readonly string[], optional:readonly string[]=[]):void {
  const allowed=new Set([...required,...optional]);
  if (Object.keys(value).some(k=>!allowed.has(k))||required.some(k=>!Object.hasOwn(value,k))) throw new Error("Unexpected or missing field.");
}
function text(value:unknown, max=256):string {
  if (typeof value!=="string" || !value.trim() || value.length>max || value.includes("\0")) throw new Error("Invalid text identifier or field.");
  return value;
}
function integer(value:unknown, min=0, max=Number.MAX_SAFE_INTEGER):number {
  if (typeof value!=="number" || !Number.isSafeInteger(value) || value<min || value>max) throw new Error("Invalid numeric field.");
  return value;
}
function optionalText(value:RecordValue,key:string,max=256):string|undefined {
  return Object.hasOwn(value,key)?text(value[key],max):undefined;
}
function optionalInt(value:RecordValue,key:string,min:number,max:number):number|undefined {
  return Object.hasOwn(value,key)?integer(value[key],min,max):undefined;
}

function optionalList(value:RecordValue,key:string):string[]|undefined {
  if(!Object.hasOwn(value,key))return undefined;
  const items=value[key];
  if(!Array.isArray(items)||items.length>8)throw new Error("Invalid focus list.");
  const result=items.map(value=>text(value));
  if(new Set(result).size!==result.length)throw new Error("Duplicate focus value.");
  return result;
}

/** Reject rather than strip unexpected fields (including dice, modifiers, balances or canon mutations). */
export function parsePlayerIntent(input:unknown):PlayerIntent {
  const value=object(input);
  switch(value.kind){
    case "set_routine":
      exact(value,["kind","routine"]);return {kind:"set_routine",routine:parseRoutineDefinition(value.routine)};
    case "remove_routine":
      exact(value,["kind","routineId"]);return {kind:"remove_routine",routineId:text(value.routineId)};
    case "advance_routine":
      exact(value,["kind","routineId","requestedSeconds"]);return {kind:"advance_routine",routineId:text(value.routineId),requestedSeconds:integer(value.requestedSeconds,1,ROUTINE_HORIZON)};
    case "travel_transport":
      exact(value,["kind","destinationId","mode"]);
      if(!["walk","bicycle","road_vehicle","rail","ferry"].includes(value.mode as string))throw new Error("Invalid transport mode.");
      return {kind:"travel_transport",destinationId:text(value.destinationId),mode:value.mode as "walk"|"bicycle"|"road_vehicle"|"rail"|"ferry"};
    case "travel":
      exact(value,["kind","destinationId"]);
      return {kind:"travel",destinationId:text(value.destinationId)};
    case "advance_time":
      exact(value,["kind","unit","count"]);
      if(!["minute","hour","day","week","month","year"].includes(value.unit as string))throw new Error("Invalid unit of time.");
      return {kind:"advance_time",unit:value.unit as "minute"|"hour"|"day"|"week"|"month"|"year",count:integer(value.count,1,1000)};
    case "wait":
      exact(value,["kind","requestedSeconds"]);
      return {kind:"wait",requestedSeconds:integer(value.requestedSeconds,1)};
    case "survey":{
      exact(value,["kind","requestedMinutes"],["trackerId","station"]);
      const trackerId=optionalText(value,"trackerId");
      if (Object.hasOwn(value,"station") && value.station!=="blind") throw new Error("Invalid survey station.");
      return {kind:"survey",requestedMinutes:integer(value.requestedMinutes,1,Math.floor(Number.MAX_SAFE_INTEGER/60)),
        ...(trackerId!==undefined&&{trackerId}),...(value.station==="blind"&&{station:"blind"})};
    }
    case "care":
      exact(value,["kind","companionId","task"]);
      if(value.task!=="feed"&&value.task!=="rest")throw new Error("Invalid care task.");
      return {kind:"care",companionId:text(value.companionId),task:value.task};
    case "accept_job":
    case "complete_job":
      exact(value,["kind","jobId"]);
      return {kind:value.kind,jobId:text(value.jobId)};
    case "submit_research":
      exact(value,["kind","question","hypothesis"]);
      return {kind:"submit_research",question:text(value.question,4000),hypothesis:text(value.hypothesis,4000)};
    case "buy":
      exact(value,["kind","shopId","itemId","quantity"]);
      return {kind:"buy",shopId:text(value.shopId,128),itemId:text(value.itemId,128),quantity:integer(value.quantity,1,99)};
    case "learn":{
      exact(value,["kind","skillId","method","requestedMinutes"]);
      if(value.method!=="study"&&value.method!=="practice")throw new Error("Invalid learning method.");
      const minutes=integer(value.requestedMinutes,15,720);
      if(minutes%15!==0)throw new Error("Learning is planned in quarter hours.");
      return {kind:"learn",skillId:text(value.skillId,64),method:value.method,requestedMinutes:minutes};
    }
    case "dialogue":
      exact(value,["kind","npcId","playerWords","npcWords"]);
      return {kind:"dialogue",npcId:text(value.npcId),playerWords:text(value.playerWords,2000),npcWords:text(value.npcWords,2000)};
    case "create_entity":
      exact(value,["kind","entityType","name","locationId"]);
      if(value.entityType!=="human"&&value.entityType!=="location"&&value.entityType!=="business")throw new Error("Invalid creation type.");
      return {kind:"create_entity",entityType:value.entityType,name:text(value.name,120),locationId:text(value.locationId)};
    case "resume_action":
    case "cancel_action":
      exact(value,["kind","actionId"]);
      return {kind:value.kind,actionId:text(value.actionId)};
    case "acknowledge_event":
      exact(value,["kind","eventId"]);
      return {kind:"acknowledge_event",eventId:text(value.eventId)};
    default:throw new Error("Unknown player intent.");
  }
}
function parseQuery(input:unknown):ContextQuery {
  const value=object(input);
  switch(value.kind){
    case "status":
    case "choices":
      exact(value,["kind"]);return {kind:value.kind};
    case "known_entity":
      exact(value,["kind","entityId"]);return {kind:"known_entity",entityId:text(value.entityId)};
    case "knowledge":
    case "known_history":{
      exact(value,["kind"],["topic","limit","after"]);
      const topic=optionalText(value,"topic");
      const limit=optionalInt(value,"limit",1,100);
      const after=optionalText(value,"after",512);
      return {kind:value.kind,...(topic!==undefined&&{topic}),...(limit!==undefined&&{limit}),...(after!==undefined&&{after})};
    }
    case "dashboard":
      exact(value,["kind","section"]);
      if(typeof value.section!=="string"||!(DASHBOARD_SECTIONS as readonly string[]).includes(value.section))throw new Error("Unknown dashboard.");
      return {kind:"dashboard",section:value.section as DashboardSection};
    default:throw new Error("Unknown context query.");
  }
}
export type ParsedRequest = {readonly status:"parsed";readonly request:GatewayRequest}|GatewayFailure;
const base=["version","kind","campaignId","timelineId"] as const;
function failure(code:GatewayFailure["code"],message:string):GatewayFailure {return {status:"rejected",code,message};}

/** Public request boundary. Actor, access role, resolution, approval and raw state are forbidden. */
export function parseGatewayRequest(input:unknown):ParsedRequest {
  try {
    const value=object(input);
    if(value.version!==GATEWAY_VERSION)throw new Error("Unsupported gateway version.");
    const scope={version:GATEWAY_VERSION,campaignId:text(value.campaignId),timelineId:text(value.timelineId)};
    switch(value.kind){
      case "query":
        exact(value,[...base,"requestId","query"]);
        return {status:"parsed",request:{...scope,kind:"query",requestId:text(value.requestId),query:parseQuery(value.query)}};
      case "assemble":{
        exact(value,[...base,"requestId","expectedRevision"],["intent","entityIds","topics"]);
        const entityIds=optionalList(value,"entityIds"),topics=optionalList(value,"topics");
        return {status:"parsed",request:{...scope,kind:"assemble",requestId:text(value.requestId),expectedRevision:integer(value.expectedRevision),
          ...(Object.hasOwn(value,"intent")&&{intent:parsePlayerIntent(value.intent)}),
          ...(entityIds!==undefined&&{entityIds}),...(topics!==undefined&&{topics})}};
      }
      case "propose":
        exact(value,[...base,"proposalId","expectedRevision","intent"]);
        return {status:"parsed",request:{...scope,kind:"propose",proposalId:text(value.proposalId),expectedRevision:integer(value.expectedRevision),intent:parsePlayerIntent(value.intent)}};
      case "execute":
        exact(value,[...base,"commandId","proposalId","expectedRevision"]);
        return {status:"parsed",request:{...scope,kind:"execute",commandId:text(value.commandId),proposalId:text(value.proposalId),expectedRevision:integer(value.expectedRevision)}};
      default:throw new Error("Unknown gateway request.");
    }
  }catch{
    return failure("malformed","Request does not match the supported gateway contract.");
  }
}

function sameScope(a:{campaignId:string;timelineId:string},b:{campaignId:string;timelineId:string}):boolean {
  return a.campaignId===b.campaignId && a.timelineId===b.timelineId;
}

/**
 * Checks the proposal against a server-held player approval and current world scope.
 * Pure and side-effect free: does not advance time, draw RNG, resolve feasibility
 * or grant authority purely because the AI declared an action.
 */
export function validateAuthorization(execute:GatewayExecute,proposal:GatewayProposal,context:TrustedPlayerContext):GatewayValidation {
  // Re-parse to protect runtime callers that bypass TypeScript.
  const e=parseGatewayRequest(execute),p=parseGatewayRequest(proposal);
  if(e.status!=="parsed"||e.request.kind!=="execute"||p.status!=="parsed"||p.request.kind!=="propose") return failure("malformed","Invalid execution request or proposal.");
  const request=e.request, candidate=p.request;
  if(!sameScope(request,context)||!sameScope(candidate,context))return failure("scope_mismatch","Request is not in this campaign timeline.");
  if(request.proposalId!==candidate.proposalId||request.expectedRevision!==candidate.expectedRevision) return failure("proposal_mismatch","Execution does not match the stored proposal.");
  if(request.expectedRevision!==context.currentRevision)return failure("revision_conflict","Campaign state has changed; refresh before proposing an action.");
  if(!context.playerAvailable||typeof context.playerId!=="string"||!context.playerId.trim())return failure("player_unavailable","The player is unavailable.");
  const approval=context.approval;
  if(!approval)return failure("approval_required","A player decision is required.");
  if(!sameScope(approval,context)||approval.playerId!==context.playerId||approval.proposalId!==request.proposalId||approval.expectedRevision!==request.expectedRevision)
    return failure("approval_mismatch","Approval does not match this proposal and revision.");
  let approved:PlayerIntent;
  try{approved=parsePlayerIntent(approval.intent);}catch{return failure("approval_mismatch","Approval contains an invalid intention.");}
  if(!isDeepStrictEqual(approved,candidate.intent))return failure("approval_mismatch","Proposed action differs from the player's approved intention.");
  return {status:"approved_for_engine_validation",authorized:{
    campaignId:request.campaignId,timelineId:request.timelineId,commandId:request.commandId,proposalId:request.proposalId,
    expectedRevision:request.expectedRevision,playerId:context.playerId,intent:approved
  }};
}
