import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync,readFileSync,readdirSync,rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { Expedition } from "../scenarios/expedition.js";
import { EntityType } from "../engine/types.js";
import { canonBaseline } from "../engine/canon.js";
import { inspectSnapshot } from "../saves/persistence/contracts.js";
import { SqliteCampaignRepository } from "../saves/persistence/sqlite-repository.js";
import { SqliteProposalStore } from "../saves/persistence/sqlite-proposals.js";
import { TokenAuthenticator,generateCredential } from "../engine/service/auth.js";
import { createGatewayServer } from "../engine/service/http.js";
import { ModelGatewayClient,PlayerApprovalClient } from "../engine/client/gateway-client.js";
import { runConnectedPlay } from "../engine/client/play.js";
import { createWebClientHost,intentDigest } from "../engine/client/web-host.js";
import type { PlayerChoice } from "../engine/gateway/contracts.js";

const scope={campaignId:"campaign",timelineId:"main"};
const close=(server:import("node:http").Server)=>{server.closeAllConnections();return new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));};
const portOf=(server:import("node:http").Server)=>{const a=server.address();assert.ok(a&&typeof a!=="string");return a.port;};

async function start(){
  const directory=mkdtempSync(join(tmpdir(),"web-client-")),db=new DatabaseSync(join(directory,"campaign.sqlite"));
  const e=Expedition.start(),repository=new SqliteCampaignRepository(db);
  const here=e.world.entities.get(e.playerId)!.locationId!;
  const shed=e.world.entities.create({name:"Tide Shed",type:EntityType.LOCATION,currentTime:0,locationId:here});
  const snapshot=e.checkpoint();
  snapshot.canonRegistry=canonBaseline(snapshot.entities,snapshot.clock.currentTime,new Map(Object.values(e.stops).map(id=>[id,"scenario:expedition-v1"])));
  await repository.initialize({...scope,name:"Web client",snapshot:inspectSnapshot(JSON.stringify(snapshot))});
  const model=generateCredential(),player=generateCredential();
  const auth=new TokenAuthenticator([
    {tokenDigest:model.tokenDigest,principal:{...scope,role:"model",principalId:"model",playerId:e.playerId}},
    {tokenDigest:player.tokenDigest,principal:{...scope,role:"player",principalId:"player",playerId:e.playerId}}
  ]);
  const gateway=createGatewayServer({repository,proposals:new SqliteProposalStore(db),auth});
  gateway.listen(0,"127.0.0.1");await once(gateway,"listening");
  const base=`http://127.0.0.1:${portOf(gateway)}`;
  const connect=async()=>({model:await ModelGatewayClient.connect(base,model.token),player:await PlayerApprovalClient.connect(base,player.token)});
  const clients=await connect();
  const host=createWebClientHost(clients);
  host.server.listen(0,"127.0.0.1");await once(host.server,"listening");
  const port=portOf(host.server),web=`http://127.0.0.1:${port}`;
  async function call(route:string,body?:unknown,headers:Record<string,string>={}){
    const res=await fetch(web+"/app/"+route,{method:body===undefined?"GET":"POST",
      headers:{"X-Client-Key":host.key,...(body!==undefined&&{"Content-Type":"application/json"}),...headers},...(body!==undefined&&{body:JSON.stringify(body)})});
    return {status:res.status,body:await res.json() as Record<string,any>};
  }
  return {e,shed:shed.id,repository,host,port,web,call,connect,tokens:{model:model.token,player:player.token},
    stop:async()=>{await close(host.server);await close(gateway);db.close();rmSync(directory,{recursive:true,force:true});}};
}
/** Raw request, for headers fetch will not let a test choose. */
function raw(port:number,path:string,headers:Record<string,string>,method="GET",body?:string){
  return new Promise<{status:number;body:string}>((resolve,reject)=>{
    const req=httpRequest({host:"127.0.0.1",port,path,method,headers},res=>{
      const chunks:Buffer[]=[];res.on("data",c=>chunks.push(c));res.on("end",()=>resolve({status:res.statusCode??0,body:Buffer.concat(chunks).toString()}));
    });
    req.on("error",reject);req.end(body);
  });
}

test("graphical client assets are static, strict and hold no rules, data or HTML injection",async()=>{
  const s=await start();
  try{
    const page=await fetch(s.web+"/");
    assert.equal(page.status,200);
    const csp=page.headers.get("content-security-policy")??"";
    for(const directive of ["default-src 'none'","script-src 'self'","connect-src 'self'","frame-ancestors 'none'"])assert.ok(csp.includes(directive),directive);
    assert.equal(page.headers.get("x-frame-options"),"DENY");
    assert.equal(page.headers.get("referrer-policy"),"no-referrer");
    const html=await page.text();
    assert.ok(html.includes('src="/app.js"')&&!/<script>|\son[a-z]+=/i.test(html),"no inline script or handlers");
    assert.match((await fetch(s.web+"/app.js")).headers.get("content-type")??"",/^text\/javascript/);
    assert.equal((await fetch(s.web+"/app.css")).status,200);
    assert.equal((await fetch(s.web+"/tokens.json")).status,404);
    assert.equal((await fetch(s.web+"/",{method:"POST"})).status,405);
    const dir=new URL("../engine/client/web/",import.meta.url);
    for(const file of readdirSync(dir)){
      const text=readFileSync(new URL(file,dir),"utf8");
      for(const banned of ["innerHTML","outerHTML","insertAdjacentHTML","document.write","eval(","new Function","localStorage"])assert.ok(!text.includes(banned),`${file} uses ${banned}`);
      // The client renders gateway output; it knows no campaign, payouts or places.
      for(const leaked of [s.e.playerId,scope.campaignId+"/",...Object.values(s.e.stops)])assert.ok(!text.includes(leaked),`${file} embeds ${leaked}`);
      assert.ok(!/import .* from "\.\.\//.test(text),"no engine imports");
    }
  }finally{await s.stop();}
});

test("client host refuses missing keys, other sites, rebinding hosts and malformed requests",async()=>{
  const s=await start();
  try{
    assert.equal((await s.call("session",undefined,{"X-Client-Key":"x".repeat(43)})).status,401);
    assert.equal((await fetch(s.web+"/app/session")).status,401);
    const host=`127.0.0.1:${s.port}`,key=s.host.key;
    assert.equal((await raw(s.port,"/app/session",{Host:host,"X-Client-Key":key})).status,200);
    assert.equal((await raw(s.port,"/app/session",{Host:`localhost:${s.port}`,"X-Client-Key":key})).status,421);
    assert.equal((await raw(s.port,"/",{Host:`attacker.example:${s.port}`})).status,421);
    assert.equal((await raw(s.port,"/app/session",{Host:host,"X-Client-Key":key,Origin:"http://attacker.example"})).status,403);
    assert.equal((await raw(s.port,"/app/session",{Host:host,"X-Client-Key":key,"Sec-Fetch-Site":"cross-site"})).status,403);
    assert.equal((await raw(s.port,"/",{Host:host,"Sec-Fetch-Site":"none"})).status,200,"typed address opens the page");
    assert.equal((await raw(s.port,"/",{Host:host,"Sec-Fetch-Site":"cross-site"})).status,403);
    assert.equal((await raw(s.port,"/app/session",{Host:host,"X-Client-Key":key,"Sec-Fetch-Site":"none"})).status,403);
    assert.equal((await raw(s.port,"/app/session",{Host:host,"X-Client-Key":key,Origin:`http://${host}`,"Sec-Fetch-Site":"same-origin"})).status,200);
    assert.equal((await raw(s.port,"/app/view",{Host:host,"X-Client-Key":key,"Content-Type":"text/plain"},"POST","{}")).status,415);
    assert.equal((await s.call("view",{query:{kind:"status"},pad:"x".repeat(20000)})).status,413);
    assert.equal((await s.call("nothing",{})).status,404);
    assert.equal((await s.call("view")).status,405);
    assert.equal((await s.call("view",{query:{kind:"checkpoint"}})).status,400);
    const session=(await s.call("session")).body;
    const bad=await s.call("propose",{intent:{kind:"set_wallet",coins:1e6},expectedRevision:session.revision});
    assert.equal(bad.status,400);assert.equal(bad.body.error.code,"malformed");
    assert.equal((await s.repository.load(scope))?.revision,0,"nothing committed");
    const body=JSON.stringify((await s.call("session")).body);
    assert.ok(!body.includes(s.tokens.model)&&!body.includes(s.tokens.player),"credentials never reach the browser");
  }finally{await s.stop();}
});

test("graphical and terminal clients play one campaign through explicit, digest-bound approval",async()=>{
  const s=await start();
  try{
    const session=(await s.call("session")).body;
    assert.deepEqual({...session},{...scope,playerId:s.e.playerId,revision:0});
    const status=await s.call("view",{query:{kind:"status"}});
    assert.equal(status.status,200);assert.ok(status.body.view.facts.length>0);
    const menu=(await s.call("view",{query:{kind:"choices"}})).body;
    const job=(menu.view.choices as PlayerChoice[]).find(c=>c.intent.kind==="accept_job")!;
    assert.ok(job,"engine offers the job");
    const review=(await s.call("propose",{intent:job.intent,expectedRevision:menu.revision})).body;
    assert.equal(review.approved,false);assert.equal(review.stale,false);
    assert.deepEqual(review.intent,job.intent);
    assert.equal(review.digest,intentDigest(review as {proposalId:string;expectedRevision:number;intent:PlayerChoice["intent"]}));
    // A digest for anything other than what was shown approves nothing.
    const wrong=await s.call("decide",{proposalId:review.proposalId,digest:"0".repeat(64)});
    assert.equal(wrong.status,409);assert.equal(wrong.body.error.code,"digest_mismatch");
    assert.equal((await s.call("review",{proposalId:review.proposalId})).body.approved,false);
    assert.equal((await s.repository.load(scope))?.revision,0);
    const done=await s.call("decide",{proposalId:review.proposalId,digest:review.digest});
    assert.equal(done.status,200);assert.equal(done.body.status,"committed");assert.equal(done.body.revision,1);
    assert.ok(Array.isArray(done.body.outcome.facts));
    const again=await s.call("decide",{proposalId:review.proposalId,digest:review.digest});
    assert.equal(again.body.status,"already_committed");assert.equal(again.body.revision,1);
    assert.equal((await s.repository.load(scope))?.revision,1,"no duplicate effect");

    // The terminal client sees the same campaign the browser just changed.
    const terminal=await s.connect(),said:string[]=[],script=["status","quit"];
    await runConnectedPlay(terminal.model,terminal.player,{read:async()=>script.shift(),write:l=>said.push(l)});
    assert.ok(said.some(l=>l.startsWith("Campaign revision 1;")),said.join("\n"));

    // A proposal recorded by the terminal's model client is finished in the browser.
    const q=await terminal.model.query({kind:"choices"});
    const wait=q.view.choices!.find(c=>c.intent.kind==="wait")!;
    const recorded=await terminal.model.register(wait.intent,q.revision);
    const recovered=(await s.call("review",{proposalId:recorded.proposalId})).body;
    assert.deepEqual(recovered.intent,wait.intent);
    const waited=await s.call("decide",{proposalId:recorded.proposalId,digest:recovered.digest});
    assert.equal(waited.body.revision,2);

    // A browser proposal goes stale when another client commits first.
    const view=(await s.call("view",{query:{kind:"choices"}})).body;
    const browser=(await s.call("propose",{intent:wait.intent,expectedRevision:view.revision})).body;
    const elsewhere=await terminal.model.register(wait.intent,view.revision);
    await terminal.player.approve((await terminal.player.review(elsewhere.proposalId)).proposal);
    await terminal.model.execute(elsewhere.proposalId,elsewhere.expectedRevision);
    const stale=await s.call("decide",{proposalId:browser.proposalId,digest:browser.digest});
    assert.equal(stale.status,409);assert.equal(stale.body.error.code,"stale");
    assert.equal((await s.call("review",{proposalId:browser.proposalId})).body.stale,true);
    assert.equal((await s.repository.load(scope))?.revision,3);

    // Dashboards are ordinary gateway views through the host.
    const map=await s.call("view",{query:{kind:"dashboard",section:"map"}});
    assert.equal(map.status,200);
    assert.ok(map.body.view.dashboard.map.places.some((p:{here:boolean})=>p.here));
    assert.equal((await s.call("view",{query:{kind:"dashboard",section:"ledger"}})).status,400);

    // Records and audited corrections go through the same contracts.
    const history=await s.call("view",{query:{kind:"known_history"}});
    assert.equal(history.status,200);
    const preview=(await s.call("correction/preview",{entityId:s.shed,newName:"Tide Shelter",reason:"Synthetic test correction."})).body;
    assert.equal(preview.after,"Tide Shelter");assert.match(preview.approval.approvalDigest,/^[0-9a-f]{64}$/);
    const forged=await s.call("correction/apply",{approval:{...preview.approval,approvalDigest:"f".repeat(64)}});
    assert.equal(forged.status,409);
    const applied=(await s.call("correction/apply",{approval:preview.approval})).body;
    assert.equal(applied.after,"Tide Shelter");assert.equal(applied.revision,4);
  }finally{await s.stop();}
});
