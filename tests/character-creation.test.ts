import assert from "node:assert/strict";
import {test} from "node:test";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {WorldState} from "../saves/worldstate.js";
import {EntityStatus,EntityType} from "../engine/types.js";
import {SimulationCoordinator} from "../engine/simulation.js";
import {seedAtlas,atlasEntityId} from "../engine/geography.js";
import type {AtlasDefinition} from "../engine/geography.js";
import {createPlayerCharacter,parseCharacterDraft} from "../engine/character-creation.js";
import {SqliteCampaignRepository} from "../saves/persistence/sqlite-repository.js";
import {inspectSnapshot} from "../saves/persistence/contracts.js";
import {Expedition} from "../scenarios/expedition.js";

const atlas=JSON.parse(readFileSync(new URL("../data/region-atlas.json",import.meta.url),"utf8")) as AtlasDefinition;
function world(){const w=new WorldState({name:"Character Origins",startDate:"2030-01-01T00:00:00Z",seed:"character-draft"});seedAtlas(w,atlas);return w;}
const start=atlasEntityId("settlement:sinnoh:sandgem-town");
const home=atlasEntityId("settlement:johto:new-bark-town");
const draft={
 name:"Morgan Field",preferredName:"Mory",pronouns:"they/them",
 ageYears:25,startingLocationId:start,hometownId:home,
 upbringing:"Raised near an agricultural village, frequently visiting wetland habitats.",
 background:"A self-taught botanist who left the family farm after a harsh winter.",
 occupation:"Seasonal ecological researcher",
 ambitions:["Map habitat changes","Eventually open a community research center"],
 relationships:["A sibling works in Johto","Mentored by a local farmer"]
};
test("player can create a freeform non-Trainer human with persistent background and starting place",()=>{
 const w=world(),profile=createPlayerCharacter(w,draft);
 const player=w.getPlayer()!;
 assert.equal(profile.entityId,player.id);
 assert.equal(profile.version,1);
 assert.equal(player.locationId,start);
 assert.equal(w.entities.getByType(EntityType.HUMAN).length,1);
 assert.equal(w.entities.getByType(EntityType.POKEMON).length,0);
 assert.equal(w.economy.getWallet(player.id).balance,0);
 assert.equal(w.getCharacterProfile()?.occupation,"Seasonal ecological researcher");
 assert.equal(w.getCharacterProfile()?.background,draft.background);
 const before=w.getCharacterProfile()!;
 (before.ambitions as string[]).push("Unapproved");
 assert.deepEqual(w.getCharacterProfile()?.ambitions,draft.ambitions);
 assert.throws(()=>createPlayerCharacter(w,draft),/already has a player/);
 const snap=new SimulationCoordinator(w).checkpoint();
 assert.deepEqual(SimulationCoordinator.fromSnapshot(snap).checkpoint(),snap);
});
test("freeform occupations and relationships never grant NPC consent, privileges or mechanical assets",()=>{
 for(const occupation of ["Student","Pokémon Trainer","Gym Leader","Historian","Doctor","Ferry Captain","Unemployed","Farmer"]){
   const w=world(),created=createPlayerCharacter(w,{...draft,occupation});
   assert.equal(created.occupation,occupation);
   assert.equal(w.economy.getWallet(created.entityId).balance,0);
   assert.equal(w.entities.getByType(EntityType.POKEMON).length,0);
   assert.equal(w.entities.getByType(EntityType.BUSINESS).length,0);
   assert.equal(w.relationships.exportSnapshot().promises.length,0);
 }
});
test("malformed drafts and invalid or inactive start places leave world unchanged",()=>{
 const variants=[{...draft,name:""},{...draft,startingLocationId:"nonexistent"},
   {...draft,ambitions:[]},{...draft,occupation:""},{...draft,ageYears:-1},
   {...draft,admin:true},{...draft,ambitions:["Same","Same"]},
   {...draft,relationships:["\u0000"]},{...draft,hometownId:"nonexistent"}];
 for(const input of variants){
   const w=world(),before=new SimulationCoordinator(w).checkpoint();
   assert.throws(()=>createPlayerCharacter(w,input));
   assert.deepEqual(new SimulationCoordinator(w).checkpoint(),before);
   assert.equal(w.getPlayerId(),null);
 }
 const w=world();w.entities.setStatus(start,EntityStatus.INACTIVE,0);
 assert.throws(()=>createPlayerCharacter(w,draft),/unavailable/);
});
test("changing current location, display name and original home accessibility does not rewrite historical character origin",()=>{
 const w=world(),profile=createPlayerCharacter(w,draft);
 const destination=atlasEntityId("settlement:sinnoh:jubilife-city");
 w.entities.move(profile.entityId,destination,0);
 w.entities.update(profile.entityId,{name:"Morgan Fitzgerald"},0);
 w.entities.setStatus(home,EntityStatus.INACTIVE,0);
 const saved=new SimulationCoordinator(w).checkpoint();
 assert.deepEqual(SimulationCoordinator.fromSnapshot(saved).checkpoint(),saved);
 assert.equal(saved.characterProfile?.name,"Morgan Field");
 assert.equal(saved.characterProfile?.hometownId,home);
 const altered=structuredClone(saved);(altered.characterProfile as unknown as {entityId:string}).entityId="different-person";
 assert.throws(()=>SimulationCoordinator.fromSnapshot(altered),/does not match/);
 const absent=structuredClone(saved);delete absent.characterProfile;
 assert.equal(SimulationCoordinator.fromSnapshot(absent).checkpoint().characterProfile,undefined);
 assert.equal(SimulationCoordinator.fromSnapshot(saved).world.getPlayer()?.name,"Morgan Fitzgerald");
});
test("SQL persistence and forks protect original backstory while ordinary movement remains possible",async()=>{
 const db=new DatabaseSync(":memory:");
 try{
  const w=world(),profile=createPlayerCharacter(w,draft),repo=new SqliteCampaignRepository(db);
  const scope={campaignId:"character",timelineId:"main"};
  const initial=new SimulationCoordinator(w).checkpoint();
  await repo.initialize({...scope,name:"Origins",snapshot:inspectSnapshot(JSON.stringify(initial))});
  const destination=atlasEntityId("settlement:sinnoh:jubilife-city");
  w.entities.move(profile.entityId,destination,0);
  const moved=new SimulationCoordinator(w).checkpoint();
  const source={sourceId:"character-test",locator:"test:origin"};
  const history=[{kind:"state_change" as const,sourceId:source.sourceId,correlationId:"move",simulationTime:0,actorId:profile.entityId,payloadJson:"{}"}];
  const commit=await repo.commit({...scope,commandId:"move",expectedRevision:0,
    snapshot:inspectSnapshot(JSON.stringify(moved)),sources:[source],history});
  assert.equal(commit.status,"committed");
  const changed=structuredClone(moved);(changed.characterProfile as unknown as {background:string}).background="Forged origin";
  await assert.rejects(repo.commit({...scope,commandId:"forge",expectedRevision:1,
    snapshot:inspectSnapshot(JSON.stringify(changed)),sources:[source],
    history:[{...history[0]!,correlationId:"forge"}]}),/origin cannot change/);
  assert.equal((await repo.load(scope))?.revision,1);
  const fork=await repo.fork({...scope,timelineId:"before-move",parentTimelineId:"main",forkRevision:0});
  assert.deepEqual(JSON.parse(fork.snapshot.json).characterProfile,profile);
  assert.equal(JSON.parse(fork.snapshot.json).entities.find((e:{id:string})=>e.id===profile.entityId).locationId,start);
 }finally{db.close();}
});
test("legacy campaigns without a character profile retain their old snapshots and are not changed",()=>{
 const expedition=Expedition.start(),raw=expedition.checkpoint();
 assert.equal(raw.characterProfile,undefined);
 assert.deepEqual(Expedition.fromSnapshot(raw).checkpoint(),raw);
});
