import type { AssembledPlayerContext, ContextAssemblyRequest, ContextAssemblyResult, GatewayFailure, GatewayProposal, TrustedPlayerContext } from "./contracts.js";
import { parseGatewayRequest } from "./validation.js";

/** Provider receives the player-safe packet only; no trusted identity/approval,
 * raw snapshot, credentials, admin access or direct callback to the engine. */
export interface ProposalReasoner {
  propose(packet:AssembledPlayerContext,focus:ContextAssemblyRequest):Promise<unknown>;
}
export type ReasoningResult=GatewayFailure|
  {readonly status:"engine_only";readonly context:AssembledPlayerContext}|
  {readonly status:"proposed";readonly context:AssembledPlayerContext;readonly proposal:GatewayProposal};
interface Assembler {
  assemble(request:ContextAssemblyRequest,context:TrustedPlayerContext):Promise<ContextAssemblyResult>;
}
/** One request, one bounded optional reasoning call. No retries, no execution,
 * no implicit approval. Caller must rate-limit distinct requests at the service. */
export class ReasoningCoordinator {
  constructor(private readonly assembler:Assembler){}
  async propose(input:unknown,context:TrustedPlayerContext,provider:ProposalReasoner):Promise<ReasoningResult>{
    const parsed=parseGatewayRequest(input);
    if(parsed.status!=="parsed"||parsed.request.kind!=="assemble")return {status:"rejected",code:"malformed",message:"Invalid context assembly request."};
    const request=parsed.request;
    const packet=await this.assembler.assemble(request,context);
    if(packet.status==="rejected")return packet;
    if(packet.plan.maxModelCalls===0)return {status:"engine_only",context:packet};
    try{
      // Pass a detached copy so provider code cannot mutate our authoritative packet.
      const candidate=parseGatewayRequest(await provider.propose(structuredClone(packet),structuredClone(request)));
      if(candidate.status!=="parsed"||candidate.request.kind!=="propose")
        return {status:"rejected",code:"malformed",message:"Reasoner did not return a supported proposal."};
      const proposal=candidate.request;
      if(proposal.campaignId!==request.campaignId||proposal.timelineId!==request.timelineId)
        return {status:"rejected",code:"scope_mismatch",message:"Reasoner proposal is outside this timeline."};
      if(proposal.expectedRevision!==packet.revision)return {status:"rejected",code:"revision_conflict",message:"Reasoner proposal is not based on the assembled revision."};
      if(request.intent&&proposal.intent.kind!==request.intent.kind)return {status:"rejected",code:"proposal_mismatch",message:"Reasoner proposed a different action type."};
      return {status:"proposed",context:packet,proposal};
    }catch{return {status:"rejected",code:"unsupported",message:"Optional reasoning could not produce a proposal."};}
  }
}
