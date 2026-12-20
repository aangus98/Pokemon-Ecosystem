import { createHash,randomBytes,timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage,Server,ServerResponse } from "node:http";
import { TextDecoder } from "node:util";
import type { CorrectionApproval } from "../corrections.js";
import type { ContextQuery,GatewayProposal,PlayerIntent } from "../gateway/contracts.js";
import { parsePlayerIntent } from "../gateway/validation.js";
import { GatewayClientError } from "./gateway-client.js";
import type { ModelGatewayClient,PlayerApprovalClient } from "./gateway-client.js";

/** Static files of the graphical client. They hold no campaign data and no rules:
 * every choice, outcome and fact comes from the gateway at run time. */
const ASSETS:Record<string,{file:string;type:string}>={
  "/":{file:"index.html",type:"text/html; charset=utf-8"},
  "/app.js":{file:"app.js",type:"text/javascript; charset=utf-8"},
  "/app.css":{file:"app.css",type:"text/css; charset=utf-8"}
};
const QUERY_KINDS=new Set(["status","choices","known_entity","knowledge","known_history","dashboard"]);
const MAX_BODY=16384;
const SECURITY_HEADERS={
  "Content-Security-Policy":"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options":"nosniff",
  "X-Frame-Options":"DENY",
  "Referrer-Policy":"no-referrer",
  "Cross-Origin-Opener-Policy":"same-origin",
  "Cross-Origin-Resource-Policy":"same-origin",
  "Cache-Control":"no-store"
};

class HostError extends Error{
  constructor(readonly status:number,readonly code:string,message:string){super(message);}
}
const record=(x:unknown):x is Record<string,unknown>=>typeof x==="object"&&x!==null&&!Array.isArray(x);
/** Digest of exactly what the player is shown before approving. */
export function intentDigest(p:Pick<GatewayProposal,"proposalId"|"expectedRevision"|"intent">):string{
  return createHash("sha256").update(JSON.stringify([p.proposalId,p.expectedRevision,p.intent])).digest("hex");
}
function gatewayStatus(code:string):number{
  if(code==="malformed")return 400;
  if(code==="not_found")return 404;
  if(code==="connection"||code==="invalid_response")return 502;
  if(code==="revision_conflict"||code==="stale"||code==="approval_mismatch"||code==="proposal_mismatch"||code==="command_conflict"||code==="digest_mismatch")return 409;
  return 422;
}

export interface WebClientHostOptions{
  readonly model:ModelGatewayClient;
  readonly player:PlayerApprovalClient;
  /** Per-launch key handed to the browser in the URL fragment; generated when omitted. */
  readonly key?:string;
  /** Directory of the static files; defaults to engine/client/web next to this file. */
  readonly assets?:URL;
}
export interface WebClientHost{
  readonly server:Server;
  readonly key:string;
  /** Opens the client: listen first, then pass the bound port. */
  launchUrl(port:number):string;
}

/** Loopback host for the graphical client. The browser never sees a gateway
 * credential: the host keeps both clients and forwards only bounded, typed
 * requests. Requests need the launch key, the exact loopback Host and, when the
 * browser sends them, a same-origin Origin and Sec-Fetch-Site. */
export function createWebClientHost(options:WebClientHostOptions):WebClientHost{
  const key=options.key??randomBytes(32).toString("base64url");
  if(!/^[A-Za-z0-9_-]{43}$/.test(key))throw new Error("Invalid client key.");
  const expected=Buffer.from(key);
  const assets=options.assets??new URL("./web/",import.meta.url);
  const files=new Map(Object.entries(ASSETS).map(([path,a])=>[path,{type:a.type,body:readFileSync(new URL(a.file,assets))}]));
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
  const text=(v:unknown,max:number,name:string):string=>{
    if(typeof v!=="string"||!v.length||v.length>max)throw new HostError(400,"malformed",`Expected ${name}.`);
    return v;
  };

  const routes:Record<string,(body:Record<string,unknown>)=>Promise<unknown>>={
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

  function respond(res:ServerResponse,status:number,type:string,body:string|Buffer,extra:Record<string,string>={}){
    res.writeHead(status,{...SECURITY_HEADERS,"Content-Type":type,...extra});
    res.end(body);
  }
  const json=(res:ServerResponse,status:number,value:unknown,extra?:Record<string,string>)=>respond(res,status,"application/json; charset=utf-8",JSON.stringify(value),extra);
  async function readJson(req:IncomingMessage):Promise<Record<string,unknown>>{
    if(!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers["content-type"]??""))throw new HostError(415,"unsupported_media_type","Use application/json.");
    if(Number(req.headers["content-length"]??0)>MAX_BODY)throw new HostError(413,"payload_too_large","Request too large.");
    const chunks:Buffer[]=[];let size=0;
    for await(const chunk of req){
      size+=(chunk as Buffer).length;
      if(size>MAX_BODY)throw new HostError(413,"payload_too_large","Request too large.");
      chunks.push(chunk as Buffer);
    }
    let value:unknown;
    try{value=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks)));}
    catch{throw new HostError(400,"malformed","Request must be UTF-8 JSON.");}
    if(!record(value))throw new HostError(400,"malformed","Request must be a JSON object.");
    return value;
  }
  function guard(req:IncomingMessage,port:number,api:boolean){
    const origin=`http://127.0.0.1:${port}`;
    // Exact Host defeats DNS rebinding; Origin and Fetch Metadata refuse other sites.
    if(req.headers.host!==`127.0.0.1:${port}`)throw new HostError(421,"wrong_host","Open the client at its 127.0.0.1 address.");
    if(req.headers.origin!==undefined&&req.headers.origin!==origin)throw new HostError(403,"forbidden","Cross-origin requests are refused.");
    // A typed or bookmarked address is "none"; only the page itself may call the API.
    const site=req.headers["sec-fetch-site"];
    if(site!==undefined&&site!=="same-origin"&&!(site==="none"&&!api))throw new HostError(403,"forbidden","Cross-site requests are refused.");
  }
  function authorised(req:IncomingMessage){
    const supplied=req.headersDistinct["x-client-key"];
    if(supplied?.length!==1)return false;
    const given=Buffer.from(supplied[0]!);
    return given.length===expected.length&&timingSafeEqual(given,expected);
  }

  async function handle(req:IncomingMessage,res:ServerResponse){
    const address=server.address();
    const port=address&&typeof address!=="string"?address.port:0;
    const path=(req.url??"").split("?")[0]!;
    guard(req,port,path.startsWith("/app/"));
    if(!path.startsWith("/app/")){
      const asset=files.get(path);
      if(!asset)return json(res,404,{error:{code:"not_found",message:"Not found."}});
      if(req.method!=="GET"&&req.method!=="HEAD")return json(res,405,{error:{code:"method_not_allowed",message:"Use GET."}},{Allow:"GET, HEAD"});
      return respond(res,200,asset.type,req.method==="HEAD"?"":asset.body);
    }
    if(!authorised(req))return json(res,401,{error:{code:"unauthenticated",message:"Open the client with the link printed when it started."}});
    const route=path.slice(5);
    if(route==="session"){
      if(req.method!=="GET")return json(res,405,{error:{code:"method_not_allowed",message:"Use GET."}},{Allow:"GET"});
      return json(res,200,await session());
    }
    const handler=Object.hasOwn(routes,route)?routes[route]:undefined;
    if(!handler)return json(res,404,{error:{code:"not_found",message:"Not found."}});
    if(req.method!=="POST")return json(res,405,{error:{code:"method_not_allowed",message:"Use POST."}},{Allow:"POST"});
    return json(res,200,await handler(await readJson(req)));
  }

  const server=createServer({maxHeaderSize:8192,requestTimeout:30000,headersTimeout:10000},(req,res)=>{
    void handle(req,res).catch((error:unknown)=>{
      if(res.headersSent){res.destroy();return;}
      if(error instanceof HostError)return json(res,error.status,{error:{code:error.code,message:error.message}});
      if(error instanceof GatewayClientError)return json(res,gatewayStatus(error.code),{error:{code:error.code,message:error.message}});
      json(res,500,{error:{code:"client_failure",message:"The client could not complete the request safely."}});
    });
  });
  return {server,key,launchUrl:port=>`http://127.0.0.1:${port}/#key=${key}`};
}
