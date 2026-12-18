import { reasoningPlan } from "./reasoning.js";
import { createHash } from "node:crypto";
import type { CampaignRepository, CommandReceipt, TimelineRef, HistoryDraft } from "../../saves/persistence/contracts.js";
import type { ContextAssemblyRequest, PlayerApproval, ProposalOrigin, GatewayExecute, GatewayProposal, GatewayService, GatewayQuery, TrustedPlayerContext, GatewayFailure, GatewayExecutionResult, AuthorizedIntent, PublicOutcome, VisibleFact } from "./contracts.js";
import { parseGatewayRequest, validateAuthorization } from "./validation.js";
import { PlayerContextReader } from "./context.js";
import { SimulationGatewayAdapter } from "./engine-adapter.js";

/** Trusted server-side proposal storage, not a player/model input. */
export interface ProposalStore {
  load(scope:TimelineRef,proposalId:string):Promise<GatewayProposal|null>;
  /** A durable store may supply the independently recorded trusted approval. */
  loadApproval?(scope:TimelineRef,proposalId:string,playerId:string):Promise<PlayerApproval|null>;
  loadOrigin?(scope:TimelineRef,proposalId:string,playerId:string):Promise<ProposalOrigin|null>;
}
const source={sourceId:"gateway-command-v1",locator:"engine:gateway-command-v1"};
function failure(code:GatewayFailure["code"],message:string):GatewayFailure{return {status:"rejected",code,message};}
const storageFailure=()=>failure("storage_failure","The campaign could not be safely saved or retrieved.");
const conflict=()=>failure("command_conflict","This command ID belongs to a different execution.");
const stale=()=>failure("revision_conflict","Campaign state has changed; refresh before proposing an action.");
function fingerprint(a:AuthorizedIntent):string {
  return createHash("sha256").update(JSON.stringify([a.campaignId,a.timelineId,a.commandId,a.proposalId,a.expectedRevision,a.playerId,a.intent])).digest("hex");
}
function isRecord(v:unknown):v is Record<string,unknown>{return typeof v==="object"&&v!==null&&!Array.isArray(v);}
function parseOutcome(v:unknown):PublicOutcome {
  if(!isRecord(v)||!["succeeded","failed","blocked","interrupted","cancelled"].includes(String(v.status))||
    typeof v.elapsedSeconds!=="number"||!Number.isSafeInteger(v.elapsedSeconds)||v.elapsedSeconds<0||!Array.isArray(v.facts))throw new Error("Invalid outcome");
  const facts:VisibleFact[]=v.facts.map((f:unknown)=>{
    if(!isRecord(f)||typeof f.text!=="string")throw new Error("Invalid fact");
    const fact:VisibleFact={text:f.text};
    for(const key of ["factId","topic","subjectId","provenance"] as const)if(f[key]!==undefined){
      if(typeof f[key]!=="string")throw new Error("Invalid fact");
      Object.assign(fact,{[key]:f[key]});
    }
    if(f.learnedAt!==undefined){
      if(typeof f.learnedAt!=="number"||!Number.isSafeInteger(f.learnedAt)||f.learnedAt<0)throw new Error("Invalid fact time");
      Object.assign(fact,{learnedAt:f.learnedAt});
    }
    return fact;
  });
  const outcome:PublicOutcome={status:v.status as PublicOutcome["status"],elapsedSeconds:v.elapsedSeconds,facts};
  if(v.pendingDecision!==undefined){
    const d=v.pendingDecision;
    if(!isRecord(d)||typeof d.id!=="string"||typeof d.description!=="string")throw new Error("Invalid decision");
    Object.assign(outcome,{pendingDecision:{id:d.id,description:d.description}});
  }
  return outcome;
}
function replay(receipt:CommandReceipt,a:AuthorizedIntent,digest:string):GatewayExecutionResult {
  const commands=receipt.records.filter(r=>r.kind==="command"&&r.correlationId===a.commandId);
  const outcomes=receipt.records.filter(r=>r.kind==="outcome"&&r.correlationId===a.commandId);
  if(commands.length!==1||commands[0]!.actorId!==a.playerId)return conflict();
  const command:unknown=JSON.parse(commands[0]!.payloadJson);
  if(!isRecord(command)||command.type!=="gateway-command-v1"||command.fingerprint!==digest)return conflict();
  if(outcomes.length!==1||outcomes[0]!.actorId!==a.playerId||
     receipt.checkpoint.revision!==a.expectedRevision+1||receipt.checkpoint.campaignId!==a.campaignId||
     receipt.checkpoint.timelineId!==a.timelineId)return storageFailure();
  const outcome:unknown=JSON.parse(outcomes[0]!.payloadJson);
  if(!isRecord(outcome)||outcome.type!=="gateway-outcome-v1"||outcome.fingerprint!==digest)return storageFailure();
  return {status:"already_committed",commandId:a.commandId,revision:receipt.checkpoint.revision,outcome:parseOutcome(outcome.outcome)};
}

/** Executes only a trusted, approved intent. Detached engine state is published
 * exclusively by the repository's atomic commit. */
export class TransactionalGateway implements GatewayService {
  private readonly reader:PlayerContextReader;
  private readonly engine=new SimulationGatewayAdapter();
  constructor(private readonly repository:Pick<CampaignRepository,"load"|"loadCommand"|"commit">,private readonly proposals:ProposalStore){
    this.reader=new PlayerContextReader(repository);
  }
  assemble(request:ContextAssemblyRequest,context:TrustedPlayerContext){return this.reader.assemble(request,context);}
  query(request:GatewayQuery,context:TrustedPlayerContext){return this.reader.query(request,context);}
  validate(request:GatewayExecute,proposal:GatewayProposal,context:TrustedPlayerContext){return validateAuthorization(request,proposal,context);}
  async execute(input:GatewayExecute,context:TrustedPlayerContext):Promise<GatewayExecutionResult>{
    const parsed=parseGatewayRequest(input);
    if(parsed.status!=="parsed")return parsed;
    if(parsed.request.kind!=="execute")return failure("malformed","Expected execution request.");
    const request=parsed.request;
    if(request.campaignId!==context.campaignId||request.timelineId!==context.timelineId)
      return failure("scope_mismatch","Request is not in this campaign timeline.");
    const scope={campaignId:request.campaignId,timelineId:request.timelineId};
    try{
      const proposal=await this.proposals.load(scope,request.proposalId);
      if(!proposal)return failure("not_found","No matching proposal is available.");
      // A retry must still match its original trusted approval. Relax only the
      // revision gate for receipt lookup; never for fresh engine execution.
      const approval=this.proposals.loadApproval?await this.proposals.loadApproval(scope,request.proposalId,context.playerId):context.approval;
      if(!approval)return failure("approval_required","A player decision is required.");
      if(this.proposals.loadApproval&&context.approval){
        const supplied=this.validate(request,proposal,{...context,currentRevision:request.expectedRevision});
        if(supplied.status==="rejected")return supplied;
      }
      const auth=this.validate(request,proposal,{...context,approval,currentRevision:request.expectedRevision});
      if(auth.status==="rejected")return auth;
      const a=auth.authorized,digest=fingerprint(a);
      const receipt=await this.repository.loadCommand(scope,a.commandId);
      if(receipt)return replay(receipt,a,digest);
      if(context.currentRevision!==a.expectedRevision)return stale();
      const checkpoint=await this.repository.load(scope);
      if(!checkpoint)return failure("not_found","Campaign timeline is unavailable.");
      if(checkpoint.revision!==a.expectedRevision)return stale();
      const origin=await this.proposals.loadOrigin?.(scope,a.proposalId,a.playerId);
      const result=this.engine.resolve(a,checkpoint);
      if(result.status==="rejected")return result;
      const outcome=parseOutcome(result.outcome);
      const common={sourceId:source.sourceId,correlationId:a.commandId,actorId:a.playerId};
      const records:HistoryDraft[]=[
        {...common,kind:"command",simulationTime:checkpoint.snapshot.simulationTime,payloadJson:JSON.stringify({type:"gateway-command-v1",fingerprint:digest,intent:a.intent,proposalId:a.proposalId,expectedRevision:a.expectedRevision,proposal:{version:proposal.version,kind:"propose",campaignId:a.campaignId,timelineId:a.timelineId,proposalId:a.proposalId,expectedRevision:a.expectedRevision,intent:a.intent},reasoningPlan:reasoningPlan(a.intent),...(origin&&{origin})})},
        ...result.history,
        {...common,kind:"outcome",simulationTime:result.snapshot.simulationTime,payloadJson:JSON.stringify({type:"gateway-outcome-v1",fingerprint:digest,outcome})}
      ];
      const commit=await this.repository.commit({...scope,expectedRevision:a.expectedRevision,commandId:a.commandId,snapshot:result.snapshot,history:records,sources:[source,...result.sources]});
      if(commit.status==="committed")return {status:"committed",commandId:a.commandId,revision:commit.checkpoint.revision,outcome};
      const raced=await this.repository.loadCommand(scope,a.commandId);
      if(raced)return replay(raced,a,digest);
      if(commit.status==="revision_conflict")return stale();
      if(commit.status==="command_conflict")return conflict();
      return storageFailure();
    }catch{return storageFailure();}
  }
}
