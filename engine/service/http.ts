import { prepareCorrection,CorrectionError } from "../corrections.js";
import type { CorrectionApproval,CorrectionAuthority } from "../corrections.js";
import type { CommitResult } from "../../saves/persistence/contracts.js";
import { createServer } from "node:http";
import type { IncomingMessage,ServerResponse,Server } from "node:http";
import { randomUUID } from "node:crypto";
import { TextDecoder } from "node:util";
import type { CampaignRepository,TimelineRef } from "../../saves/persistence/contracts.js";
import type { SqliteProposalStore } from "../../saves/persistence/sqlite-proposals.js";
import type { TrustedPlayerContext,GatewayFailure } from "../gateway/contracts.js";
import { TransactionalGateway } from "../gateway/executor.js";
import type { AdminInspector } from "../gateway/admin-inspection.js";
import { parseTransportRequest } from "./requests.js";
import type { AdminPermission,Principal,TokenAuthenticator } from "./auth.js";
import type { AdminTools } from "../gateway/admin-tools.js";
import type { SqliteAdminAuditLog } from "../../saves/persistence/sqlite-admin-audit.js";
import { ServiceMetrics } from "./metrics.js";

const paths={query:"query",assemble:"assemble",propose:"propose",execute:"execute",review:"review",approve:"approve","correction/preview":"correction_preview","correction/apply":"correction_apply","admin/checkpoint":"admin_checkpoint","admin/history":"admin_history",
  "admin/summary":"admin_summary","admin/places":"admin_places","admin/diagnostics":"admin_diagnostics",
  "admin/correction/preview":"admin_correction_preview","admin/correction/apply":"admin_correction_apply","admin/audit":"admin_audit","admin/metrics":"admin_metrics"} as const;
type AdminKind=Extract<typeof paths[keyof typeof paths],`admin_${string}`>;
/** Which permission each administrator operation needs (any one listed). */
const ADMIN_NEEDS:Record<AdminKind,readonly AdminPermission[]>={
  admin_checkpoint:["inspect"],admin_history:["inspect"],admin_places:["inspect","correct"],
  admin_summary:["diagnose"],admin_diagnostics:["diagnose"],admin_metrics:["diagnose"],
  admin_correction_preview:["correct"],admin_correction_apply:["correct"],admin_audit:["audit"]
};
const errors={malformed:400,scope_mismatch:403,revision_conflict:409,approval_required:409,approval_mismatch:409,proposal_mismatch:409,player_unavailable:403,infeasible:422,unsupported:422,not_found:404,command_conflict:409,storage_failure:503} satisfies Record<GatewayFailure["code"],number>;
const fail=(code:string,message:string)=>({status:"rejected",code,message});
const same=(a:TimelineRef,b:TimelineRef)=>a.campaignId===b.campaignId&&a.timelineId===b.timelineId;
const MAX_BODY=65536;
class TransportError extends Error{
  constructor(readonly status:number,readonly code:string,message:string){super(message);}
}
async function jsonBody(req:IncomingMessage):Promise<unknown>{
  if(!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers["content-type"]??""))throw new TransportError(415,"unsupported_media_type","Use application/json.");
  if(req.headers["content-encoding"]&&req.headers["content-encoding"]!=="identity")throw new TransportError(415,"unsupported_media_type","Compressed requests are not supported.");
  if(req.headers["content-length"]&&Number(req.headers["content-length"])>MAX_BODY)throw new TransportError(413,"payload_too_large","Request exceeds the byte limit.");
  const chunks:Buffer[]=[];let size=0;
  for await(const chunk of req.iterator({destroyOnReturn:false})){
    const buffer=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
    size+=buffer.length;
    if(size>MAX_BODY){req.pause();throw new TransportError(413,"payload_too_large","Request exceeds the byte limit.");}
    chunks.push(buffer);
  }
  try{return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks)));}
  catch{throw new TransportError(400,"malformed","Request must be valid UTF-8 JSON.");}
}
function send(res:ServerResponse,id:string,status:number,result:unknown){
  res.writeHead(status,{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff","X-Request-Id":id});
  res.end(JSON.stringify({version:1,requestId:id,result}));
}
function finish(res:ServerResponse,id:string,result:{status:string;code?:string}){
  const status=result.status==="rejected"?(errors[result.code as GatewayFailure["code"]]??500):200;
  send(res,id,status,result);
}
interface ServiceOptions{
  readonly repository:Pick<CampaignRepository,"load"|"loadCommand"|"commit">&{commitCorrection?(approval:CorrectionApproval,authority:CorrectionAuthority):Promise<CommitResult>};
  readonly proposals:SqliteProposalStore;
  readonly auth:TokenAuthenticator;
  readonly inspector?:AdminInspector;
  /** Administrator tools and their append-only audit log (II.11.3). Both are needed for the tools beyond inspection. */
  readonly admin?:AdminTools;
  readonly adminAudit?:SqliteAdminAuditLog;
  readonly requestsPerMinute?:number;
  /** Monitoring (II.11.4): request counts and timings, and the database's size on disk. */
  readonly metrics?:ServiceMetrics;
  readonly databaseBytes?:()=>number;
}
/** Local bounded transport. Authentication is server-side, before parsing any
 * body, and all endpoint authorization is checked even if IDs are guessed. */
export function createGatewayServer(options:ServiceOptions):Server{
  const gateway=new TransactionalGateway(options.repository,options.proposals);
  const quota=options.requestsPerMinute??120;
  if(!Number.isSafeInteger(quota)||quota<1||quota>10000)throw new Error("Invalid request limit.");
  const counts=new Map<string,{resetAt:number;count:number}>();
  const metrics=options.metrics??new ServiceMetrics();
  async function playerContext(p:Exclude<Principal,{role:"admin"}>):Promise<TrustedPlayerContext|undefined>{
    const head=await options.repository.load({campaignId:p.campaignId,timelineId:p.timelineId});
    if(!head||!same(head,p))return undefined;
    const snapshot=JSON.parse(head.snapshot.json);
    if(snapshot.playerId!==p.playerId||!snapshot.entities.some((e:{id:string;type:string;status:string})=>e.id===p.playerId&&e.type==="human"&&e.status==="active"))return undefined;
    return {campaignId:p.campaignId,timelineId:p.timelineId,playerId:p.playerId,currentRevision:head.revision,playerAvailable:true};
  }
  /** Every administrator request is checked against its permissions and
   * written to the audit log, refused or not. Nothing here touches a player view. */
  async function administer(req:IncomingMessage,res:ServerResponse,id:string,principal:Extract<Principal,{role:"admin"}>,kind:AdminKind){
    const audit=(outcome:string,revision:number|null=null,detail:Record<string,unknown>={})=>options.adminAudit?.record({
      campaignId:principal.campaignId,timelineId:principal.timelineId,principalId:principal.principalId,
      at:new Date().toISOString(),operation:kind,outcome,revision,detail:JSON.stringify(detail)});
    if(!ADMIN_NEEDS[kind].some(p=>principal.permissions.includes(p))){
      audit("forbidden");res.setHeader("Connection","close");
      return send(res,id,403,fail("forbidden","This administrator is not permitted that operation."));
    }
    let request;
    try{request=parseTransportRequest(await jsonBody(req));}
    catch(error){audit("malformed");throw error;}
    if(!request||request.kind!==kind){audit("malformed");return send(res,id,400,fail("malformed","Request does not match the endpoint contract."));}
    if(!same(request,principal)){audit("scope_mismatch");return send(res,id,403,fail("scope_mismatch","Request is outside the authorized timeline."));}
    const scope={campaignId:principal.campaignId,timelineId:principal.timelineId};
    const authority={...scope,role:"admin" as const,principalId:principal.principalId};
    const inspection=kind==="admin_checkpoint"||kind==="admin_history";
    if(inspection?!options.inspector:(!options.admin||!options.adminAudit)){
      audit("disabled");return send(res,id,404,fail("not_found","That administrator tool is disabled."));
    }
    const context={...scope,adminId:principal.principalId,canInspect:true as const};
    let result:{status:string;code?:string;revision?:number};let detail:Record<string,unknown>={};
    switch(request.kind){
      case "admin_checkpoint":{
        detail={revision:request.revision??"head"};
        const r=await options.inspector!.checkpoint(request,context);
        result=r.status==="available"?{...r,revision:r.checkpoint.revision}:r;break;
      }
      case "admin_history":
        detail={kind:request.query.kind,topic:request.query.topic,entityId:request.query.entityId};
        result=options.inspector!.inspectHistory(request.query,context);break;
      case "admin_summary":result=await options.admin!.summary(scope);break;
      case "admin_metrics":{
        const head=await options.repository.load(scope);
        let bytes:number|null=null;
        try{bytes=options.databaseBytes?.()??null;}catch{bytes=null;}
        result={status:"available",...metrics.snapshot(),databaseBytes:bytes,campaign:head?{revision:head.revision,simulationTime:head.snapshot.simulationTime}:null} as typeof result;
        break;
      }
      case "admin_places":detail={match:request.match};result=await options.admin!.places(scope,request.match);break;
      case "admin_diagnostics":{
        detail={maxRevisions:request.maxRevisions};
        const r=await options.admin!.diagnostics(scope,request.maxRevisions);
        result=r.status==="available"?{...r,revision:r.timeline.headRevision??undefined}:r;break;
      }
      case "admin_correction_preview":
        detail={entityId:request.proposal.entityId,newName:request.proposal.newName,proposalId:request.proposal.proposalId};
        result={...await options.admin!.previewCorrection(request.proposal,authority),revision:request.proposal.expectedRevision};break;
      case "admin_correction_apply":
        detail={entityId:request.approval.entityId,newName:request.approval.newName,proposalId:request.approval.proposalId};
        result=await options.admin!.applyCorrection(request.approval,authority);break;
      case "admin_audit":
        detail={after:request.after,limit:request.limit};
        try{result={status:"available",...options.adminAudit!.list(scope,{...(request.after!==undefined&&{after:request.after}),...(request.limit!==undefined&&{limit:request.limit})})};}
        catch{result=fail("malformed","Invalid audit page.");}
        break;
      default:audit("forbidden");return send(res,id,403,fail("forbidden","Admin credentials cannot play the campaign."));
    }
    audit(result.status==="rejected"?result.code??"rejected":result.status,typeof result.revision==="number"?result.revision:null,detail);
    return finish(res,id,result);
  }
  async function dispatch(req:IncomingMessage,res:ServerResponse,id:string){
    const principal=req.headersDistinct.authorization?.length===1?options.auth.authenticate(req.headers.authorization):null;
    if(!principal){res.setHeader("WWW-Authenticate","Bearer");res.setHeader("Connection","close");return send(res,id,401,fail("unauthenticated","Valid service credentials are required."));}
    const now=performance.now();
    const entry=counts.get(principal.principalId);
    const active=entry&&entry.resetAt>now?entry:{resetAt:now+60000,count:0};
    active.count++;counts.set(principal.principalId,active);
    if(active.count>quota){res.setHeader("Retry-After",String(Math.ceil((active.resetAt-now)/1000)));res.setHeader("Connection","close");return send(res,id,429,fail("rate_limited","Request limit reached; retry later."));}
    // No CORS exposure or cookie-based authentication. Remote transport is a later deployment concern.
    if(req.headers.origin!==undefined){res.setHeader("Connection","close");return send(res,id,403,fail("forbidden","Cross-origin browser requests are not enabled."));}
    if(req.url==="/v1/health"){
      // Liveness for monitors: any valid credential, and nothing beyond whether its own campaign can be read.
      if(req.method!=="GET"){res.setHeader("Allow","GET");return send(res,id,405,fail("method_not_allowed","Use GET."));}
      if(req.headers["transfer-encoding"]||Number(req.headers["content-length"]??0)!==0){res.setHeader("Connection","close");return send(res,id,400,fail("malformed","GET health does not accept a body."));}
      let readable=false;
      try{readable=(await options.repository.load({campaignId:principal.campaignId,timelineId:principal.timelineId}))!==null;}catch{readable=false;}
      return readable?send(res,id,200,{status:"ok",database:"ok"}):send(res,id,503,{status:"degraded",database:"unavailable"});
    }
    if(req.url==="/v1/session"){
      if(req.method!=="GET"){res.setHeader("Allow","GET");return send(res,id,405,fail("method_not_allowed","Use GET."));}
      if(req.headers["transfer-encoding"]||Number(req.headers["content-length"]??0)!==0){res.setHeader("Connection","close");return send(res,id,400,fail("malformed","GET session does not accept a body."));}
      if(principal.role==="admin")return send(res,id,200,{status:"available",role:principal.role,campaignId:principal.campaignId,timelineId:principal.timelineId,permissions:principal.permissions});
      const context=await playerContext(principal);
      return context?send(res,id,200,{status:"available",role:principal.role,campaignId:context.campaignId,timelineId:context.timelineId,playerId:context.playerId,revision:context.currentRevision}):send(res,id,403,fail("player_unavailable","Player context is unavailable."));
    }
    const path=req.url?.startsWith("/v1/")?req.url.slice(4):"";
    if(!Object.hasOwn(paths,path)){res.setHeader("Connection","close");return send(res,id,404,fail("not_found","Service endpoint not found."));}
    const kind=paths[path as keyof typeof paths];
    if(req.method!=="POST"){res.setHeader("Allow","POST");return send(res,id,405,fail("method_not_allowed","Use POST."));}
    const admin=kind.startsWith("admin_");
    if((admin&&principal.role!=="admin")||(!admin&&principal.role==="admin")||
      ((kind==="approve"||kind==="review"||kind==="correction_preview"||kind==="correction_apply")&&principal.role!=="player")){
      res.setHeader("Connection","close");return send(res,id,403,fail("forbidden","This credential cannot access that operation."));
    }
    if(principal.role==="admin")return administer(req,res,id,principal,kind as AdminKind);
    const request=parseTransportRequest(await jsonBody(req));
    if(!request||request.kind!==kind)return send(res,id,400,fail("malformed","Request does not match the endpoint contract."));
    if(!same(request,principal))return send(res,id,403,fail("scope_mismatch","Request is outside the authorized timeline."));
    const context=await playerContext(principal);
    if(!context)return send(res,id,403,fail("player_unavailable","Player context is unavailable."));
    switch(request.kind){
      case "correction_preview":
      case "correction_apply":{
        if(principal.role!=="player"||!options.repository.commitCorrection)return send(res,id,403,fail("forbidden","Correction authority is unavailable."));
        const authority:CorrectionAuthority={campaignId:context.campaignId,timelineId:context.timelineId,playerId:context.playerId,principalId:principal.principalId,role:"player"};
        const proposal=request.kind==="correction_preview"?request.proposal:request.approval;
        try{
          if(request.kind==="correction_preview"&&proposal.expectedRevision!==context.currentRevision)
            return finish(res,id,fail("revision_conflict","Campaign state has changed; request a fresh correction preview."));
          const checkpoint=await options.repository.load(proposal,proposal.expectedRevision);
          if(!checkpoint)return finish(res,id,fail("not_found","Correction checkpoint is unavailable."));
          const {preview,commit}=prepareCorrection(checkpoint,request.kind==="correction_preview"?request.proposal:(()=>{const {approvalDigest,...p}=request.approval;return p;})(),authority);
          if(request.kind==="correction_preview")return finish(res,id,preview);
          const result=await options.repository.commitCorrection(request.approval,authority);
          if(result.status==="committed"||result.status==="already_committed")return send(res,id,200,{status:result.status,revision:result.checkpoint.revision,proposalId:proposal.proposalId,commandId:commit.commandId,before:preview.before,after:preview.after});
          return finish(res,id,fail(result.status,result.status==="revision_conflict"?"Campaign state has changed; request a fresh correction preview.":"Correction could not be committed."));
        }catch(error){
          if(error instanceof CorrectionError)return finish(res,id,fail(error.code,error.message));
          throw error;
        }
      }
      case "query":return finish(res,id,await gateway.query(request,context));
      case "assemble":return finish(res,id,await gateway.assemble(request,context));
      case "propose":return finish(res,id,await options.proposals.register(request,context));
      case "execute":{
        if(!await options.proposals.loadForPlayer(request,request.proposalId,context.playerId))return send(res,id,404,fail("not_found","No matching proposal is available."));
        return finish(res,id,await gateway.execute(request,context));
      }
      case "review":{
        const proposal=await options.proposals.loadForPlayer(request,request.proposalId,context.playerId);
        if(!proposal)return send(res,id,404,fail("not_found","No matching proposal is available."));
        const approved=await options.proposals.loadApproval(request,request.proposalId,context.playerId);
        return send(res,id,200,{status:"available",proposal,approved:approved!==null,currentRevision:context.currentRevision});
      }
      case "approve":{
        // Only the independent player-role request can create trusted consent.
        // Exact words and intent are submitted explicitly, never inferred from stored proposal.
        const p=request.proposal;
        return finish(res,id,await options.proposals.recordApproval(p,p.proposalId,{...context,approval:{campaignId:p.campaignId,timelineId:p.timelineId,playerId:context.playerId,proposalId:p.proposalId,expectedRevision:p.expectedRevision,intent:p.intent}}));
      }
      default:return send(res,id,403,fail("forbidden","Operation is not available to this credential."));
    }
  }
  return createServer({maxHeaderSize:8192,requestTimeout:15000,headersTimeout:10000,keepAliveTimeout:5000},(req,res)=>{
    const started=performance.now(),route=req.url?.startsWith("/v1/")?req.url.slice(4):"";
    res.once("finish",()=>metrics.observe(Object.hasOwn(paths,route)?paths[route as keyof typeof paths]:route==="session"||route==="health"?route:"unknown",res.statusCode,performance.now()-started));
    const supplied=req.headers["x-request-id"];
    const id=typeof supplied==="string"&&/^[A-Za-z0-9_-]{1,80}$/.test(supplied)?supplied:randomUUID();
    void dispatch(req,res,id).catch((error:unknown)=>{
      if(res.headersSent){res.destroy();return;}
      res.setHeader("Connection","close");
      if(error instanceof TransportError)send(res,id,error.status,fail(error.code,error.message));
      else send(res,id,503,fail("storage_failure","The service could not safely complete the request."));
    });
  });
}
