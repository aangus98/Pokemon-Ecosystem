import assert from "node:assert/strict";
import {test} from "node:test";
import {DatabaseSync} from "node:sqlite";
import {WorldState} from "../saves/worldstate.js";
import {EntityType} from "../engine/types.js";
import {SimulationCoordinator} from "../engine/simulation.js";
import {createPlayerCharacter} from "../engine/character-creation.js";
import {createReviewedCharacter,parseStartingRequest,reviewStartingCircumstances} from "../engine/character-validation.js";
import {SqliteCampaignRepository} from "../saves/persistence/sqlite-repository.js";
import {inspectSnapshot} from "../saves/persistence/contracts.js";
function fixture(){
 const w=new WorldState({name:"Character review",startDate:"2030-01-01T08:00:00Z",seed:55});
 const place=w.entities.create({name:"Village",type:EntityType.LOCATION,currentTime:0});
 const item=w.entities.create({name:"Field Notebook",type:EntityType.ITEM,currentTime:0});
 const researcher=w.entities.create({name:"Dr. Sato",type:EntityType.HUMAN,locationId:place.id,currentTime:0});
 const institute=w.entities.create({name:"Survey Institute",type:EntityType.INSTITUTION,locationId:place.id,currentTime:0});
 const draft={name:"Jordan",startingLocationId:place.id,upbringing:"I grew up around woods.",
  background:"I spent a year traveling.",occupation:"Director of the survey institute",
  ambitions:["Learn more about habitats"],relationships:["I know Dr. Sato."]};
 const policy={version:1 as const,coinBudget:150,maxItemTypes:2,maxItemQuantity:3,allowedItemIds:[item.id]};
 const request={version:1 as const,coins:75,items:[{itemId:item.id,quantity:2}],
   positionClaims:[{institutionId:institute.id,title:"Institute director"}],
   relationshipClaims:[{otherId:researcher.id,description:"Mentor and close friend"}]};
 return {w,place,item,researcher,institute,draft,policy,request};
}
test("explicit review grants bounded assets but does not grant jobs, authority, NPC promises or Pokémon",()=>{
 const {w,draft,policy,request,item}=fixture();
 const before=reviewStartingCircumstances(w,draft,request,policy);
 assert.equal(before.unresolvedClaims.length,2);
 assert.equal(w.getPlayerId(),null);
 const {profile,review}=createReviewedCharacter(w,draft,request,policy);
 assert.equal(w.getPlayerId(),profile.entityId);
 assert.equal(w.economy.getWallet(profile.entityId).balance,75);
 assert.equal(w.economy.getItemQuantity(profile.entityId,item.id),2);
 assert.deepEqual(review.approvedItems,request.items);
 assert.deepEqual(review.unresolvedClaims.map(x=>x.type),["position","relationship"]);
 assert.deepEqual(w.relationships.exportSnapshot().promises,[]);
 assert.equal(w.entities.getByType(EntityType.POKEMON).length,0);
 assert.equal(w.jobs.exportSnapshot().length,0);
 assert.deepEqual(SimulationCoordinator.fromSnapshot(new SimulationCoordinator(w).checkpoint()).checkpoint(),
   new SimulationCoordinator(w).checkpoint());
});
test("arbitrary occupations and backgrounds survive even when benefits are denied",()=>{
 for(const occupation of ["Champion","Pokémon Trainer","Homeless traveler","Gym Leader","Farmer","Professor"]){
   const {w,draft,policy,request}=fixture();
   assert.throws(()=>reviewStartingCircumstances(w,{...draft,occupation},{...request,coins:151},policy),/exceed/);
   assert.equal(w.getPlayerId(),null);
   const {profile}=createReviewedCharacter(w,{...draft,occupation},{version:1,coins:0,items:[]},policy);
   assert.equal(profile.occupation,occupation);
   assert.equal(w.economy.getWallet(profile.entityId).balance,0);
 }
});
test("unknown assets, forged claims, malformed requests and disabled economy fail without changing a world",()=>{
 const variants=(f:ReturnType<typeof fixture>)=>[
   [{...f.request,coins:151},f.policy],
   [{...f.request,items:[{itemId:f.item.id,quantity:4}]},f.policy],
   [{...f.request,items:[{itemId:"forged-item",quantity:1}]},f.policy],
   [{...f.request,items:[{itemId:f.item.id,quantity:2},{itemId:f.item.id,quantity:1}]},f.policy],
   [{...f.request,positionClaims:[{institutionId:f.researcher.id,title:"Director"}]},f.policy],
   [{...f.request,relationshipClaims:[{otherId:f.institute.id,description:"Best friend"}]},f.policy],
   [{...f.request,admin:true},f.policy],
   [f.request,{...f.policy,allowedItemIds:["missing"]}]
 ] as const;
 for(let i=0;i<8;i++){
   const f=fixture(),snapshot=new SimulationCoordinator(f.w).checkpoint();
   const [request,policy]=variants(f)[i]!;
   assert.throws(()=>createReviewedCharacter(f.w,f.draft,request,policy));
   assert.deepEqual(new SimulationCoordinator(f.w).checkpoint(),snapshot);
 }
 assert.throws(()=>parseStartingRequest({version:1,coins:-1,items:[]}),/Invalid/);
 const w=new WorldState({name:"No economy",startDate:"2030-01-01T08:00:00Z",configuration:{modules:{
   version:1,enabled:{core:1,routes:1,knowledge:1}
 }}});
 const place=w.entities.create({name:"Outpost",type:EntityType.LOCATION,currentTime:0});
 const draft={name:"Scholar",startingLocationId:place.id,upbringing:"Rural childhood",background:"Reader",occupation:"Scholar",ambitions:["Study"]};
 assert.throws(()=>createReviewedCharacter(w,draft,{version:1,coins:1,items:[]},
   {version:1,coinBudget:5,maxItemTypes:0,maxItemQuantity:0,allowedItemIds:[]}),/economy/);
 assert.equal(w.getPlayerId(),null);
});
test("saved review remains stable across travel, consumption and future NPC changes",()=>{
 const {w,draft,policy,request,item,place}=fixture();
 const {profile,review}=createReviewedCharacter(w,draft,request,policy);
 w.economy.consumeItem(profile.entityId,item.id,1);
 w.economy.debit(profile.entityId,25);
 const elsewhere=w.entities.create({name:"Forest",type:EntityType.LOCATION,currentTime:0});
 w.entities.move(profile.entityId,elsewhere.id,0);
 const snapshot=new SimulationCoordinator(w).checkpoint();
 assert.equal(snapshot.startingReview?.approvedCoins,75);
 assert.deepEqual(snapshot.startingReview,review);
 const copy=SimulationCoordinator.fromSnapshot(snapshot);
 assert.deepEqual(copy.checkpoint(),snapshot);
 assert.equal(copy.world.economy.getWallet(profile.entityId).balance,50);
 const forged=structuredClone(snapshot);
 (forged.startingReview as unknown as {playerId:string}).playerId="impostor";
 assert.throws(()=>SimulationCoordinator.fromSnapshot(forged),/owner/);
 assert.equal(w.entities.get(place.id)?.name,"Village");
});
test("repository protects immutable review and historical fork; legacy unreviewed characters still work",async()=>{
 const db=new DatabaseSync(":memory:");
 try{
   const {w,draft,policy,request}=fixture(),{profile}=createReviewedCharacter(w,draft,request,policy);
   const repo=new SqliteCampaignRepository(db),scope={campaignId:"review",timelineId:"main"};
   const start=new SimulationCoordinator(w).checkpoint();
   await repo.initialize({...scope,name:"Review",snapshot:inspectSnapshot(JSON.stringify(start))});
   const updated=structuredClone(start),entity=updated.entities.find(x=>x.id===profile.entityId)!;
   entity.updatedAt=0;
   const source={sourceId:"test-review",locator:"test:review"};
   const history=[{kind:"state_change" as const,simulationTime:0,sourceId:source.sourceId,correlationId:"ordinary",payloadJson:"{}"}];
   const changed=structuredClone(updated);
   (changed.startingReview as unknown as {approvedCoins:number}).approvedCoins=149;
   await assert.rejects(repo.commit({...scope,expectedRevision:0,commandId:"change",snapshot:inspectSnapshot(JSON.stringify(changed)),
      sources:[source],history}),/Starting allocations and review cannot change/);
   assert.equal((await repo.load(scope))?.revision,0);
   const next=await repo.commit({...scope,expectedRevision:0,commandId:"ordinary",snapshot:inspectSnapshot(JSON.stringify(updated)),
     sources:[source],history});
   assert.equal(next.status,"committed");
   const fork=await repo.fork({...scope,timelineId:"original",parentTimelineId:"main",forkRevision:0});
   assert.deepEqual(JSON.parse(fork.snapshot.json).startingReview,start.startingReview);
   const second=new WorldState({name:"Legacy-style",startDate:"2030-01-01T00:00:00Z"});
   const location=second.entities.create({name:"Town",type:EntityType.LOCATION,currentTime:0});
   createPlayerCharacter(second,{name:"A",startingLocationId:location.id,upbringing:"Home",background:"Travel",occupation:"Explorer",ambitions:["Explore"]});
   assert.equal(new SimulationCoordinator(second).checkpoint().startingReview,undefined);
 }finally{db.close();}
});
