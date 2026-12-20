import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { request as httpRequest } from "node:http";
import type { Server } from "node:http";
import { Expedition } from "../scenarios/expedition.js";
import { inspectSnapshot } from "../saves/persistence/contracts.js";
import { SqliteCampaignRepository } from "../saves/persistence/sqlite-repository.js";
import { SqliteProposalStore } from "../saves/persistence/sqlite-proposals.js";
import { CampaignHistoryReader } from "../saves/persistence/retrieval.js";
import { AdminInspector } from "../engine/gateway/admin-inspection.js";
import { TokenAuthenticator,generateCredential } from "../engine/service/auth.js";
import type { Principal } from "../engine/service/auth.js";
import { createGatewayServer } from "../engine/service/http.js";
import { setupLocalDemo } from "../engine/service/local-setup.js";

const scope={campaignId:"campaign",timelineId:"main"};
const other={campaignId:"other",timelineId:"main"};
/** Configuration entries, including a pre-II.11.3 admin entry with no permissions. */
function credential(principal:Principal|(Omit<Extract<Principal,{role:"admin"}>,"permissions">)){return {principal,...generateCredential()};}
function config(e:Expedition,e2:Expedition){
  const model=credential({...scope,role:"model",principalId:"model",playerId:e.playerId});
  const player=credential({...scope,role:"player",principalId:"player",playerId:e.playerId});
  const admin=credential({...scope,role:"admin",principalId:"admin"});
  const wrong=credential({...scope,role:"model",principalId:"wrong",playerId:e.reviewerId});
  const another=credential({...other,role:"model",principalId:"other",playerId:e2.playerId});
  const auth=new TokenAuthenticator([model,player,admin,wrong,another].map(({principal,tokenDigest})=>({principal,tokenDigest})));
  return {auth,model:model.token,player:player.token,admin:admin.token,wrong:wrong.token,another:another.token};
}
async function init(repository:SqliteCampaignRepository,e:Expedition,ref=scope){
  return repository.initialize({...ref,name:"Expedition",snapshot:inspectSnapshot(JSON.stringify(e.checkpoint()))});
}
async function listen(db:DatabaseSync,auth:TokenAuthenticator,requestsPerMinute=120){
  const repository=new SqliteCampaignRepository(db),proposals=new SqliteProposalStore(db);
  const inspector=new AdminInspector(repository,new CampaignHistoryReader(db));
  const server=createGatewayServer({repository,proposals,auth,inspector,requestsPerMinute});
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const address=server.address();assert.ok(address&&typeof address!=="string");
  const base=`http://127.0.0.1:${address.port}`;
  async function call(path:string,token:string|undefined,body?:unknown,extra:Record<string,string>={}){
    const response=await fetch(base+"/v1/"+path,{method:body===undefined?"GET":"POST",headers:{...(token&&{Authorization:"Bearer "+token}),...(body!==undefined&&{"Content-Type":"application/json"}),...extra},...(body!==undefined&&{body:JSON.stringify(body)})});
    return {status:response.status,headers:response.headers,json:await response.json() as {version:number;requestId:string;result:any}};
  }
  return {server,repository,proposals,base,call};
}
async function close(server:Server){server.closeAllConnections();await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
const query={...scope,version:1,kind:"query",requestId:"q",query:{kind:"status"}};
const proposal={...scope,version:1,kind:"propose",proposalId:"p",expectedRevision:0,intent:{kind:"wait",requestedSeconds:60}};
const execute={...scope,version:1,kind:"execute",proposalId:"p",expectedRevision:0,commandId:"cmd"};
const review={...scope,version:1,kind:"review",proposalId:"p"};
const approve={...proposal,kind:"approve"};

test("HTTP roles isolate campaigns and require separate exact player consent for a transactional command",async()=>{
  const db=new DatabaseSync(":memory:"),e=Expedition.start(),e2=Expedition.start(),c=config(e,e2);
  const service=await listen(db,c.auth);
  try{
    await init(service.repository,e);await init(service.repository,e2,other);
    const session=await service.call("session",c.model);
    assert.equal(session.status,200);assert.equal(session.json.result.playerId,e.playerId);assert.equal(session.json.result.revision,0);
    assert.equal((await service.call("session",c.wrong)).status,403);
    const status=await service.call("query",c.model,query,{"X-Request-Id":"client-123"});
    assert.equal(status.status,200);assert.equal(status.json.requestId,"client-123");assert.equal(status.headers.get("x-request-id"),"client-123");
    assert.equal(status.headers.get("cache-control"),"no-store");
    assert.equal(JSON.stringify(status.json).includes("npcProfile"),false);
    assert.equal((await service.call("query",c.model,{...query,...other})).status,403);
    assert.equal((await service.call("query",c.another,{...query,...other})).status,200);
    assert.equal((await service.call("assemble",c.model,{...scope,version:1,kind:"assemble",requestId:"a",expectedRevision:0})).status,200);
    assert.equal((await service.call("propose",c.model,proposal)).status,200);
    const before=await service.call("execute",c.model,execute);
    assert.equal(before.status,409);assert.equal(before.json.result.code,"approval_required");
    assert.equal((await service.call("approve",c.model,approve)).status,403);
    assert.equal((await service.call("review",c.model,review)).status,403);
    assert.equal((await service.call("review",c.player,review)).json.result.approved,false);
    const altered=await service.call("approve",c.player,{...approve,intent:{kind:"wait",requestedSeconds:1}});
    assert.equal(altered.status,409);assert.equal(altered.json.result.code,"approval_mismatch");
    assert.equal((await service.call("approve",c.player,approve)).status,200);
    assert.equal((await service.call("review",c.player,review)).json.result.approved,true);
    const done=await service.call("execute",c.model,execute);
    assert.equal(done.status,200);assert.equal(done.json.result.status,"committed");
    const repeat=await service.call("execute",c.model,execute);
    assert.equal(repeat.status,200);assert.deepEqual(repeat.json.result,{...done.json.result,status:"already_committed"});
    assert.equal((await service.repository.load(scope))?.snapshot.simulationTime,60);
    assert.equal((await service.repository.load(other))?.snapshot.simulationTime,0);
    assert.equal((await service.call("propose",c.model,{...proposal,proposalId:"stale"})).status,409);
    const adminReq={...scope,version:1,kind:"admin_checkpoint"};
    assert.equal((await service.call("admin/checkpoint",c.model,adminReq)).status,403);
    assert.equal((await service.call("query",c.admin,query)).status,403);
    assert.equal((await service.call("admin/checkpoint",c.admin,{...adminReq,...other})).status,403);
    const inspection=await service.call("admin/checkpoint",c.admin,adminReq);
    assert.equal(inspection.status,200);assert.ok(inspection.json.result.checkpoint.snapshot.json.includes("random"));
    const ledger=await service.call("admin/history",c.admin,{...scope,version:1,kind:"admin_history",query:{kind:"command",limit:1}});
    assert.equal(ledger.status,200);assert.equal(ledger.json.result.history.records.length,1);
  }finally{await close(service.server);db.close();}
});

test("HTTP rejects invalid credentials, forged fields, invalid UTF-8/JSON, oversized bodies and cross-origin requests",async()=>{
  const db=new DatabaseSync(":memory:"),e=Expedition.start(),c=config(e,Expedition.start());
  const service=await listen(db,c.auth);
  try{
    await init(service.repository,e);
    assert.equal((await service.call("session",undefined)).status,401);
    const missing=await service.call("session",generateCredential().token);assert.equal(missing.status,401);assert.equal(missing.headers.get("www-authenticate"),"Bearer");
    assert.equal((await service.call("query",c.model,{...query,playerId:e.reviewerId})).status,400);
    assert.equal((await service.call("propose",c.model,{...proposal,approval:true})).status,400);
    assert.equal((await service.call("approve",c.player,{...approve,playerId:e.reviewerId})).status,400);
    assert.equal((await service.call("query",c.model,{...query,version:2})).status,400);
    assert.equal((await service.call("execute",c.model,query)).status,400);
    assert.equal((await service.call("unknown",c.model,query)).status,404);
    assert.equal((await service.call("query",c.model)).status,405);
    assert.equal((await service.call("query",c.model,query,{Origin:"https://example.invalid"})).status,403);
    assert.equal((await service.call("query",c.model,query,{"Content-Type":"text/plain"})).status,415);
    const raw=await fetch(service.base+"/v1/query",{method:"POST",headers:{Authorization:"Bearer "+c.model,"Content-Type":"application/json"},body:"{bad"});
    assert.equal(raw.status,400);assert.equal((await raw.json() as any).result.code,"malformed");
    const utf=await fetch(service.base+"/v1/query",{method:"POST",headers:{Authorization:"Bearer "+c.model,"Content-Type":"application/json"},body:Buffer.from([0xff,0xfe])});
    assert.equal(utf.status,400);
    assert.equal((await service.call("query",c.model,{...query,huge:"x".repeat(70000)})).status,413);
    // Chunked upload without Content-Length also obeys the limit.
    const chunked=await new Promise<number>((resolve,reject)=>{
      const req=httpRequest(service.base+"/v1/query",{method:"POST",headers:{Authorization:"Bearer "+c.model,"Content-Type":"application/json","Transfer-Encoding":"chunked"}},res=>{res.resume();res.on("end",()=>resolve(res.statusCode!));});
      req.on("error",reject);req.write("x".repeat(35000));req.end("x".repeat(35000));
    });
    assert.equal(chunked,413);
    const weird=await service.call("query",c.model,query,{"X-Request-Id":"not valid!"});
    assert.equal(weird.status,200);assert.notEqual(weird.json.requestId,"not valid!");
    assert.equal((await service.repository.load(scope))?.revision,0);
  }finally{await close(service.server);db.close();}
});

test("per-principal request quota rejects excess requests without affecting other credentials",async()=>{
  const db=new DatabaseSync(":memory:"),e=Expedition.start(),c=config(e,Expedition.start());
  const service=await listen(db,c.auth,2);
  try{
    await init(service.repository,e);
    assert.equal((await service.call("session",c.model)).status,200);
    assert.equal((await service.call("session",c.model)).status,200);
    const limited=await service.call("session",c.model);
    assert.equal(limited.status,429);assert.ok(limited.headers.get("retry-after"));
    assert.equal((await service.call("session",c.player)).status,200);
  }finally{await close(service.server);db.close();}
});

test("a new HTTP service instance can use saved approval and return the original receipt without replaying",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"gateway-http-")),path=join(dir,"campaign.sqlite"),e=Expedition.start(),c=config(e,Expedition.start());
  let db=new DatabaseSync(path),service=await listen(db,c.auth);
  try{
    await init(service.repository,e);
    assert.equal((await service.call("propose",c.model,proposal)).status,200);
    assert.equal((await service.call("approve",c.player,approve)).status,200);
    await close(service.server);db.close();
    db=new DatabaseSync(path);service=await listen(db,c.auth);
    const first=await service.call("execute",c.model,execute);
    assert.equal(first.json.result.status,"committed");
    await close(service.server);db.close();
    db=new DatabaseSync(path);service=await listen(db,c.auth);
    const latest=await service.call("session",c.model);
    assert.equal(latest.json.result.revision,1);
    const replay=await service.call("execute",c.model,execute);
    assert.deepEqual(replay.json.result,{...first.json.result,status:"already_committed"});
    assert.equal((await service.repository.load(scope))?.snapshot.simulationTime,60);
  }finally{await close(service.server);db.close();rmSync(dir,{recursive:true,force:true});}
});

test("local demo provisions isolated scoped digests and private tokens without overwriting existing files",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"gateway-setup-")),target=join(dir,"demo");
  try{
    const result=await setupLocalDemo(target);
    const authText=readFileSync(result.authPath,"utf8"),tokens=JSON.parse(readFileSync(result.tokensPath,"utf8"));
    const auth=new TokenAuthenticator(JSON.parse(authText));
    for(const role of ["model","player","admin"] as const){
      assert.equal(authText.includes(tokens[role]),false);
      assert.equal(auth.authenticate("Bearer "+tokens[role])?.role,role);
    }
    if(process.platform!=="win32"){
      for(const path of [result.authPath,result.tokensPath,result.dbPath])assert.equal(statSync(path).mode&0o077,0);
    }
    await assert.rejects(setupLocalDemo(target));
    assert.equal(readFileSync(result.authPath,"utf8"),authText);
    assert.throws(()=>new TokenAuthenticator([{tokenDigest:"0".repeat(64),principal:{...scope,principalId:"x",role:"model"}}]));
    assert.throws(()=>new TokenAuthenticator([{tokenDigest:"0".repeat(64),principal:{...scope,principalId:"x",role:"admin",playerId:"injected"}}]));
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test("actual CLI process starts on loopback with private setup and reconnects to the same campaign",{timeout:15000},async()=>{
  const dir=mkdtempSync(join(tmpdir(),"gateway-cli-"));
  try{
    const config=await setupLocalDemo(join(dir,"demo"));
    const tokens=JSON.parse(readFileSync(config.tokensPath,"utf8"));
    async function connect(){
      const child=spawn(process.execPath,["--import","tsx","engine/service/serve-cli.ts"],{
        env:{...process.env,RPG_DB_PATH:config.dbPath,RPG_AUTH_FILE:config.authPath,RPG_PORT:"0"},stdio:["ignore","pipe","pipe"]
      });
      const exited=once(child,"exit");
      let stdout="";
      try{
        const url=await new Promise<string>((resolve,reject)=>{
          const timer=setTimeout(()=>reject(new Error("CLI startup timed out")),5000);
          child.stdout.on("data",chunk=>{
            stdout+=String(chunk);
            const match=/http:\/\/127\.0\.0\.1:\d+\/v1\/session/.exec(stdout);
            if(match){clearTimeout(timer);resolve(match[0]);}
          });
          child.once("error",e=>{clearTimeout(timer);reject(e);});
          child.once("exit",()=>{clearTimeout(timer);reject(new Error("CLI exited before startup"));});
        });
        const result=await fetch(url,{headers:{Authorization:"Bearer "+tokens.model}});
        assert.equal(result.status,200);
        const json=await result.json() as {result:{playerId:string;revision:number;campaignId:string}};
        assert.equal(stdout.includes(tokens.model),false);
        return json.result;
      }finally{
        child.kill("SIGTERM");
        const [code,signal]=await exited;
        assert.equal(signal,null);assert.equal(code,0);
      }
    }
    assert.deepEqual(await connect(),await connect());
  }finally{rmSync(dir,{recursive:true,force:true});}
});
