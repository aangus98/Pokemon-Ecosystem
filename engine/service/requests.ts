import { parseCorrectionProposal } from "../corrections.js";
import type { CorrectionProposal,CorrectionApproval } from "../corrections.js";
import type { GatewayProposal, GatewayRequest } from "../gateway/contracts.js";
import { parseGatewayRequest } from "../gateway/validation.js";
import type { HistoryQuery } from "../../saves/persistence/retrieval.js";
import type { HistoryKind,TimelineRef } from "../../saves/persistence/contracts.js";

const object=(v:unknown):v is Record<string,unknown>=>typeof v==="object"&&v!==null&&!Array.isArray(v);
const id=(x:unknown):x is string=>typeof x==="string"&&x.trim().length>0&&x.length<=256&&!x.includes("\0");
const integer=(x:unknown):x is number=>typeof x==="number"&&Number.isSafeInteger(x)&&x>=0;
function exact(v:Record<string,unknown>,required:string[],optional:string[]=[]):boolean{
  return required.every(k=>Object.hasOwn(v,k))&&Object.keys(v).every(k=>required.includes(k)||optional.includes(k));
}
const base=["version","kind","campaignId","timelineId"];
function scope(v:Record<string,unknown>):TimelineRef|undefined{
  if(v.version!==1||!id(v.campaignId)||!id(v.timelineId))return undefined;
  return {campaignId:v.campaignId,timelineId:v.timelineId};
}
export type TransportRequest=GatewayRequest|
  (TimelineRef&{kind:"review";proposalId:string})|
  (TimelineRef&{kind:"approve";proposal:GatewayProposal})|
  (TimelineRef&{kind:"admin_checkpoint";revision?:number})|
  (TimelineRef&{kind:"admin_history";query:HistoryQuery})|
  (TimelineRef&{kind:"correction_preview";proposal:CorrectionProposal})|
  (TimelineRef&{kind:"correction_apply";approval:CorrectionApproval})|
  (TimelineRef&{kind:"admin_summary"})|
  (TimelineRef&{kind:"admin_metrics"})|
  (TimelineRef&{kind:"admin_places";match?:string})|
  (TimelineRef&{kind:"admin_diagnostics";maxRevisions?:number})|
  (TimelineRef&{kind:"admin_correction_preview";proposal:CorrectionProposal})|
  (TimelineRef&{kind:"admin_correction_apply";approval:CorrectionApproval})|
  (TimelineRef&{kind:"admin_audit";after?:number;limit?:number});
const historyKinds:readonly HistoryKind[]=["command","outcome","action","event","roll","dialogue","state_change","knowledge","transaction","correction"];
function historyQuery(v:unknown,s:TimelineRef):HistoryQuery|undefined{
  if(!object(v)||!exact(v,[],["entityId","eventId","topic","kind","fromTime","throughTime","fromDate","throughDate","limit","after","includeAncestors"]))return undefined;
  for(const key of ["entityId","eventId","topic","fromDate","throughDate"] as const)if(Object.hasOwn(v,key)&&!id(v[key]))return undefined;
  if(Object.hasOwn(v,"kind")&&!historyKinds.includes(v.kind as HistoryKind))return undefined;
  for(const key of ["fromTime","throughTime"] as const)if(Object.hasOwn(v,key)&&!integer(v[key]))return undefined;
  if(Object.hasOwn(v,"limit")&&(!integer(v.limit)||v.limit<1||v.limit>100))return undefined;
  if(Object.hasOwn(v,"includeAncestors")&&typeof v.includeAncestors!=="boolean")return undefined;
  if(Object.hasOwn(v,"after")){
    const a=v.after;
    if(!object(a)||!exact(a,["campaignId","timelineId","queryKey","throughRevision","depth","revision","ordinal"])||
       a.campaignId!==s.campaignId||a.timelineId!==s.timelineId||
       typeof a.queryKey!=="string"||!/^[0-9a-f]{64}$/.test(a.queryKey)||
       !integer(a.throughRevision)||!integer(a.depth)||!integer(a.revision)||!integer(a.ordinal))return undefined;
  }
  return {...s,...v} as HistoryQuery;
}
export function parseTransportRequest(input:unknown):TransportRequest|undefined{
  if(!object(input))return undefined;
  const s=scope(input);
  if(!s)return undefined;
  switch(input.kind){
    case "admin_summary":
      return exact(input,base)?{...s,kind:"admin_summary"}:undefined;
    case "admin_metrics":
      return exact(input,base)?{...s,kind:"admin_metrics"}:undefined;
    case "admin_places":
      if(!exact(input,base,["match"])||(Object.hasOwn(input,"match")&&(typeof input.match!=="string"||input.match.length>80||input.match.includes("\0"))))return undefined;
      return {...s,kind:"admin_places",...(typeof input.match==="string"&&input.match.trim()&&{match:input.match.trim()})};
    case "admin_diagnostics":
      if(!exact(input,base,["maxRevisions"])||(Object.hasOwn(input,"maxRevisions")&&(!integer(input.maxRevisions)||input.maxRevisions<1||input.maxRevisions>100000)))return undefined;
      return {...s,kind:"admin_diagnostics",...(integer(input.maxRevisions)&&{maxRevisions:input.maxRevisions})};
    case "admin_audit":
      if(!exact(input,base,["after","limit"])||(Object.hasOwn(input,"after")&&!integer(input.after))||
        (Object.hasOwn(input,"limit")&&(!integer(input.limit)||input.limit<1||input.limit>200)))return undefined;
      return {...s,kind:"admin_audit",...(integer(input.after)&&{after:input.after}),...(integer(input.limit)&&{limit:input.limit})};
    case "admin_correction_preview":
    case "admin_correction_apply":
    case "correction_preview":
    case "correction_apply":{
      const apply=input.kind==="correction_apply"||input.kind==="admin_correction_apply";
      const prefix=input.kind.startsWith("admin_")?"admin_":"";
      if(!exact(input,[...base,"proposalId","expectedRevision","entityId","newName","reason",...(apply?["approvalDigest"]:[])]))return undefined;
      const proposal=parseCorrectionProposal({...s,proposalId:input.proposalId,expectedRevision:input.expectedRevision,entityId:input.entityId,newName:input.newName,reason:input.reason});
      if(!proposal)return undefined;
      if(!apply)return {...s,kind:prefix?"admin_correction_preview":"correction_preview",proposal};
      if(typeof input.approvalDigest!=="string"||!/^[0-9a-f]{64}$/.test(input.approvalDigest))return undefined;
      return {...s,kind:prefix?"admin_correction_apply":"correction_apply",approval:{...proposal,approvalDigest:input.approvalDigest}};
    }
    case "review":
      return exact(input,[...base,"proposalId"])&&id(input.proposalId)?{...s,kind:"review",proposalId:input.proposalId}:undefined;
    case "approve":{
      if(!exact(input,[...base,"proposalId","expectedRevision","intent"]))return undefined;
      const parsed=parseGatewayRequest({...input,kind:"propose"});
      return parsed.status==="parsed"&&parsed.request.kind==="propose"?{...s,kind:"approve",proposal:parsed.request}:undefined;
    }
    case "admin_checkpoint":
      if(!exact(input,base,["revision"])||(Object.hasOwn(input,"revision")&&!integer(input.revision)))return undefined;
      return {...s,kind:"admin_checkpoint",...(integer(input.revision)&&{revision:input.revision})};
    case "admin_history":{
      if(!exact(input,[...base,"query"]))return undefined;
      const q=historyQuery(input.query,s);
      return q?{...s,kind:"admin_history",query:q}:undefined;
    }
    default:{
      const parsed=parseGatewayRequest(input);
      return parsed.status==="parsed"?parsed.request:undefined;
    }
  }
}
