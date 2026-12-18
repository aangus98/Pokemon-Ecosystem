import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { validateAtlas,seedAtlas,atlasEntityId,addOriginalPlace,REGION_IDS } from "../engine/geography.js";
import type { AtlasDefinition } from "../engine/geography.js";
import { WorldState } from "../saves/worldstate.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType } from "../engine/types.js";
import { canonBaseline,extendCanon } from "../engine/canon.js";
import { SqliteCampaignRepository } from "../saves/persistence/sqlite-repository.js";
import { inspectSnapshot } from "../saves/persistence/contracts.js";

const atlas=JSON.parse(readFileSync(new URL("../data/region-atlas.json",import.meta.url),"utf8")) as AtlasDefinition;
function newWorld(){return new WorldState({name:"Nine Regions",startDate:"2031-01-01T00:00:00Z",seed:"nine-regions"});}
test("initial atlas covers nine named regional roots with stable 103 unique geographic identities",()=>{
  const index=validateAtlas(atlas);
  assert.equal(index.roots.length,9);
  assert.equal(atlas.places.length,103);
  for(const region of REGION_IDS){
    assert.equal(index.place(`region:${region}`)?.name.toLowerCase(),region);
    assert.equal(index.regionOf(`region:${region}`),region);
    assert.ok(index.children(`region:${region}`).length>=8);
  }
  assert.equal(index.regionOf("settlement:sinnoh:sandgem-town"),"sinnoh");
  assert.deepEqual(index.ancestry("settlement:sinnoh:sandgem-town").map(p=>p.name),["Sandgem Town","Sinnoh"]);
  assert.equal(index.regionOf("missing"),undefined);
  assert.equal(index.place("missing"),undefined);
  assert.equal(atlasEntityId("region:kanto"),atlasEntityId("region:kanto"));
  assert.notEqual(atlasEntityId("region:kanto"),atlasEntityId("region:johto"));
});
test("seed all nine regions without creating paths, promotions, NPCs or economic state",()=>{
  const w=newWorld(),ids=seedAtlas(w,atlas);
  assert.equal(ids.size,103);
  assert.equal(w.entities.getAll().length,103);
  for(const region of REGION_IDS){
    const e=w.entities.get(ids.get(`region:${region}`)!);
    assert.equal(e?.type,EntityType.LOCATION);
    assert.equal(e?.locationId,null);
  }
  assert.equal(w.entities.get(ids.get("settlement:sinnoh:sandgem-town")!)?.locationId,ids.get("region:sinnoh"));
  assert.equal(w.routes.exportSnapshot().length,0);
  assert.equal(w.getPlayerId(),null);
  const canon=canonBaseline(w.entities.getAll(),w.getTime());
  assert.equal(canon.identities.length,103);
  assert.ok(canon.identities.every(x=>x.origin.kind==="checkpoint"&&x.layer==="campaign"));
  assert.throws(()=>seedAtlas(w,atlas),/empty geography/);
});
test("original settlements nest inside authored regions with durable IDs and established canon history",()=>{
  const w=newWorld(),ids=seedAtlas(w,atlas);
  const original=addOriginalPlace(w,{parentId:ids.get("region:johto")!,slug:"north-crossing",name:"North Crossing",kind:"settlement"});
  assert.equal(original.type,EntityType.LOCATION);
  assert.equal(original.locationId,ids.get("region:johto"));
  assert.ok(!w.routes.exportSnapshot().some(r=>r.destinationId===original.id));
  assert.throws(()=>addOriginalPlace(w,{parentId:ids.get("region:johto")!,slug:"another",name:"NORTH   CROSSING",kind:"settlement"}),/duplicate sibling/);
  assert.throws(()=>addOriginalPlace(w,{parentId:ids.get("region:johto")!,slug:"north-crossing",name:"Another name",kind:"settlement"}),/already exists/);
  assert.throws(()=>addOriginalPlace(w,{parentId:"not-a-place",slug:"new-town",name:"New Town",kind:"settlement"}),/active place parent/);
  assert.throws(()=>addOriginalPlace(w,{parentId:ids.get("region:johto")!,slug:"danger",name:"Danger",kind:"region" as never}),/Invalid original/);
  const s=new SimulationCoordinator(w),saved=s.checkpoint();
  assert.deepEqual(SimulationCoordinator.fromSnapshot(saved).checkpoint(),saved);
  const old=canonBaseline(saved.entities.filter(e=>e.id!==original.id),0);
  const extended=extendCanon(old,saved.entities,0,"create-original");
  assert.equal(extended.identities.find(x=>x.entityId===original.id)?.origin.kind,"engine");
  assert.equal(extended.history.at(-1)?.entityId,original.id);
});
test("malformed geography rejects missing parents, cycles, wrong roots, collisions and unsupported profiles",()=>{
  const changed=(fn:(items:AtlasDefinition["places"])=>unknown)=>{
    const value=structuredClone(atlas) as {version:1;places:any[]};
    fn(value.places);return value;
  };
  assert.throws(()=>validateAtlas(changed(p=>{p[10].parentId="region:missing";})),/missing parent/);
  assert.throws(()=>validateAtlas(changed(p=>{p[10].parentId=p[11].id;p[11].parentId=p[10].id;})),/cycle/);
  assert.throws(()=>validateAtlas(changed(p=>{p[1].name="Viridian City";})),/duplicate sibling/);
  assert.throws(()=>validateAtlas(changed(p=>{p[0].id="region:other";})),/nine established/);
  assert.throws(()=>validateAtlas(changed(p=>{p[3].habitatProfileId="estuary";})),/Habitat profile/);
  assert.throws(()=>validateAtlas(changed(p=>{p[3].unexpected=true;})),/fields/);
  assert.throws(()=>validateAtlas(changed(p=>{p.push({...p[1]});})),/duplicate atlas/);
  assert.throws(()=>atlasEntityId("../escape"),/Invalid geographic ID/);
});
test("atlas seeding rejects existing geography and ID collision before writing any new entity",()=>{
  const w=newWorld();
  w.entities.create({name:"Home Base",type:EntityType.LOCATION,currentTime:0});
  const original=w.entities.export();
  assert.throws(()=>seedAtlas(w,atlas),/empty geography/);
  assert.deepEqual(w.entities.export(),original);
  const other=newWorld();
  const fake=other.entities.create({name:"Scout",type:EntityType.HUMAN,currentTime:0});
  other.entities.register({...fake,id:atlasEntityId("region:kanto")});
  const prior=other.entities.export();
  assert.throws(()=>seedAtlas(other,atlas),/ID collides/);
  assert.deepEqual(other.entities.export(),prior);
});
test("SQL checkpoints and timeline forks keep geography identities and original settlements stable",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const repo=new SqliteCampaignRepository(db),w=newWorld(),ids=seedAtlas(w,atlas);
    const player=w.entities.create({name:"Geographer",type:EntityType.HUMAN,locationId:ids.get("settlement:sinnoh:sandgem-town"),currentTime:0});
    w.setPlayer(player.id);
    const initial=new SimulationCoordinator(w).checkpoint();
    const scope={campaignId:"atlas",timelineId:"main"};
    await repo.initialize({...scope,name:"Geography",snapshot:inspectSnapshot(JSON.stringify(initial))});
    const created=addOriginalPlace(w,{parentId:ids.get("region:sinnoh")!,slug:"riverholm",name:"Riverholm",kind:"settlement"});
    const changed=new SimulationCoordinator(w).checkpoint();
    const result=await repo.commit({...scope,expectedRevision:0,commandId:"create-riverholm",snapshot:inspectSnapshot(JSON.stringify(changed)),
      sources:[{sourceId:"geography-test",locator:"test:atlas"}],
      history:[{kind:"state_change",sourceId:"geography-test",correlationId:"create-riverholm",simulationTime:0,actorId:player.id,entityIds:[created.id],payloadJson:JSON.stringify({id:created.id})}]});
    assert.equal(result.status,"committed");
    const head=(await repo.load(scope))!;
    assert.deepEqual(SimulationCoordinator.fromSnapshot(JSON.parse(head.snapshot.json)).checkpoint(),changed);
    const fork=await repo.fork({...scope,timelineId:"pre-extension",parentTimelineId:"main",forkRevision:0});
    assert.equal(JSON.parse(fork.snapshot.json).entities.some((e:{id:string})=>e.id===created.id),false);
    assert.equal((await repo.load(scope))?.revision,1);
    assert.equal(w.entities.get(ids.get("region:sinnoh")!)?.name,"Sinnoh");
  }finally{db.close();}
});
