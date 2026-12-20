import { parseCorrectionProposal,correctionCommandId } from "../corrections.js";
import type { CorrectionApproval,CorrectionPreview,CorrectionResult } from "../corrections.js";
import { createHash,randomUUID } from "node:crypto";
import type { TimelineRef } from "../../saves/persistence/contracts.js";
import type { AssembledPlayerContext,ContextAssemblyRequest,ContextQuery,GatewayExecutionResult,GatewayProposal,GatewayQueryResult,PlayerIntent } from "../gateway/contracts.js";
import { parseGatewayRequest,parsePlayerIntent } from "../gateway/validation.js";
import type { ProposalReasoner } from "../gateway/reasoning-coordinator.js";

type Session=TimelineRef&{status:"available";role:"model"|"player";playerId:string;revision:number};
type Recorded={status:"recorded"|"already_recorded";proposalId:string;revision:number};
type Review={status:"available";proposal:GatewayProposal;approved:boolean;currentRevision:number};
type Committed=Extract<GatewayExecutionResult,{status:"committed"|"already_committed"}>;
type Available=Extract<GatewayQueryResult,{status:"available"}>;
const record=(x:unknown):x is Record<string,unknown>=>typeof x==="object"&&x!==null&&!Array.isArray(x);
const same=(a:TimelineRef,b:TimelineRef)=>a.campaignId===b.campaignId&&a.timelineId===b.timelineId;
const validRevision=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;

export class GatewayClientError extends Error {
  constructor(readonly code:string,message:string){super(message);}
}
const invalid=()=>new GatewayClientError("invalid_response","Gateway returned an unexpected response.");
/** Only local HTTP for the prototype. Never forward a bearer credential through
 * redirects, remote URLs, or a model's prompt. A future TLS client is separate. */
class Transport {
  private readonly base:string;
  #token:string;
  constructor(base:string,token:string){
    const url=new URL(base);
    if(url.protocol!=="http:"||url.hostname!=="127.0.0.1"||url.username||url.password||url.pathname!=="/"||url.search||url.hash||
      !/^[A-Za-z0-9_-]{43}$/.test(token))throw new GatewayClientError("configuration","Expected a loopback service URL and a private credential.");
    this.base=url.origin;this.#token=token;
  }
  async call(endpoint:string,body?:unknown):Promise<Record<string,unknown>>{
    const id=randomUUID();let res:Response;
    try{
      res=await fetch(this.base+"/v1/"+endpoint,{method:body===undefined?"GET":"POST",redirect:"error",signal:AbortSignal.timeout(15000),
        headers:{Authorization:"Bearer "+this.#token,"X-Request-Id":id,...(body!==undefined&&{"Content-Type":"application/json"})},
        ...(body!==undefined&&{body:JSON.stringify(body)})});
    }catch{throw new GatewayClientError("connection","Could not safely contact the local gateway; reconnect before retrying.");}
    let packet:unknown;
    try{
      const reader=res.body?.getReader();
      if(!reader)throw invalid();
      const chunks:Uint8Array[]=[];let count=0;
      while(true){
        const item=await reader.read();
        if(item.done)break;
        count+=item.value.length;
        if(count>1024*1024){await reader.cancel();throw invalid();}
        chunks.push(item.value);
      }
      packet=JSON.parse(Buffer.concat(chunks).toString("utf8"));
    }catch{throw invalid();}
    if(!record(packet)||packet.version!==1||packet.requestId!==id||!record(packet.result)||typeof packet.result.status!=="string")throw invalid();
    const result=packet.result;
    if(result.status==="rejected"){
      if(typeof result.code!=="string"||typeof result.message!=="string")throw invalid();
      throw new GatewayClientError(result.code,result.message);
    }
    if(!res.ok)throw invalid();
    return result;
  }
}
function readSession(r:Record<string,unknown>,role:Session["role"]):Session{
  if(r.status!=="available"||r.role!==role||typeof r.campaignId!=="string"||typeof r.timelineId!=="string"||
    typeof r.playerId!=="string"||!validRevision(r.revision))throw new GatewayClientError("configuration","Credential does not identify the required active player role.");
  return {status:"available",role,campaignId:r.campaignId,timelineId:r.timelineId,playerId:r.playerId,revision:r.revision};
}
function readProposal(input:unknown):GatewayProposal{
  const r=parseGatewayRequest(input);
  if(r.status!=="parsed"||r.request.kind!=="propose")throw new GatewayClientError("malformed","Expected a valid proposal.");
  return r.request;
}
function envelope(scope:TimelineRef){return {version:1 as const,campaignId:scope.campaignId,timelineId:scope.timelineId};}
function commandId(scope:TimelineRef,id:string,revision:number):string{
  return "client-"+createHash("sha256").update(JSON.stringify([scope.campaignId,scope.timelineId,id,revision])).digest("hex");
}

/** Model-facing interface has no approve or admin operation. The transport owns
 * the token privately; reasoner callbacks receive only bounded projected data. */
export class ModelGatewayClient {
  #transport:Transport;
  #initial:Session;
  private constructor(transport:Transport,initial:Session){this.#transport=transport;this.#initial=initial;}
  static async connect(base:string,token:string):Promise<ModelGatewayClient>{
    const t=new Transport(base,token);return new ModelGatewayClient(t,readSession(await t.call("session"),"model"));
  }
  async session():Promise<Session>{
    const current=readSession(await this.#transport.call("session"),"model");
    if(!same(current,this.#initial)||current.playerId!==this.#initial.playerId)throw invalid();
    return current;
  }
  async query(query:ContextQuery):Promise<Available>{
    const r=await this.#transport.call("query",{...envelope(this.#initial),kind:"query",requestId:randomUUID(),query});
    if(r.status!=="available"||!validRevision(r.revision)||!record(r.view)||r.view.playerId!==this.#initial.playerId||!Array.isArray(r.view.facts))throw invalid();
    return r as unknown as Available;
  }
  async assemble(expectedRevision:number,focus:Pick<ContextAssemblyRequest,"intent"|"entityIds"|"topics">={}):Promise<AssembledPlayerContext>{
    const request={...envelope(this.#initial),kind:"assemble" as const,requestId:randomUUID(),expectedRevision,...focus};
    const parsed=parseGatewayRequest(request);
    if(parsed.status!=="parsed"||parsed.request.kind!=="assemble")throw new GatewayClientError("malformed","Invalid context focus.");
    const r=await this.#transport.call("assemble",parsed.request);
    if(r.status!=="available"||r.revision!==expectedRevision||r.campaignId!==this.#initial.campaignId||r.timelineId!==this.#initial.timelineId||
       r.playerId!==this.#initial.playerId||!record(r.plan)||!Array.isArray(r.facts)||typeof r.contextDigest!=="string")throw invalid();
    return r as unknown as AssembledPlayerContext;
  }
  async register(intent:PlayerIntent,expectedRevision:number,proposalId:string=randomUUID()):Promise<GatewayProposal>{
    return this.registerProposal({...envelope(this.#initial),kind:"propose",proposalId,expectedRevision,intent:parsePlayerIntent(intent)});
  }
  async registerProposal(input:unknown):Promise<GatewayProposal>{
    const proposal=readProposal(input);
    if(!same(proposal,this.#initial))throw new GatewayClientError("scope_mismatch","Proposal is outside the connected campaign.");
    const r=await this.#transport.call("propose",proposal);
    if((r.status!=="recorded"&&r.status!=="already_recorded")||r.proposalId!==proposal.proposalId||r.revision!==proposal.expectedRevision)throw invalid();
    return proposal;
  }
  async proposeWith(provider:ProposalReasoner,expectedRevision:number,focus:Pick<ContextAssemblyRequest,"intent"|"entityIds"|"topics">={}):Promise<GatewayProposal>{
    const packet=await this.assemble(expectedRevision,focus);
    if(packet.plan.mode==="engine_only"){
      if(!focus.intent)throw invalid();
      return this.register(focus.intent,expectedRevision);
    }
    // Provider-neutral, one optional call; no credentials, host or approval callback.
    if(packet.plan.maxModelCalls!==1)throw invalid();
    const request={...envelope(this.#initial),kind:"assemble" as const,requestId:randomUUID(),expectedRevision,...focus};
    let candidate:unknown;
    try{candidate=await provider.propose(structuredClone(packet),structuredClone(request));}
    catch{throw new GatewayClientError("provider_failure","The optional reasoning provider could not prepare a proposal.");}
    const proposal=readProposal(candidate);
    if(!same(proposal,this.#initial)||proposal.expectedRevision!==packet.revision||(focus.intent&&proposal.intent.kind!==focus.intent.kind))
      throw new GatewayClientError("proposal_mismatch","Reasoner proposal does not match the connected scope, revision or action kind.");
    return this.registerProposal(proposal);
  }
  async execute(proposalId:string,expectedRevision:number):Promise<Committed>{
    const request={...envelope(this.#initial),kind:"execute" as const,proposalId,expectedRevision,commandId:commandId(this.#initial,proposalId,expectedRevision)};
    const parsed=parseGatewayRequest(request);
    if(parsed.status!=="parsed"||parsed.request.kind!=="execute")throw new GatewayClientError("malformed","Invalid execution identity.");
    const r=await this.#transport.call("execute",parsed.request);
    if((r.status!=="committed"&&r.status!=="already_committed")||r.commandId!==request.commandId||r.revision!==expectedRevision+1||!record(r.outcome))throw invalid();
    return r as unknown as Committed;
  }
}

/** Separate trusted player UI credential. Never pass this instance to a reasoner. */
export class PlayerApprovalClient {
  #transport:Transport;
  #initial:Session;
  private constructor(transport:Transport,initial:Session){this.#transport=transport;this.#initial=initial;}
  static async connect(base:string,token:string):Promise<PlayerApprovalClient>{
    const t=new Transport(base,token);return new PlayerApprovalClient(t,readSession(await t.call("session"),"player"));
  }
  async session():Promise<Session>{
    const current=readSession(await this.#transport.call("session"),"player");
    if(!same(current,this.#initial)||current.playerId!==this.#initial.playerId)throw invalid();
    return current;
  }
  async review(proposalId:string):Promise<Review>{
    const r=await this.#transport.call("review",{...envelope(this.#initial),kind:"review",proposalId});
    if(r.status!=="available"||typeof r.approved!=="boolean"||!validRevision(r.currentRevision))throw invalid();
    const proposal=readProposal(r.proposal);
    if(!same(proposal,this.#initial)||proposal.proposalId!==proposalId)throw invalid();
    return {status:"available",proposal,approved:r.approved,currentRevision:r.currentRevision};
  }
  async previewCorrection(entityId:string,newName:string,reason:string,expectedRevision:number,proposalId:string=randomUUID()):Promise<CorrectionPreview>{
    const p=parseCorrectionProposal({campaignId:this.#initial.campaignId,timelineId:this.#initial.timelineId,proposalId,expectedRevision,entityId,newName,reason});
    if(!p)throw new GatewayClientError("malformed","Invalid correction proposal.");
    const r=await this.#transport.call("correction/preview",{version:1,kind:"correction_preview",...p});
    const received=parseCorrectionProposal(r.proposal);
    if(r.status!=="available"||!received||JSON.stringify(received)!==JSON.stringify(p)||typeof r.before!=="string"||r.after!==p.newName||
       !Array.isArray(r.impact)||!r.impact.every(x=>typeof x==="string")||typeof r.approvalDigest!=="string"||!/^[0-9a-f]{64}$/.test(r.approvalDigest))throw invalid();
    return {status:"available",proposal:p,before:r.before,after:p.newName,impact:r.impact,approvalDigest:r.approvalDigest};
  }
  async applyCorrection(approval:CorrectionApproval):Promise<CorrectionResult>{
    const {approvalDigest,...input}=approval,p=parseCorrectionProposal(input);
    if(!p||!same(p,this.#initial)||typeof approvalDigest!=="string"||!/^[0-9a-f]{64}$/.test(approvalDigest))
      throw new GatewayClientError("malformed","Invalid correction approval.");
    const r=await this.#transport.call("correction/apply",{version:1,kind:"correction_apply",...p,approvalDigest});
    if((r.status!=="committed"&&r.status!=="already_committed")||r.revision!==p.expectedRevision+1||r.proposalId!==p.proposalId||
       r.commandId!==correctionCommandId(p)||typeof r.before!=="string"||r.after!==p.newName)throw invalid();
    return {status:r.status,revision:r.revision,proposalId:p.proposalId,commandId:r.commandId,before:r.before,after:p.newName};
  }
  async approve(input:GatewayProposal):Promise<Recorded>{
    const p=readProposal(input);
    if(!same(p,this.#initial))throw new GatewayClientError("scope_mismatch","Approval is outside the connected campaign.");
    const r=await this.#transport.call("approve",{...p,kind:"approve"});
    if((r.status!=="recorded"&&r.status!=="already_recorded")||r.proposalId!==p.proposalId||r.revision!==p.expectedRevision)throw invalid();
    return r as unknown as Recorded;
  }
}

type AdminSession=TimelineRef&{status:"available";role:"admin";permissions:string[]};
/** Administrator credential (II.11.3). Separate from both play clients; never
 * hand it to a reasoner or a player interface. Every call is audited server-side. */
export class AdminGatewayClient {
  #transport:Transport;
  #initial:AdminSession;
  private constructor(transport:Transport,initial:AdminSession){this.#transport=transport;this.#initial=initial;}
  private static read(r:Record<string,unknown>):AdminSession{
    if(r.status!=="available"||r.role!=="admin"||typeof r.campaignId!=="string"||typeof r.timelineId!=="string"||
      !Array.isArray(r.permissions)||!r.permissions.every(p=>typeof p==="string"))throw new GatewayClientError("configuration","Credential does not identify an administrator.");
    return {status:"available",role:"admin",campaignId:r.campaignId,timelineId:r.timelineId,permissions:r.permissions as string[]};
  }
  static async connect(base:string,token:string):Promise<AdminGatewayClient>{
    const t=new Transport(base,token);return new AdminGatewayClient(t,AdminGatewayClient.read(await t.call("session")));
  }
  async session():Promise<AdminSession>{
    const s=AdminGatewayClient.read(await this.#transport.call("session"));
    if(!same(s,this.#initial))throw invalid();
    return s;
  }
  private call(endpoint:string,kind:string,body:Record<string,unknown>={}){
    return this.#transport.call(endpoint,{...envelope(this.#initial),kind,...body});
  }
  summary(){return this.call("admin/summary","admin_summary");}
  metrics(){return this.call("admin/metrics","admin_metrics");}
  /** Liveness: "ok" when the gateway answers and can read this campaign. */
  async health():Promise<"ok"|"unavailable">{
    try{return (await this.#transport.call("health")).status==="ok"?"ok":"unavailable";}catch{return "unavailable";}
  }
  places(match?:string){return this.call("admin/places","admin_places",match?{match}:{});}
  diagnostics(maxRevisions?:number){return this.call("admin/diagnostics","admin_diagnostics",maxRevisions===undefined?{}:{maxRevisions});}
  history(query:Record<string,unknown>){return this.call("admin/history","admin_history",{query});}
  checkpoint(revision?:number){return this.call("admin/checkpoint","admin_checkpoint",revision===undefined?{}:{revision});}
  audit(after?:number,limit?:number){return this.call("admin/audit","admin_audit",{...(after!==undefined&&{after}),...(limit!==undefined&&{limit})});}
  async previewCorrection(entityId:string,newName:string,reason:string,expectedRevision:number,proposalId:string=randomUUID()){
    const proposal=parseCorrectionProposal({campaignId:this.#initial.campaignId,timelineId:this.#initial.timelineId,proposalId,expectedRevision,entityId,newName,reason});
    if(!proposal)throw new GatewayClientError("malformed","Invalid correction proposal.");
    const r=await this.call("admin/correction/preview","admin_correction_preview",{proposalId,expectedRevision,entityId,newName,reason});
    if(r.status!=="available"||typeof r.approvalDigest!=="string"||!/^[0-9a-f]{64}$/.test(r.approvalDigest)||typeof r.before!=="string"||r.after!==newName||!Array.isArray(r.impact))throw invalid();
    return {approval:{...proposal,approvalDigest:r.approvalDigest},before:r.before,after:r.after as string,impact:r.impact as string[]};
  }
  async applyCorrection(approval:CorrectionApproval){
    const {approvalDigest,...input}=approval,p=parseCorrectionProposal(input);
    if(!p||!same(p,this.#initial)||!/^[0-9a-f]{64}$/.test(approvalDigest??""))throw new GatewayClientError("malformed","Invalid correction approval.");
    const r=await this.call("admin/correction/apply","admin_correction_apply",{proposalId:p.proposalId,expectedRevision:p.expectedRevision,entityId:p.entityId,newName:p.newName,reason:p.reason,approvalDigest});
    if((r.status!=="committed"&&r.status!=="already_committed")||r.revision!==p.expectedRevision+1||r.commandId!==correctionCommandId(p))throw invalid();
    return r as {status:"committed"|"already_committed";revision:number;before:string;after:string};
  }
}
