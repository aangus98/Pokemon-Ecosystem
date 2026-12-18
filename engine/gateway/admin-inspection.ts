import type { CampaignRepository, Checkpoint, TimelineRef } from "../../saves/persistence/contracts.js";
import type { CampaignHistoryReader, HistoryPage, HistoryQuery } from "../../saves/persistence/retrieval.js";
import type { GatewayFailure } from "./contracts.js";

/** Obtained by trusted service authentication, never from a gateway request. */
export interface TrustedAdminContext extends TimelineRef {
  readonly adminId:string;
  readonly canInspect:true;
}

export type AdminCheckpointResult=GatewayFailure|{readonly status:"available";readonly checkpoint:Checkpoint};
export type AdminHistoryResult=GatewayFailure|{readonly status:"available";readonly history:HistoryPage};

function allowed(request:TimelineRef,context:TrustedAdminContext):boolean {
  return context?.canInspect===true&&typeof context.adminId==="string"&&!!context.adminId.trim()&&
    request.campaignId===context.campaignId&&request.timelineId===context.timelineId;
}
const denied=():GatewayFailure=>({status:"rejected",code:"scope_mismatch",message:"Admin inspection is not authorized for this timeline."});
const unavailable=():GatewayFailure=>({status:"rejected",code:"storage_failure",message:"Admin inspection failed."});

/** Explicitly separate privileged API. Never register these methods as player tools. */
export class AdminInspector {
  constructor(private readonly repository:Pick<CampaignRepository,"load">,private readonly history:Pick<CampaignHistoryReader,"query">){}
  async checkpoint(request:TimelineRef&{readonly revision?:number},context:TrustedAdminContext):Promise<AdminCheckpointResult>{
    if(!allowed(request,context))return denied();
    try{
      const result=await this.repository.load({campaignId:request.campaignId,timelineId:request.timelineId},request.revision);
      if(!result)return {status:"rejected",code:"not_found",message:"Checkpoint not found."};
      if(!allowed(result,context))return denied();
      return {status:"available",checkpoint:result};
    }catch{return unavailable();}
  }
  inspectHistory(request:HistoryQuery,context:TrustedAdminContext):AdminHistoryResult{
    if(!allowed(request,context))return denied();
    try{return {status:"available",history:this.history.query(request)};}
    catch{return unavailable();}
  }
}
