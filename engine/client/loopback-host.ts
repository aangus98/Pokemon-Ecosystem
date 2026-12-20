import { randomBytes,timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage,Server,ServerResponse } from "node:http";
import { TextDecoder } from "node:util";
import { GatewayClientError } from "./gateway-client.js";

/** Shared loopback host for the browser interfaces (player client II.11.1,
 * admin console II.11.3). The page holds no credential; the host keeps its
 * gateway client and forwards only the typed routes it is given. */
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
export const TYPES={html:"text/html; charset=utf-8",js:"text/javascript; charset=utf-8",css:"text/css; charset=utf-8"} as const;

export class HostError extends Error{
  constructor(readonly status:number,readonly code:string,message:string){super(message);}
}
export const record=(x:unknown):x is Record<string,unknown>=>typeof x==="object"&&x!==null&&!Array.isArray(x);
export function text(v:unknown,max:number,name:string):string{
  if(typeof v!=="string"||!v.length||v.length>max)throw new HostError(400,"malformed",`Expected ${name}.`);
  return v;
}
function gatewayStatus(code:string):number{
  if(code==="malformed")return 400;
  if(code==="not_found")return 404;
  if(code==="forbidden"||code==="scope_mismatch")return 403;
  if(code==="connection"||code==="invalid_response")return 502;
  if(code==="revision_conflict"||code==="stale"||code==="approval_mismatch"||code==="proposal_mismatch"||code==="command_conflict"||code==="digest_mismatch")return 409;
  return 422;
}
export type Route=(body:Record<string,unknown>)=>Promise<unknown>;
export interface LoopbackHostOptions{
  /** Served path → file name in `directory` and content type. */
  readonly assets:Readonly<Record<string,{readonly file:string;readonly type:string}>>;
  readonly directory:URL;
  readonly session:()=>Promise<unknown>;
  readonly routes:Readonly<Record<string,Route>>;
  /** Per-launch key handed to the browser in the URL fragment; generated when omitted. */
  readonly key?:string;
}
export interface LoopbackHost{
  readonly server:Server;
  readonly key:string;
  /** Listen first, then pass the bound port. */
  launchUrl(port:number):string;
}

/** Requests need the launch key, the exact loopback Host (defeating DNS
 * rebinding) and, when the browser sends them, a same-origin Origin and Fetch
 * Metadata. Typed navigation ("none") may load the page but not the API. */
export function createLoopbackHost(options:LoopbackHostOptions):LoopbackHost{
  const key=options.key??randomBytes(32).toString("base64url");
  if(!/^[A-Za-z0-9_-]{43}$/.test(key))throw new Error("Invalid client key.");
  const expected=Buffer.from(key);
  const files=new Map(Object.entries(options.assets).map(([path,a])=>[path,{type:a.type,body:readFileSync(new URL(a.file,options.directory))}]));

  function respond(res:ServerResponse,status:number,type:string,body:string|Buffer,extra:Record<string,string>={}){
    res.writeHead(status,{...SECURITY_HEADERS,"Content-Type":type,...extra});
    res.end(body);
  }
  const json=(res:ServerResponse,status:number,value:unknown,extra?:Record<string,string>)=>respond(res,status,"application/json; charset=utf-8",JSON.stringify(value),extra);
  const error=(code:string,message:string)=>({error:{code,message}});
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
    if(req.headers.host!==`127.0.0.1:${port}`)throw new HostError(421,"wrong_host","Open the client at its 127.0.0.1 address.");
    if(req.headers.origin!==undefined&&req.headers.origin!==`http://127.0.0.1:${port}`)throw new HostError(403,"forbidden","Cross-origin requests are refused.");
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
    const api=path.startsWith("/app/");
    guard(req,port,api);
    if(!api){
      const asset=files.get(path);
      if(!asset)return json(res,404,error("not_found","Not found."));
      if(req.method!=="GET"&&req.method!=="HEAD")return json(res,405,error("method_not_allowed","Use GET."),{Allow:"GET, HEAD"});
      return respond(res,200,asset.type,req.method==="HEAD"?"":asset.body);
    }
    if(!authorised(req))return json(res,401,error("unauthenticated","Open the client with the link printed when it started."));
    const route=path.slice(5);
    if(route==="session"){
      if(req.method!=="GET")return json(res,405,error("method_not_allowed","Use GET."),{Allow:"GET"});
      return json(res,200,await options.session());
    }
    const handler=Object.hasOwn(options.routes,route)?options.routes[route]:undefined;
    if(!handler)return json(res,404,error("not_found","Not found."));
    if(req.method!=="POST")return json(res,405,error("method_not_allowed","Use POST."),{Allow:"POST"});
    return json(res,200,await handler(await readJson(req)));
  }
  const server=createServer({maxHeaderSize:8192,requestTimeout:30000,headersTimeout:10000},(req,res)=>{
    void handle(req,res).catch((e:unknown)=>{
      if(res.headersSent){res.destroy();return;}
      if(e instanceof HostError)return json(res,e.status,error(e.code,e.message));
      if(e instanceof GatewayClientError)return json(res,gatewayStatus(e.code),error(e.code,e.message));
      json(res,500,error("client_failure","The client could not complete the request safely."));
    });
  });
  return {server,key,launchUrl:port=>`http://127.0.0.1:${port}/#key=${key}`};
}
