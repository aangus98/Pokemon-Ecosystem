import type { DatabaseSync } from "node:sqlite";
import type { AssembledPlayerContext,GatewayFailure,GatewayProposal,PlayerApproval,ProposalOrigin,TrustedPlayerContext } from "../../engine/gateway/contracts.js";
import type { ProposalStore } from "../../engine/gateway/executor.js";
import { parseGatewayRequest,validateAuthorization } from "../../engine/gateway/validation.js";
import { validateTimelineRef } from "./identity.js";
import { provisionSqliteSchema } from "./sqlite-schema.js";
import type { TimelineRef } from "./contracts.js";
import { digestContext } from "../../engine/gateway/context-assembly.js";
import { reasoningPlan } from "../../engine/gateway/reasoning.js";
import { isDeepStrictEqual } from "node:util";

export type ProposalWriteResult=GatewayFailure|{readonly status:"recorded"|"already_recorded";readonly proposalId:string;readonly revision:number};
const fail=(code:GatewayFailure["code"],message:string):GatewayFailure=>({status:"rejected",code,message});
const storage=()=>fail("storage_failure","Proposal could not be safely stored or retrieved.");
const scopeMatches=(a:TimelineRef,b:TimelineRef)=>a.campaignId===b.campaignId&&a.timelineId===b.timelineId;
interface Stored {proposal:GatewayProposal;playerId:string;origin:ProposalOrigin|null}
const validPlans=[reasoningPlan(),reasoningPlan({kind:"wait",requestedSeconds:1}),reasoningPlan({kind:"submit_research",question:"q",hypothesis:"h"})];
function validOrigin(origin:ProposalOrigin):boolean{
  return !!origin&&typeof origin.contextDigest==="string"&&/^[0-9a-f]{64}$/.test(origin.contextDigest)&&validPlans.some(p=>isDeepStrictEqual(p,origin.plan));
}
function result(status:"recorded"|"already_recorded",p:GatewayProposal):ProposalWriteResult{return {status,proposalId:p.proposalId,revision:p.expectedRevision};}

/** Trusted host-side store. Registering a proposal never approves or executes it.
 * recordApproval must only be invoked with independent, actual player consent.
 * Untrusted model requests cannot call that method or supply trusted context. */
export class SqliteProposalStore implements ProposalStore {
  constructor(private readonly db:DatabaseSync){
    db.exec("PRAGMA busy_timeout = 5000");provisionSqliteSchema(db);
  }
  private atomic<T>(fn:()=>T):T{
    if(this.db.prepare("PRAGMA foreign_keys").get()?.foreign_keys!==1)throw new Error("Foreign keys required.");
    this.db.exec("BEGIN IMMEDIATE");
    try{const output=fn();this.db.exec("COMMIT");return output;}
    catch(e){this.db.exec("ROLLBACK");throw e;}
  }
  private read(scope:TimelineRef,id:string):Stored|null{
    validateTimelineRef(scope);
    const row=this.db.prepare("SELECT player_id, expected_revision, proposal_json, origin_json FROM gateway_proposals WHERE campaign_id=? AND timeline_id=? AND proposal_id=?").get(scope.campaignId,scope.timelineId,id);
    if(!row)return null;
    if(typeof row.player_id!=="string"||typeof row.proposal_json!=="string")throw new Error("Invalid proposal record.");
    const parsed=parseGatewayRequest(JSON.parse(row.proposal_json));
    if(parsed.status!=="parsed"||parsed.request.kind!=="propose"||!scopeMatches(scope,parsed.request)||
       parsed.request.proposalId!==id||parsed.request.expectedRevision!==row.expected_revision)throw new Error("Invalid proposal record.");
    const origin:ProposalOrigin|null=typeof row.origin_json==="string"?JSON.parse(row.origin_json):null;
    if(origin!==null&&!validOrigin(origin))throw new Error("Invalid proposal origin.");
    return {proposal:parsed.request,playerId:row.player_id,origin};
  }
  private activeHead(p:GatewayProposal,ctx:TrustedPlayerContext):GatewayFailure|undefined{
    if(!scopeMatches(p,ctx))return fail("scope_mismatch","Proposal is outside this timeline.");
    if(!ctx.playerAvailable||!ctx.playerId)return fail("player_unavailable","The player is unavailable.");
    if(ctx.currentRevision!==p.expectedRevision)return fail("revision_conflict","Campaign state has changed.");
    const head=this.db.prepare(`SELECT c.revision,c.snapshot_json FROM checkpoints c WHERE campaign_id=? AND timeline_id=?
      AND (revision=0 OR EXISTS(SELECT 1 FROM commands d WHERE d.campaign_id=c.campaign_id AND d.timeline_id=c.timeline_id AND d.committed_revision=c.revision))
      ORDER BY revision DESC LIMIT 1`).get(p.campaignId,p.timelineId);
    if(!head)return fail("not_found","Campaign timeline is unavailable.");
    if(head.revision!==p.expectedRevision)return fail("revision_conflict","Campaign state has changed.");
    if(typeof head.snapshot_json!=="string")throw new Error("Invalid checkpoint.");
    const state=JSON.parse(head.snapshot_json);
    if(state.playerId!==ctx.playerId||!state.entities.some((v:{id:string;type:string;status:string})=>v.id===ctx.playerId&&v.type==="human"&&v.status==="active"))
      return fail("player_unavailable","The player is unavailable.");
    return undefined;
  }
  async register(input:unknown,ctx:TrustedPlayerContext,packet?:AssembledPlayerContext):Promise<ProposalWriteResult>{
    const parsed=parseGatewayRequest(input);
    if(parsed.status!=="parsed"||parsed.request.kind!=="propose")return fail("malformed","Invalid proposal.");
    const p=parsed.request;
    if(!scopeMatches(p,ctx))return fail("scope_mismatch","Proposal is outside this timeline.");
    if(!ctx.playerAvailable||!ctx.playerId)return fail("player_unavailable","The player is unavailable.");
    try{
      let origin:ProposalOrigin|null=null;
      if(packet){
        const {contextDigest,...body}=packet;
        origin={contextDigest,plan:packet.plan};
        if(!validOrigin(origin)||!scopeMatches(p,packet)||packet.playerId!==ctx.playerId||packet.revision!==p.expectedRevision||
          packet.status!=="available"||packet.facts.length>packet.plan.maxFacts||Buffer.byteLength(JSON.stringify(packet))>packet.plan.maxContextBytes||
          digestContext(body)!==contextDigest)return fail("proposal_mismatch","Proposal context does not match its scope, revision or digest.");
      }
      return this.atomic(()=>{
      const prior=this.read(p,p.proposalId);
      if(prior)return prior.playerId===ctx.playerId&&isDeepStrictEqual(prior.proposal,p)&&isDeepStrictEqual(prior.origin,origin)?result("already_recorded",p):fail("proposal_mismatch","Proposal ID already belongs to another proposal.");
      const rejected=this.activeHead(p,ctx);if(rejected)return rejected;
      this.db.prepare("INSERT INTO gateway_proposals VALUES (?,?,?,?,?,?,?)").run(p.campaignId,p.timelineId,p.proposalId,ctx.playerId,p.expectedRevision,JSON.stringify(p),origin?JSON.stringify(origin):null);
      return result("recorded",p);
    });}catch{return storage();}
  }
  async recordApproval(scope:TimelineRef,proposalId:string,ctx:TrustedPlayerContext):Promise<ProposalWriteResult>{
    if(!scopeMatches(scope,ctx))return fail("scope_mismatch","Approval is outside this timeline.");
    if(!ctx.playerAvailable||!ctx.playerId)return fail("player_unavailable","The player is unavailable.");
    try{return this.atomic(()=>{
      const prior=this.read(scope,proposalId);
      if(!prior||prior.playerId!==ctx.playerId)return fail("not_found","No matching proposal is available.");
      const p=prior.proposal;
      const request={version:1 as const,kind:"execute" as const,campaignId:p.campaignId,timelineId:p.timelineId,proposalId,expectedRevision:p.expectedRevision,commandId:"approval-validation"};
      const auth=validateAuthorization(request,p,{...ctx,currentRevision:p.expectedRevision});
      if(auth.status==="rejected")return auth;
      const a=auth.authorized;
      const approval:PlayerApproval={campaignId:a.campaignId,timelineId:a.timelineId,playerId:a.playerId,proposalId:a.proposalId,expectedRevision:a.expectedRevision,intent:a.intent};
      const previous=this.readApproval(prior);
      if(previous)return isDeepStrictEqual(previous,approval)?result("already_recorded",p):fail("approval_mismatch","Approval differs from the stored decision.");
      const rejected=this.activeHead(p,ctx);if(rejected)return rejected;
      this.db.prepare("INSERT INTO gateway_approvals VALUES (?,?,?,?)").run(p.campaignId,p.timelineId,p.proposalId,JSON.stringify(approval));
      return result("recorded",p);
    });}catch{return storage();}
  }
  async load(scope:TimelineRef,id:string):Promise<GatewayProposal|null>{return this.read(scope,id)?.proposal??null;}
  async loadForPlayer(scope:TimelineRef,id:string,playerId:string):Promise<GatewayProposal|null>{
    const prior=this.read(scope,id);
    return prior&&prior.playerId===playerId?prior.proposal:null;
  }
  private readApproval(prior:Stored):PlayerApproval|null{
    const p=prior.proposal;
    const row=this.db.prepare("SELECT approval_json FROM gateway_approvals WHERE campaign_id=? AND timeline_id=? AND proposal_id=?").get(p.campaignId,p.timelineId,p.proposalId);
    if(!row)return null;
    if(typeof row.approval_json!=="string")throw new Error("Invalid approval.");
    const approval:PlayerApproval=JSON.parse(row.approval_json);
    const expected:PlayerApproval={campaignId:p.campaignId,timelineId:p.timelineId,playerId:prior.playerId,proposalId:p.proposalId,expectedRevision:p.expectedRevision,intent:p.intent};
    if(!isDeepStrictEqual(approval,expected))throw new Error("Approval does not match its proposal.");
    return expected;
  }
  async loadOrigin(scope:TimelineRef,id:string,playerId:string):Promise<ProposalOrigin|null>{
    const prior=this.read(scope,id);
    return prior&&prior.playerId===playerId?prior.origin:null;
  }
  async loadApproval(scope:TimelineRef,id:string,playerId:string):Promise<PlayerApproval|null>{
    const prior=this.read(scope,id);
    return prior&&prior.playerId===playerId?this.readApproval(prior):null;
  }
}
