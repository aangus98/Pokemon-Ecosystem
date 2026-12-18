import { createHash } from "node:crypto";
import type { CampaignRepository,TimelineRef } from "../../saves/persistence/contracts.js";
import { inspectSnapshot } from "../../saves/persistence/contracts.js";
import type { WorldSnapshot } from "../../saves/worldstate.js";
import { SimulationCoordinator } from "../simulation.js";
import { parseCausalProposal } from "../causal-events.js";

const source={sourceId:"causal-proposal-v1",locator:"engine:causal-proposal-v1"};
type Repository=Pick<CampaignRepository,"load"|"loadCommand"|"commit">;
export type CausalCommitResult=
  | {status:"committed"|"already_committed";revision:number;eventId:string}
  | {status:"rejected";code:"malformed"|"infeasible"|"revision_conflict"|"command_conflict"|"not_found"|"storage_failure"};
/** Trusted world-host capability, bound to one timeline at construction.
 * Deliberately not exposed through the player/model or read-only admin HTTP API.
 * Candidate content is still untrusted and must pass the engine's causal rules.
 */
export class CausalProposalCoordinator {
  constructor(private readonly repository:Repository,private readonly scope:TimelineRef){}
  async commit(input:unknown):Promise<CausalCommitResult>{
    const reject=(code:Extract<CausalCommitResult,{status:"rejected"}>["code"]):CausalCommitResult=>({status:"rejected",code});
    if(!input||typeof input!=="object"||Array.isArray(input))return reject("malformed");
    const v=input as Record<string,unknown>;
    if(Object.keys(v).length!==3||typeof v.proposalId!=="string"||!v.proposalId.trim()||v.proposalId.length>256||v.proposalId.includes("\0")||
      typeof v.expectedRevision!=="number"||!Number.isSafeInteger(v.expectedRevision)||v.expectedRevision<0)return reject("malformed");
    const proposal=parseCausalProposal(v.proposal);
    if(!proposal)return reject("malformed");
    const expectedRevision=v.expectedRevision,proposalId=v.proposalId;
    const hash=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
    const commandId="causal-"+hash([this.scope.campaignId,this.scope.timelineId,proposalId]);
    const fingerprint=hash([this.scope.campaignId,this.scope.timelineId,proposalId,expectedRevision,proposal]);
    try{
      const prior=await this.repository.loadCommand(this.scope,commandId);
      if(prior){
        const record=prior.records.find(r=>r.kind==="outcome"&&r.correlationId===commandId);
        if(!record)return reject("command_conflict");
        const saved=JSON.parse(record.payloadJson);
        if(saved.type!=="causal-outcome-v1"||saved.fingerprint!==fingerprint||typeof saved.eventId!=="string")return reject("command_conflict");
        return {status:"already_committed",revision:prior.checkpoint.revision,eventId:saved.eventId};
      }
      const checkpoint=await this.repository.load(this.scope);
      if(!checkpoint)return reject("not_found");
      if(checkpoint.revision!==expectedRevision)return reject("revision_conflict");
      const raw=JSON.parse(checkpoint.snapshot.json) as WorldSnapshot;
      const w=SimulationCoordinator.fromSnapshot(raw).world;
      if(!w.causalEvents.validate(proposal))return reject("infeasible");
      const event=w.causalEvents.schedule(proposal);
      // Scheduling changes only the event queue. Preserve every other field,
      // including opaque scenario extensions and exact legacy representation.
      const snapshot=inspectSnapshot(JSON.stringify({...raw,events:w.events.exportSnapshot()}));
      const common={sourceId:source.sourceId,correlationId:commandId,simulationTime:w.getTime()};
      const outcome={type:"causal-outcome-v1",fingerprint,eventId:event.id};
      const result=await this.repository.commit({...this.scope,expectedRevision,commandId,snapshot,sources:[source],history:[
        {...common,kind:"command",topic:"causal-proposal",payloadJson:JSON.stringify({type:"causal-proposal-v1",fingerprint,proposalId,expectedRevision,proposal})},
        {...common,kind:"outcome",topic:"causal-proposal",eventId:event.id,entityIds:[...new Set(event.entityIds)],payloadJson:JSON.stringify(outcome)}
      ]});
      if(result.status==="committed"||result.status==="already_committed")return {status:result.status,revision:result.checkpoint.revision,eventId:event.id};
      return reject(result.status);
    }catch{return reject("storage_failure");}
  }
}
