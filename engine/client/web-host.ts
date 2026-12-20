import { createHash } from "node:crypto";
import type { CorrectionApproval } from "../corrections.js";
import type { ContextQuery,GatewayProposal,PlayerIntent } from "../gateway/contracts.js";
import { parsePlayerIntent } from "../gateway/validation.js";
import { GatewayClientError } from "./gateway-client.js";
import type { ModelGatewayClient,PlayerApprovalClient } from "./gateway-client.js";
import { HostError,TYPES,createLoopbackHost,record,text } from "./loopback-host.js";
import type { LoopbackHost,Route } from "./loopback-host.js";

/** Static files of the graphical client. They hold no campaign data and no rules:
 * every choice, outcome and fact comes from the gateway at run time. */
const ASSETS={
  "/":{file:"index.html",type:TYPES.html},
  "/app.js":{file:"app.js",type:TYPES.js},
  "/app.css":{file:"app.css",type:TYPES.css}
};
const QUERY_KINDS=new Set(["status","choices","known_entity","knowledge","known_history","dashboard"]);
/** Digest of exactly what the player is shown before approving. */
export function intentDigest(p:Pick<GatewayProposal,"proposalId"|"expectedRevision"|"intent">):string{
  return createHash("sha256").update(JSON.stringify([p.proposalId,p.expectedRevision,p.intent])).digest("hex");
}

export interface WebClientHostOptions{
  readonly model:ModelGatewayClient;
  readonly player:PlayerApprovalClient;
  /** Per-launch key handed to the browser in the URL fragment; generated when omitted. */
  readonly key?:string;
  /** Directory of the static files; defaults to engine/client/web next to this file. */
  readonly assets?:URL;
}
export type WebClientHost=LoopbackHost;

/** Loopback host for the graphical client. The browser never sees a gateway
 * credential: the host keeps both clients and forwards only bounded, typed requests. */
export function createWebClientHost(options:WebClientHostOptions):WebClientHost{
  const {model,player}=options;
  let initial:{campaignId:string;timelineId:string;playerId:string}|undefined;
  async function session(){
    const [m,p]=await Promise.all([model.session(),player.session()]);
    if(m.campaignId!==p.campaignId||m.timelineId!==p.timelineId||m.playerId!==p.playerId)
      throw new GatewayClientError("configuration","The model and player credentials do not match.");
    if(initial&&(initial.campaignId!==m.campaignId||initial.timelineId!==m.timelineId||initial.playerId!==m.playerId))
      throw new GatewayClientError("configuration","The connected campaign changed; restart the client.");
    initial??={campaignId:m.campaignId,timelineId:m.timelineId,playerId:m.playerId};
    return {campaignId:m.campaignId,timelineId:m.timelineId,playerId:m.playerId,revision:m.revision};
  }
  async function review(proposalId:string){
    const r=await player.review(proposalId);
    const p=r.proposal;
    return {proposalId:p.proposalId,expectedRevision:p.expectedRevision,intent:p.intent,approved:r.approved,
      currentRevision:r.currentRevision,stale:!r.approved&&r.currentRevision!==p.expectedRevision,digest:intentDigest(p)};
  }
  const routes:Record<string,Route>={
    async view(body){
      const query=body.query;
      if(!record(query)||typeof query.kind!=="string"||!QUERY_KINDS.has(query.kind))throw new HostError(400,"malformed","Unknown view.");
      const r=await model.query(query as unknown as ContextQuery);
      return {revision:r.revision,view:r.view};
    },
    async propose(body){
      const revision=body.expectedRevision;
      if(typeof revision!=="number"||!Number.isSafeInteger(revision)||revision<0)throw new HostError(400,"malformed","Expected the revision the choice was shown at.");
      // The gateway client parses the intent; the host adds no rules of its own.
      let intent:PlayerIntent;
      try{intent=parsePlayerIntent(body.intent);}
      catch{throw new HostError(400,"malformed","That action is not a supported intent.");}
      const p=await model.register(intent,revision);
      return review(p.proposalId);
    },
    async review(body){return review(text(body.proposalId,200,"a proposal ID"));},
    async decide(body){
      const proposalId=text(body.proposalId,200,"a proposal ID"),digest=text(body.digest,64,"the reviewed intent digest");
      const r=await player.review(proposalId);
      if(intentDigest(r.proposal)!==digest)throw new HostError(409,"digest_mismatch","The proposal differs from the one you reviewed; review it again.");
      if(!r.approved){
        if(r.currentRevision!==r.proposal.expectedRevision)throw new HostError(409,"stale","The campaign has moved on since this proposal; refresh and choose again.");
        await player.approve(r.proposal);
      }
      const result=await model.execute(r.proposal.proposalId,r.proposal.expectedRevision);
      return {status:result.status,revision:result.revision,commandId:result.commandId,outcome:result.outcome};
    },
    async "correction/preview"(body){
      const s=await session();
      const preview=await player.previewCorrection(text(body.entityId,200,"an entity ID"),text(body.newName,200,"a new name"),text(body.reason,1000,"a reason"),s.revision);
      return {approval:{...preview.proposal,approvalDigest:preview.approvalDigest},before:preview.before,after:preview.after,impact:preview.impact};
    },
    async "correction/apply"(body){
      if(!record(body.approval))throw new HostError(400,"malformed","Expected the reviewed correction.");
      return player.applyCorrection(body.approval as unknown as CorrectionApproval);
    }
  };

  return createLoopbackHost({assets:ASSETS,directory:options.assets??new URL("./web/",import.meta.url),session,routes,...(options.key&&{key:options.key})});
}
