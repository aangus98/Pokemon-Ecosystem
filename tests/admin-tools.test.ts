import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { Expedition } from "../scenarios/expedition.js";
import { canonBaseline,validateCanon } from "../engine/canon.js";
import { EntityType } from "../engine/types.js";
import { inspectSnapshot } from "../saves/persistence/contracts.js";
import type { WorldSnapshot } from "../saves/worldstate.js";
import { SqliteCampaignRepository } from "../saves/persistence/sqlite-repository.js";
import { SqliteProposalStore } from "../saves/persistence/sqlite-proposals.js";
import { SqliteAdminAuditLog } from "../saves/persistence/sqlite-admin-audit.js";
import { CampaignHistoryReader } from "../saves/persistence/retrieval.js";
import { TokenAuthenticator,generateCredential } from "../engine/service/auth.js";
import { createGatewayServer } from "../engine/service/http.js";
import { AdminInspector } from "../engine/gateway/admin-inspection.js";
import { AdminTools } from "../engine/gateway/admin-tools.js";
import { AdminGatewayClient,GatewayClientError,ModelGatewayClient,PlayerApprovalClient } from "../engine/client/gateway-client.js";
import { createAdminHost } from "../engine/client/admin-host.js";
import { createWebClientHost } from "../engine/client/web-host.js";
import { DASHBOARD_SECTIONS } from "../engine/gateway/contracts.js";

const scope={campaignId:"campaign",timelineId:"main"};
const portOf=(s:import("node:http").Server)=>{const a=s.address();assert.ok(a&&typeof a!=="string");return a.port;};
const stop=(s:import("node:http").Server)=>{s.closeAllConnections();return new Promise<void>((r,j)=>s.close(e=>e?j(e):r()));};
const rejects=(code:string)=>(e:unknown)=>e instanceof GatewayClientError&&e.code===code;
const ADMIN_PATHS=["admin/summary","admin/places","admin/diagnostics","admin/correction/preview","admin/correction/apply","admin/audit","admin/checkpoint","admin/history"];

async function start(){
  const directory=mkdtempSync(join(tmpdir(),"admin-tools-")),db=new DatabaseSync(join(directory,"campaign.sqlite"));
  const e=Expedition.start(),repository=new SqliteCampaignRepository(db);
  // A place away from the character: theirs to see later, an administrator's to correct now.
  const hide=e.world.entities.create({name:"Heron Hide",type:EntityType.LOCATION,currentTime:0,locationId:e.stops.office}).id;
  e.world.knowledge.scheduleObservation(e.reviewerId,e.stops.office,0,{topic:"fieldwork",text:"SECRET NPC OBSERVATION"});
  e.simulation.advanceTo(0);
  const snapshot=e.checkpoint();
  snapshot.canonRegistry=canonBaseline(snapshot.entities,snapshot.clock.currentTime);
  await repository.initialize({...scope,name:"Admin",snapshot:inspectSnapshot(JSON.stringify(snapshot))});
  const creds={model:generateCredential(),player:generateCredential(),admin:generateCredential(),legacy:generateCredential(),auditor:generateCredential()};
  const auth=new TokenAuthenticator([
    {tokenDigest:creds.model.tokenDigest,principal:{...scope,role:"model",principalId:"model",playerId:e.playerId}},
    {tokenDigest:creds.player.tokenDigest,principal:{...scope,role:"player",principalId:"player",playerId:e.playerId}},
    {tokenDigest:creds.admin.tokenDigest,principal:{...scope,role:"admin",principalId:"admin-ada",permissions:["audit","correct","diagnose","inspect"]}},
    {tokenDigest:creds.legacy.tokenDigest,principal:{...scope,role:"admin",principalId:"admin-legacy"}},
    {tokenDigest:creds.auditor.tokenDigest,principal:{...scope,role:"admin",principalId:"admin-auditor",permissions:["audit"]}}
  ]);
  const auditLog=new SqliteAdminAuditLog(db);
  const server=createGatewayServer({repository,proposals:new SqliteProposalStore(db),auth,inspector:new AdminInspector(repository,new CampaignHistoryReader(db)),
    admin:new AdminTools(repository),adminAudit:auditLog,requestsPerMinute:1000});
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const base=`http://127.0.0.1:${portOf(server)}`;
  async function call(path:string,token:string,body:Record<string,unknown>={}){
    const kind="admin_"+path.slice(6).replace("/","_");
    const res=await fetch(base+"/v1/"+path,{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify({version:1,...scope,kind,...body})});
    return {status:res.status,result:(await res.json() as {result:Record<string,any>}).result};
  }
  const model=await ModelGatewayClient.connect(base,creds.model.token),player=await PlayerApprovalClient.connect(base,creds.player.token);
  /** Everything the player can see, for before/after comparison. */
  async function playerViews(){
    const views:unknown[]=[];
    for(const query of [{kind:"status"},{kind:"choices"},{kind:"knowledge"},{kind:"known_history"},...DASHBOARD_SECTIONS.map(section=>({kind:"dashboard",section}))])
      views.push(await model.query(query as never));
    return JSON.stringify(views);
  }
  return {e,hide,db,repository,auditLog,base,creds,call,model,player,playerViews,
    close:async()=>{await stop(server);db.close();rmSync(directory,{recursive:true,force:true});}};
}

test("administrator tools are permissioned per credential, refused to players and models, and every attempt is audited",async()=>{
  const s=await start();
  try{
    for(const path of ADMIN_PATHS)for(const token of [s.creds.player.token,s.creds.model.token])
      assert.equal((await s.call(path,token)).status,403,`${path} refused to play credentials`);
    // A pre-II.11.3 administrator entry keeps inspection only.
    assert.equal((await s.call("admin/checkpoint",s.creds.legacy.token)).status,200);
    assert.equal((await s.call("admin/summary",s.creds.legacy.token)).status,403);
    assert.equal((await s.call("admin/correction/preview",s.creds.legacy.token,{proposalId:"p",expectedRevision:0,entityId:s.hide,newName:"X",reason:"r"})).status,403);
    // An auditor reads the log and nothing else.
    assert.equal((await s.call("admin/summary",s.creds.auditor.token)).status,403);
    assert.equal((await s.call("admin/checkpoint",s.creds.auditor.token)).status,403);
    const admin=await AdminGatewayClient.connect(s.base,s.creds.admin.token);
    assert.deepEqual((await admin.session()).permissions,["audit","correct","diagnose","inspect"]);
    await assert.rejects(AdminGatewayClient.connect(s.base,s.creds.player.token),rejects("configuration"));
    // Administrators cannot play.
    const play=await fetch(s.base+"/v1/query",{method:"POST",headers:{Authorization:"Bearer "+s.creds.admin.token,"Content-Type":"application/json"},
      body:JSON.stringify({version:1,...scope,kind:"query",requestId:"q",query:{kind:"status"}})});
    assert.equal(play.status,403);
    assert.equal((await s.call("admin/summary",s.creds.admin.token,{extra:true})).status,400);
    assert.equal((await s.call("admin/summary",s.creds.admin.token,{campaignId:"other"})).status,403);

    const log=(await s.call("admin/audit",s.creds.auditor.token,{limit:200})).result.entries as {principalId:string;operation:string;outcome:string}[];
    const seen=log.map(e=>`${e.principalId} ${e.operation} ${e.outcome}`);
    for(const expected of ["admin-legacy admin_checkpoint available","admin-legacy admin_summary forbidden","admin-legacy admin_correction_preview forbidden",
      "admin-auditor admin_summary forbidden","admin-auditor admin_checkpoint forbidden","admin-ada admin_summary malformed","admin-ada admin_summary scope_mismatch"])
      assert.ok(seen.includes(expected),`audited: ${expected}\n${seen.join("\n")}`);
    assert.ok(!seen.some(x=>x.startsWith("player")||x.startsWith("model")),"only administrators appear");
    // Append-only.
    assert.throws(()=>s.db.exec("UPDATE admin_audit SET outcome='available'"),/append-only/);
    assert.throws(()=>s.db.exec("DELETE FROM admin_audit"),/append-only/);
    const page=s.auditLog.list(scope,{limit:2});
    assert.equal(page.entries.length,2);assert.equal(page.nextAfter,page.entries[1]!.seq);
  }finally{await s.close();}
});

test("investigation leaves the player's knowledge untouched and reports the world's health",async()=>{
  const s=await start();
  try{
    const before=await s.playerViews();
    const admin=await AdminGatewayClient.connect(s.base,s.creds.admin.token);
    const summary=await admin.summary();
    assert.equal(summary.revision,0);
    assert.equal(summary.playerId,s.e.playerId);
    assert.ok((summary.entities as Record<string,Record<string,number>>).location!.active!>=3);
    assert.ok(Array.isArray(summary.pendingByType));
    const places=await admin.places("heron");
    assert.deepEqual((places.places as {id:string}[]).map(p=>p.id),[s.hide]);
    const diagnostics=await admin.diagnostics();
    assert.equal(diagnostics.ready,true,JSON.stringify(diagnostics));
    assert.equal((diagnostics.timeline as {checkedRevisions:number}).checkedRevisions,1);
    const history=await admin.history({limit:5});
    assert.ok(Array.isArray((history.history as {records:unknown[]}).records));
    const checkpoint=await admin.checkpoint();
    assert.ok(JSON.stringify(checkpoint).includes("SECRET NPC OBSERVATION"),"administrators can see hidden state");
    const after=await s.playerViews();
    assert.equal(after,before,"player views are byte-identical after investigation");
    assert.ok(!after.includes("SECRET NPC OBSERVATION"));
    assert.equal((await s.repository.load(scope))!.revision,0,"investigation commits nothing");
  }finally{await s.close();}
});

test("an administrator corrects any place through a reviewed, audited correction the player cannot read",async()=>{
  const s=await start();
  try{
    // The character cannot correct a place they are not at.
    await assert.rejects(s.player.previewCorrection(s.hide,"Heron Blind","Survey notes.",0),rejects("infeasible"));
    const admin=await AdminGatewayClient.connect(s.base,s.creds.admin.token);
    const reason="Spelling in the 1990 survey register (synthetic test).";
    const preview=await admin.previewCorrection(s.hide,"Heron Blind",reason,0,"fix-hide");
    assert.equal(preview.before,"Heron Hide");
    assert.match(preview.impact[0]!,/^Administrator correction/);
    await assert.rejects(admin.applyCorrection({...preview.approval,approvalDigest:"f".repeat(64)}),rejects("approval_mismatch"));
    // A player's approval digest cannot be replayed as an administrator's, nor the reverse.
    const asPlayer=await fetch(s.base+"/v1/correction/apply",{method:"POST",headers:{Authorization:"Bearer "+s.creds.player.token,"Content-Type":"application/json"},
      body:JSON.stringify({version:1,kind:"correction_apply",...preview.approval})});
    assert.notEqual(asPlayer.status,200);
    const receipt=await admin.applyCorrection(preview.approval);
    assert.deepEqual([receipt.status,receipt.revision,receipt.after],["committed",1,"Heron Blind"]);
    assert.equal((await admin.applyCorrection(preview.approval)).status,"already_committed");

    const head=await s.repository.load(scope);
    const raw=JSON.parse(head!.snapshot.json) as WorldSnapshot;
    const audit=raw.canonRegistry!.corrections!.at(-1)!;
    assert.deepEqual([audit.role,audit.principalId,audit.playerId,audit.before,audit.after],["admin","admin-ada",s.e.playerId,"Heron Hide","Heron Blind"]);
    validateCanon(raw.canonRegistry!,raw.entities,raw.clock.currentTime);
    assert.equal(raw.entities.find(x=>x.id===s.hide)!.name,"Heron Blind");
    const ledger=(await admin.history({topic:"canon-correction"})).history as {records:{actorId:string|null;payloadJson:string}[]};
    assert.equal(ledger.records.length,1);
    assert.equal(ledger.records[0]!.actorId,null,"not recorded as the character's own act");
    assert.ok(ledger.records[0]!.payloadJson.includes(reason));
    const summary=await admin.summary();
    assert.deepEqual((summary.canonCorrections as {role:string;by:string}[]).map(c=>[c.role,c.by]),[["admin","admin-ada"]]);
    assert.equal((await admin.diagnostics()).ready,true);

    // The player sees the world as it now is, but not the audit, the reason or who made it.
    const views=await s.playerViews();
    for(const hidden of [reason,"admin-ada","Heron Hide"])assert.ok(!views.includes(hidden),`player views reveal ${hidden}`);
    const log=(await admin.audit(0,200)).entries as {operation:string;outcome:string;detail:string}[];
    assert.ok(log.some(x=>x.operation==="admin_correction_preview"&&x.outcome==="available"&&x.detail.includes(s.hide)));
    assert.ok(log.some(x=>x.operation==="admin_correction_apply"&&x.outcome==="approval_mismatch"));
    assert.ok(log.some(x=>x.operation==="admin_correction_apply"&&x.outcome==="committed"));
  }finally{await s.close();}
});

test("the admin console is a separate loopback host that never shows a raw checkpoint",async()=>{
  const s=await start();
  const admin=await AdminGatewayClient.connect(s.base,s.creds.admin.token);
  const host=createAdminHost({admin});
  host.server.listen(0,"127.0.0.1");await once(host.server,"listening");
  const play=createWebClientHost({model:s.model,player:s.player});
  play.server.listen(0,"127.0.0.1");await once(play.server,"listening");
  const web=`http://127.0.0.1:${portOf(host.server)}`;
  const call=async(route:string,body?:unknown,key=host.key)=>{
    const res=await fetch(web+"/app/"+route,{method:body===undefined?"GET":"POST",headers:{"X-Client-Key":key,...(body!==undefined&&{"Content-Type":"application/json"})},...(body!==undefined&&{body:JSON.stringify(body)})});
    return {status:res.status,body:await res.json() as Record<string,any>};
  };
  try{
    const page=await fetch(web+"/");
    assert.match(page.headers.get("content-security-policy")??"",/script-src 'self'/);
    assert.ok((await page.text()).includes("/admin.js"));
    assert.equal((await call("session",undefined,play.key)).status,401,"the player's key opens nothing here");
    assert.equal((await fetch(`http://127.0.0.1:${portOf(play.server)}/admin.js`)).status,404,"the player client does not serve the console");
    assert.deepEqual((await call("session")).body.permissions,["audit","correct","diagnose","inspect"]);
    const checkpoint=(await call("checkpoint",{})).body;
    assert.deepEqual(Object.keys(checkpoint).sort(),["bytes","revision","schemaVersion","sha256","simulationTime","worldId"]);
    assert.match(checkpoint.sha256,/^[0-9a-f]{64}$/);
    const places=(await call("places",{match:"heron"})).body;
    const preview=(await call("correction/preview",{entityId:places.places[0].id,newName:"Heron Blind",reason:"Synthetic console test."})).body;
    const applied=(await call("correction/apply",{approval:preview.approval})).body;
    assert.equal(applied.revision,1);
    assert.equal((await call("diagnostics",{maxRevisions:0})).status,400);
    assert.equal((await call("history",{query:"all"})).status,400);
    // Monitoring (II.11.4): health and counts, including the correction just committed.
    const metrics=(await call("metrics",{})).body;
    assert.deepEqual([metrics.health,metrics.totals.commits,metrics.campaign.revision],["ok",1,1]);
  }finally{await stop(host.server);await stop(play.server);await s.close();}
});
