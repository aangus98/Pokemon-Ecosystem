import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { WorldState } from "../saves/worldstate.js";
import type { WorldSnapshot } from "../saves/worldstate.js";
import { EntityType } from "../engine/types.js";
import { canonBaseline } from "../engine/canon.js";
import { prepareCorrection,CorrectionError,correctionCommandId } from "../engine/corrections.js";
import type { CorrectionAuthority,CorrectionProposal } from "../engine/corrections.js";
import { SqliteCampaignRepository } from "../saves/persistence/sqlite-repository.js";
import { auditLedgerCompleteness } from "../saves/persistence/ledger-audit.js";
import { inspectSnapshot } from "../saves/persistence/contracts.js";
import { SqliteProposalStore } from "../saves/persistence/sqlite-proposals.js";
import { CampaignHistoryReader } from "../saves/persistence/retrieval.js";
import { AdminInspector } from "../engine/gateway/admin-inspection.js";
import { createGatewayServer } from "../engine/service/http.js";
import { generateCredential,TokenAuthenticator } from "../engine/service/auth.js";
import { ModelGatewayClient,PlayerApprovalClient,GatewayClientError } from "../engine/client/gateway-client.js";
import { runConnectedPlay } from "../engine/client/play.js";
import { Expedition } from "../scenarios/expedition.js";

const scope={campaignId:"campaign",timelineId:"main"};
const envelope=(s:WorldSnapshot)=>inspectSnapshot(JSON.stringify(s));
const rejected=(code:string)=>(e:unknown)=>e instanceof CorrectionError&&e.code===code;
const clientRejected=(code:string)=>(e:unknown)=>e instanceof GatewayClientError&&e.code===code;

function world(){
  const w=new WorldState({name:"Independent field campaign",startDate:"2030-01-01T00:00:00Z",seed:"correction"});
  const create=(name:string,type:EntityType,locationId?:string)=>w.entities.create({name,type,locationId,currentTime:0});
  const home=create("Old Harbor",EntityType.LOCATION);
  const peer=create("North Marsh",EntityType.HABITAT);
  const local=create("Research Hut",EntityType.LOCATION,home.id);
  const player=create("Researcher",EntityType.HUMAN,home.id);w.setPlayer(player.id);
  const hidden=create("SECRET RESIDENT",EntityType.HUMAN,home.id);
  w.routes.add({originId:home.id,destinationId:peer.id,durationSeconds:60});
  const raw=w.exportSnapshot();
  raw.canonRegistry=canonBaseline(raw.entities,0,new Map([[home.id,"PRIVATE SOURCE"]]));
  const auth:CorrectionAuthority={...scope,role:"player",playerId:player.id,principalId:"player"};
  const proposal:CorrectionProposal={...scope,proposalId:"fix-harbor",expectedRevision:0,entityId:home.id,newName:"Harbor",reason:"Correct transcription from the campaign notes."};
  return {raw,auth,proposal,home,peer,local,player,hidden};
}
async function init(repo:SqliteCampaignRepository,raw:WorldSnapshot){return repo.initialize({...scope,name:"Canon",snapshot:envelope(raw)});}
function ordinary(raw:WorldSnapshot,revision:number,commandId:string){
  return {...scope,expectedRevision:revision,commandId,snapshot:envelope(raw),sources:[{sourceId:"test",locator:"test:ordinary"}],
    history:[{kind:"outcome" as const,sourceId:"test",correlationId:commandId,simulationTime:raw.clock.currentTime,payloadJson:"{}"}]};
}

test("exact player-authorized correction preserves original identity, historical checkpoints, dependencies and receipts after reopen",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"canon-retcon-")),path=join(dir,"campaign.sqlite"),f=world();
  let db=new DatabaseSync(path);
  try{
    let repo=new SqliteCampaignRepository(db);
    const root=await init(repo,f.raw);
    const {preview,commit}=prepareCorrection(root,f.proposal,f.auth);
    assert.equal(preview.before,"Old Harbor");assert.equal(preview.after,"Harbor");
    assert.ok(preview.impact.some(x=>x.includes("currently at")));
    assert.ok(!JSON.stringify(preview).includes("PRIVATE SOURCE"));
    assert.ok(!JSON.stringify(preview).includes(f.hidden.id));
    assert.deepEqual(await repo.load(scope),root);
    // Even reusing the exact generated snapshot/ledger through the ordinary
    // transaction path cannot introduce a correction.
    await assert.rejects(repo.commit(commit),/silently revised|authorization/);
    await assert.rejects(repo.commitCorrection({...f.proposal,approvalDigest:"0".repeat(64)},f.auth),rejected("approval_mismatch"));
    await assert.rejects(repo.commitCorrection({...f.proposal,newName:"Tampered",approvalDigest:preview.approvalDigest},f.auth),rejected("approval_mismatch"));
    assert.deepEqual(await repo.load(scope),root);
    const approval={...f.proposal,approvalDigest:preview.approvalDigest};
    const result=await repo.commitCorrection(approval,f.auth);
    assert.equal(result.status,"committed");if(result.status!=="committed")assert.fail();
    const next=JSON.parse(result.checkpoint.snapshot.json) as WorldSnapshot;
    assert.equal(next.entities.find(e=>e.id===f.home.id)?.name,"Harbor");
    assert.equal(next.canonRegistry?.identities.find(e=>e.entityId===f.home.id)?.establishedName,"Old Harbor");
    const audit=next.canonRegistry!.corrections![0]!;
    assert.equal(audit.before,"Old Harbor");assert.equal(audit.after,"Harbor");assert.equal(audit.playerId,f.player.id);assert.equal(audit.principalId,f.auth.principalId);
    assert.equal(audit.approvalDigest,preview.approvalDigest);
    const restored=WorldState.fromSnapshot(next);
    assert.equal(restored.routes.getDuration(f.home.id,f.peer.id),60);
    assert.equal(restored.getPlayer()?.locationId,f.home.id);
    assert.deepEqual(next.clock,f.raw.clock);assert.deepEqual(next.random,f.raw.random);assert.deepEqual(next.events,f.raw.events);
    assert.deepEqual(await repo.load(scope,0),root);
    const ledger=await repo.loadCommand(scope,correctionCommandId(f.proposal));
    const payload=JSON.parse(ledger!.records[0]!.payloadJson);
    assert.deepEqual(payload.audit,audit);assert.ok(payload.referenceInventory.some((r:{section:string;idMatches:number})=>r.section==="routes"&&r.idMatches>0));
    db.close();db=new DatabaseSync(path);repo=new SqliteCampaignRepository(db);
    assert.equal((await repo.commitCorrection(approval,f.auth)).status,"already_committed");
    const secondProposal={...f.proposal,proposalId:"fix-spelling",expectedRevision:1,newName:"Harbour"};
    const second=prepareCorrection((await repo.load(scope))!,secondProposal,f.auth);
    assert.equal(second.preview.before,"Harbor");
    assert.equal((await repo.commitCorrection({...secondProposal,approvalDigest:second.preview.approvalDigest},f.auth)).status,"committed");
    assert.equal((await repo.commitCorrection(approval,f.auth)).status,"already_committed");
    const head=JSON.parse((await repo.load(scope))!.snapshot.json) as WorldSnapshot;
    assert.deepEqual(head.canonRegistry?.corrections?.map(c=>[c.before,c.after]),[["Old Harbor","Harbor"],["Harbor","Harbour"]]);
    assert.equal((await repo.load(scope))?.revision,2);
    // A later ordinary gameplay checkpoint retains the immutable correction chain.
    assert.equal((await repo.commit(ordinary(WorldState.fromSnapshot(head).exportSnapshot(),2,"ordinary"))).status,"committed");
    const altered=structuredClone(head);altered.canonRegistry!.corrections![0]!.reason="changed history";
    await assert.rejects(repo.commit(ordinary(altered,3,"rewrite")),/authorization/);
    const branch=await repo.fork({...scope,timelineId:"before",parentTimelineId:"main",forkRevision:0});
    assert.deepEqual(JSON.parse(branch.snapshot.json),f.raw);
    const later=await repo.fork({...scope,timelineId:"after",parentTimelineId:"main",forkRevision:2});
    assert.deepEqual(JSON.parse(later.snapshot.json).canonRegistry,head.canonRegistry);
    assert.deepEqual(auditLedgerCompleteness(db).problems,[],"corrections and forks keep the ledger complete (decision 005)");
  }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});

test("correction previews reject hidden and conflicting targets, stale approvals and changed authority",async()=>{
  const db=new DatabaseSync(":memory:"),f=world();
  try{
    const repo=new SqliteCampaignRepository(db),root=await init(repo,f.raw);
    assert.throws(()=>prepareCorrection(root,{...f.proposal,entityId:f.peer.id},f.auth),rejected("infeasible"));
    assert.throws(()=>prepareCorrection(root,{...f.proposal,newName:" NORTH   MARSH".trim()},f.auth),rejected("infeasible"));
    assert.throws(()=>prepareCorrection(root,{...f.proposal,timelineId:"elsewhere"},f.auth),rejected("scope_mismatch"));
    assert.throws(()=>prepareCorrection(root,f.proposal,{...f.auth,role:"model" as "player"}),rejected("scope_mismatch"));
    const {preview}=prepareCorrection(root,f.proposal,f.auth);
    await assert.rejects(repo.commitCorrection({...f.proposal,approvalDigest:preview.approvalDigest},{...f.auth,principalId:"different-player-credential"}),rejected("approval_mismatch"));
    assert.equal((await repo.commit(ordinary(f.raw,0,"advance-revision"))).status,"committed");
    assert.equal((await repo.commitCorrection({...f.proposal,approvalDigest:preview.approvalDigest},f.auth)).status,"revision_conflict");
    assert.equal((await repo.load(scope))?.revision,1);
    const e=Expedition.start(),snap=e.checkpoint();
    const demo={...scope,revision:0,snapshot:envelope(snap)};
    assert.throws(()=>prepareCorrection(demo,{...f.proposal,entityId:e.stops.store},{...f.auth,playerId:e.playerId}),rejected("infeasible"));
  }finally{db.close();}
});

test("HTTP correction endpoints and terminal require separate player consent and do not reveal administrative audit to a model",async()=>{
  const db=new DatabaseSync(":memory:"),f=world(),repo=new SqliteCampaignRepository(db);
  await init(repo,f.raw);
  const player=generateCredential(),model=generateCredential(),admin=generateCredential();
  const auth=new TokenAuthenticator([
    {tokenDigest:player.tokenDigest,principal:{...scope,principalId:"player",role:"player",playerId:f.player.id}},
    {tokenDigest:model.tokenDigest,principal:{...scope,principalId:"model",role:"model",playerId:f.player.id}},
    {tokenDigest:admin.tokenDigest,principal:{...scope,principalId:"admin",role:"admin"}}
  ]);
  const server=createGatewayServer({repository:repo,auth,proposals:new SqliteProposalStore(db),inspector:new AdminInspector(repo,new CampaignHistoryReader(db))});
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const address=server.address();assert.ok(address&&typeof address!=="string");
  const base=`http://127.0.0.1:${address.port}`;
  async function call(path:string,token:string,body:unknown){
    const response=await fetch(base+"/v1/"+path,{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify(body)});
    return {status:response.status,result:(await response.json() as {result:Record<string,unknown>}).result};
  }
  try{
    const previewBody={version:1,kind:"correction_preview",...f.proposal};
    assert.equal((await call("correction/preview",model.token,previewBody)).status,403);
    assert.equal((await call("correction/preview",admin.token,previewBody)).status,403);
    assert.equal((await call("correction/preview",player.token,{...previewBody,playerId:f.player.id})).status,400);
    const p=await PlayerApprovalClient.connect(base,player.token),m=await ModelGatewayClient.connect(base,model.token);
    const preview=await p.previewCorrection(f.home.id,"Harbor",f.proposal.reason,0,"preview");
    await assert.rejects(p.applyCorrection({...preview.proposal,approvalDigest:"f".repeat(64)}),clientRejected("approval_mismatch"));
    assert.equal((await call("correction/apply",model.token,{version:1,kind:"correction_apply",...preview.proposal,approvalDigest:preview.approvalDigest})).status,403);
    const output:string[]=[];
    const cmd="correct "+JSON.stringify({entityId:f.home.id,newName:"Harbor",reason:f.proposal.reason});
    const run=async(inputs:string[])=>runConnectedPlay(m,p,{read:async()=>inputs.shift(),write:line=>output.push(line)});
    await run([cmd,"NO","quit"]);
    assert.equal((await repo.load(scope))?.revision,0);assert.ok(output.some(l=>l.includes("not authorized")));
    await run([cmd,"CORRECT","quit"]);
    assert.equal((await repo.load(scope))?.revision,1);
    const retry=output.find(l=>l.startsWith("Retain for retry-correction: "))!.slice("Retain for retry-correction: ".length);
    await run(["retry-correction "+retry,"CORRECT","quit"]);
    assert.ok(output.some(l=>l.includes("already_committed")));
    const visible=await m.query({kind:"status"});
    assert.ok(visible.view.facts.some(v=>v.text==="Current location: Harbor."));
    assert.ok(!JSON.stringify(visible).includes("PRIVATE SOURCE"));assert.ok(!JSON.stringify(visible).includes("referenceInventory"));assert.ok(!JSON.stringify(visible).includes(f.proposal.reason));
    const adminHistory=await call("admin/history",admin.token,{...scope,version:1,kind:"admin_history",query:{topic:"canon-correction"}});
    assert.equal(adminHistory.status,200);assert.ok(JSON.stringify(adminHistory).includes("referenceInventory"));
  }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));db.close();}
});

test("legacy correction materializes old provenance and rolls back snapshot, identity projection and audit together if history write fails",async()=>{
  const db=new DatabaseSync(":memory:"),f=world();
  try{
    const repo=new SqliteCampaignRepository(db);
    delete f.raw.canonRegistry;
    const root=await init(repo,f.raw),preview=prepareCorrection(root,f.proposal,f.auth).preview;
    const approval={...f.proposal,approvalDigest:preview.approvalDigest};
    db.exec("CREATE TRIGGER reject_correction_test BEFORE INSERT ON history WHEN NEW.topic='canon-correction' BEGIN SELECT RAISE(ABORT,'test failure'); END");
    await assert.rejects(repo.commitCorrection(approval,f.auth),/test failure/);
    assert.deepEqual(await repo.load(scope),root);
    assert.equal(await repo.loadCommand(scope,correctionCommandId(f.proposal)),null);
    assert.equal(db.prepare("SELECT name FROM entities WHERE entity_id=?").get(f.home.id)?.name,"Old Harbor");
    db.exec("DROP TRIGGER reject_correction_test");
    assert.equal((await repo.commitCorrection(approval,f.auth)).status,"committed");
    const head=JSON.parse((await repo.load(scope))!.snapshot.json) as WorldSnapshot;
    assert.equal(head.canonRegistry?.identities.find(r=>r.entityId===f.home.id)?.establishedName,"Old Harbor");
    assert.deepEqual(head.canonRegistry?.identities.find(r=>r.entityId===f.home.id)?.origin,{kind:"checkpoint"});
    assert.equal(head.canonRegistry?.corrections?.length,1);
    const original=JSON.parse((await repo.load(scope,0))!.snapshot.json) as WorldSnapshot;
    assert.equal(original.canonRegistry,undefined);
  }finally{db.close();}
});
