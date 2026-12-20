import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { validateAtlas,seedAtlas,addOriginalPlace } from "../engine/geography.js";
import type { AtlasDefinition } from "../engine/geography.js";
import { createReviewedCharacter } from "../engine/character-validation.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType } from "../engine/types.js";
import { TIME } from "../engine/clock.js";
import { WorldState } from "../saves/worldstate.js";
import { canonBaseline } from "../engine/canon.js";
import { Expedition } from "../scenarios/expedition.js";
import { TransactionalGateway } from "../engine/gateway/executor.js";
import type { GatewayProposal,PlayerIntent } from "../engine/gateway/contracts.js";
import type { WorldSnapshot } from "../saves/worldstate.js";
import { SqliteCampaignRepository } from "../saves/persistence/sqlite-repository.js";
import { inspectSnapshot } from "../saves/persistence/contracts.js";

// Closes the II.4 acceptance debt: places below settlements, persistent
// businesses, established characters and campaign-defined starting budgets.
// Every name here is synthetic test data.
const atlas=JSON.parse(readFileSync(new URL("../data/region-atlas.json",import.meta.url),"utf8")) as AtlasDefinition;
const TOWN="settlement:sinnoh:sandgem-town";
const scope={campaignId:"ii4-closure",timelineId:"main"};
function newWorld(){return new WorldState({name:"II.4 closure",startDate:"2031-03-01T08:00:00Z",seed:"ii4-closure"});}
function quarter(w:WorldState){
  const ids=seedAtlas(w,atlas),town=ids.get(TOWN)!;
  const district=addOriginalPlace(w,{parentId:town,slug:"harbour-quarter",name:"Harbour Quarter",kind:"district"});
  const property=addOriginalPlace(w,{parentId:district.id,slug:"lot-7",name:"Lot Seven",kind:"property"});
  const building=addOriginalPlace(w,{parentId:property.id,slug:"chandlery",name:"Chandlery Hall",kind:"building"});
  const office=addOriginalPlace(w,{parentId:building.id,slug:"back-office",name:"Back Office",kind:"site"});
  return {ids,town,district,property,building,office};
}
async function persist(w:WorldState,mutate:(w:WorldState)=>string[]){
  const db=new DatabaseSync(":memory:"),repo=new SqliteCampaignRepository(db);
  await repo.initialize({...scope,name:"Closure",snapshot:inspectSnapshot(JSON.stringify(new SimulationCoordinator(w).checkpoint()))});
  const touched=mutate(w),changed=new SimulationCoordinator(w).checkpoint();
  const result=await repo.commit({...scope,expectedRevision:0,commandId:"closure",snapshot:inspectSnapshot(JSON.stringify(changed)),
    sources:[{sourceId:"ii4-closure-test",locator:"test:ii4-closure"}],
    history:[{kind:"state_change",sourceId:"ii4-closure-test",correlationId:"closure",simulationTime:changed.clock.currentTime,entityIds:touched,payloadJson:"{}"}]});
  assert.equal(result.status,"committed");
  const head=(await repo.load(scope))!;
  db.close();
  const raw=JSON.parse(head.snapshot.json) as WorldSnapshot;
  return {raw,restored:SimulationCoordinator.fromSnapshot(raw).world,changed};
}

test("districts, properties, buildings and nested sites hang below settlements and survive SQL save and reload",async()=>{
  const w=newWorld(),q=quarter(w);
  const yard=addOriginalPlace(w,{parentId:q.property.id,slug:"yard",name:"Loading Yard",kind:"site"});
  const desk=addOriginalPlace(w,{parentId:q.office.id,slug:"strongroom",name:"Strongroom",kind:"site"});
  const park=addOriginalPlace(w,{parentId:q.district.id,slug:"green",name:"Quarter Green",kind:"landmark"});
  assert.deepEqual([q.district,q.property,q.building,q.office,yard,desk].map(p=>p.placeKind),["district","property","building","site","site","site"]);
  assert.equal(park.placeKind,undefined);
  // Nesting rules: no fine place directly in a region, no settlement inside a building.
  const region=q.ids.get("region:sinnoh")!;
  for(const [parentId,kind,why] of [
    [region,"district",/directly in a region/],[q.building.id,"property",/property cannot lie inside a building/],
    [q.office.id,"building",/building cannot lie inside a site/],[q.building.id,"settlement",/settlement, landmark or habitat cannot lie inside a building/],
    [q.property.id,"district",/district cannot lie inside a property/]] as const)
    assert.throws(()=>addOriginalPlace(w,{parentId,slug:"bad-"+kind,name:"Bad "+kind,kind}),why);
  assert.ok(!w.routes.exportSnapshot().some(r=>[q.district,q.property,q.building,q.office].some(p=>p.id===r.destinationId||p.id===r.originId)));
  const {raw,restored}=await persist(w,()=>[]);
  for(const p of [q.district,q.property,q.building,q.office,yard,desk])assert.deepEqual(restored.entities.get(p.id),p);
  // Ancestry reads back up to the region, unchanged by the save.
  const chain:string[]=[];let at:string|null=desk.id;
  while(at){chain.push(restored.entities.get(at)!.name);at=restored.entities.get(at)!.locationId;}
  assert.deepEqual(chain.slice(0,6),["Strongroom","Back Office","Chandlery Hall","Lot Seven","Harbour Quarter","Sandgem Town"]);
  assert.equal(chain.at(-1),"Sinnoh");
  // A hand-edited save that puts a settlement inside a building is refused on load.
  const forged=structuredClone(raw),moved=forged.entities.find(e=>e.id===park.id)!;
  moved.locationId=q.building.id;
  assert.throws(()=>SimulationCoordinator.fromSnapshot(forged),/cannot lie inside a building/);
  const mislabelled=structuredClone(raw);mislabelled.entities.find(e=>e.id===q.district.id)!.locationId=null;
  assert.throws(()=>SimulationCoordinator.fromSnapshot(mislabelled),/needs a parent place/);
});

test("an authored atlas can describe places below settlements, with the same nesting rules",()=>{
  const extra=(places:AtlasDefinition["places"])=>({version:1 as const,places:[...atlas.places,...places]});
  const ok=validateAtlas(extra([
    {id:"original:quay-district",parentId:TOWN,name:"Quay District",kind:"district",origin:"original",sourceId:"living-world-design-register"},
    {id:"original:quay-lot",parentId:"original:quay-district",name:"Quay Lot",kind:"property",origin:"original",sourceId:"living-world-design-register"},
    {id:"original:quay-store",parentId:"original:quay-lot",name:"Quay Store",kind:"building",origin:"original",sourceId:"living-world-design-register"}]));
  assert.deepEqual(ok.ancestry("original:quay-store").map(p=>p.kind).slice(0,4),["building","property","district","settlement"]);
  assert.throws(()=>validateAtlas(extra([{id:"original:loose",parentId:"region:sinnoh",name:"Loose Lot",kind:"property",origin:"original",sourceId:"living-world-design-register"}])),/directly in a region/);
  assert.throws(()=>validateAtlas(extra([
    {id:"original:hut",parentId:TOWN,name:"Hut",kind:"building",origin:"original",sourceId:"living-world-design-register"},
    {id:"original:hamlet",parentId:"original:hut",name:"Hamlet",kind:"settlement",origin:"original",sourceId:"living-world-design-register"}])),/cannot lie inside a building/);
  const w=newWorld();seedAtlas(w,{version:1,places:[...ok.roots,...atlas.places.filter(p=>p.parentId!==null),
    ...["original:quay-district","original:quay-lot","original:quay-store"].map(id=>ok.place(id)!)]});
  assert.ok(w.entities.getAll().some(e=>e.name==="Quay Store"&&e.placeKind==="building"));
});

test("a local business keeps its identity, ownership, office holders and premises across save and reload",async()=>{
  const w=newWorld(),q=quarter(w);
  const owner=w.entities.create({name:"Mira Holt",type:EntityType.HUMAN,locationId:q.building.id,currentTime:0}).id;
  const clerk=w.entities.create({name:"Tam Oduya",type:EntityType.HUMAN,locationId:q.office.id,currentTime:0}).id;
  w.setPlayer(owner);
  w.economy.openWallet(owner,2_000);w.economy.openWallet(clerk,50);
  const business=w.organizations.found({id:"holt-chandlery",name:"Holt Chandlery",kind:"company",seatId:q.building.id,leaderId:owner,leaderTitle:"Proprietor",
    offices:[{title:"Clerk",powers:["spend"]}]});
  const {raw,restored,changed}=await persist(w,world=>{
    world.organizations.appoint("holt-chandlery","Clerk",clerk,owner);
    world.organizations.hire("holt-chandlery",clerk,{role:"Counter clerk",wagePerWeek:40},owner);
    world.organizations.deposit("holt-chandlery",owner,1_500,"Opening capital");
    world.finance.registerParcel({id:"lot-seven",placeId:q.property.id,areaHa:0.4,use:"commercial",owner:"organization:holt-chandlery"});
    new SimulationCoordinator(world).advanceTo(10*TIME.DAY);
    return [business.entityId,q.property.id];
  });
  assert.deepEqual(raw,changed);
  const entity=restored.entities.get(business.entityId)!;
  assert.equal(entity.type,EntityType.BUSINESS);
  assert.equal(entity.name,"Holt Chandlery");
  assert.equal(entity.locationId,q.building.id);
  const org=restored.organizations.exportSnapshot().organizations.find(o=>o.id==="holt-chandlery")!;
  assert.equal(org.entityId,business.entityId);
  assert.equal(org.seatId,q.building.id);
  assert.deepEqual(org.offices.map(o=>[o.title,o.holderId]),[["Proprietor",owner],["Clerk",clerk]]);
  assert.equal(org.staff.find(s=>s.personId===clerk)?.role,"Counter clerk");
  assert.ok(org.treasury>0&&org.treasury<1_500,"a week of wages was paid out of the treasury");
  const parcel=restored.finance.exportSnapshot().parcels.find(p=>p.id==="lot-seven")!;
  assert.equal(parcel.owner,"organization:holt-chandlery");
  assert.equal(parcel.placeId,q.property.id);
  // A reloaded world is a full campaign: it keeps running and saving.
  const again=new SimulationCoordinator(restored);again.advanceTo(20*TIME.DAY);
  assert.equal(SimulationCoordinator.fromSnapshot(again.checkpoint()).world.entities.get(business.entityId)?.locationId,q.building.id);
});

test("an established, well-resourced character starts with assets, a credential, an office and a companion that all reload",async()=>{
  const w=newWorld(),q=quarter(w);
  const ration=w.entities.create({name:"Trail Ration",type:EntityType.ITEM,currentTime:0}).id;
  const chair=w.entities.create({name:"Prof. Ilse Varga",type:EntityType.HUMAN,locationId:q.building.id,currentTime:0}).id;
  const institute=w.organizations.found({id:"quay-institute",name:"Quay Field Institute",kind:"university",seatId:q.building.id,leaderId:chair,leaderTitle:"Chair",
    offices:[{title:"Director of Surveys",powers:["hire","spend"]}]});
  const draft={name:"Rowan Achterberg",startingLocationId:q.office.id,upbringing:"Raised in a shipping family with means.",
    background:"Years of fieldwork abroad before returning to direct surveys.",occupation:"Director of Surveys",
    ambitions:["Fund a long-term coastal survey"],relationships:["Colleague of Prof. Varga."]};
  // A generous campaign budget: there is no universal wealth cap, only what this campaign allows.
  const policy={version:1 as const,coinBudget:250_000,maxItemTypes:4,maxItemQuantity:50,allowedItemIds:[ration]};
  const request={version:1 as const,coins:200_000,items:[{itemId:ration,quantity:30}],
    positionClaims:[{institutionId:institute.entityId,title:"Director of Surveys"}],relationshipClaims:[{otherId:chair,description:"Long-time colleague"}]};
  const {profile,review}=createReviewedCharacter(w,draft,request,policy);
  const me=profile.entityId;
  assert.equal(w.economy.getWallet(me).balance,200_000);
  assert.equal(review.unresolvedClaims.length,2,"a claimed office stays a claim until the institution acts");
  // The trusted campaign initializer then makes the claims real through the institutions themselves.
  const companion=w.entities.create({name:"Ferrow",type:EntityType.POKEMON,locationId:q.office.id,currentTime:0}).id;
  const {restored}=await persist(w,world=>{
    world.organizations.appoint("quay-institute","Director of Surveys",me,chair);
    world.education.background(chair,"field-observation",{practiceHours:12_000,studyHours:4_000,note:"Synthetic fixture: career fieldwork."});
    world.education.background(chair,"species-identification",{practiceHours:12_000,studyHours:4_000,note:"Synthetic fixture: career fieldwork."});
    world.education.background(me,"field-observation",{practiceHours:8_000,studyHours:3_000,note:"From the character's stated background."});
    world.education.background(me,"species-identification",{practiceHours:8_000,studyHours:3_000,note:"From the character's stated background."});
    world.education.appointRegistrar(chair,"field-naturalist-certificate");
    world.education.assess({candidateId:me,assessorId:chair,skillId:"species-identification",difficulty:40});
    world.education.award(me,"field-naturalist-certificate",chair);
    world.finance.registerParcel({id:"achterberg-house",placeId:q.property.id,areaHa:0.2,use:"residential",owner:`person:${me}`});
    world.companions.register({companionId:companion,handlerId:me,rationId:ration,nutrition:90,energy:90,travelsWithHandler:true});
    return [me,companion];
  });
  assert.equal(restored.getPlayerId(),me);
  assert.equal(restored.economy.getWallet(me).balance,200_000);
  assert.equal(restored.economy.getItemQuantity(me,ration),30);
  const credential=restored.education.credentialsOf(me)[0]!;
  assert.equal(credential.qualificationId,"field-naturalist-certificate");
  assert.equal(restored.education.verify(credential.id).valid,true);
  const office=restored.organizations.exportSnapshot().organizations.find(o=>o.id==="quay-institute")!.offices.find(o=>o.title==="Director of Surveys")!;
  assert.equal(office.holderId,me);
  assert.equal(restored.finance.exportSnapshot().parcels.find(p=>p.id==="achterberg-house")?.owner,`person:${me}`);
  assert.deepEqual(restored.companions.handledBy(me),[companion]);
  assert.equal(restored.getCharacterProfile()?.occupation,"Director of Surveys");
});

test("starting circumstances are flexible: each campaign sets its own budget, and nothing outside it is granted",()=>{
  const fresh=()=>{const w=newWorld(),q=quarter(w);return {w,q,item:w.entities.create({name:"Survey Kit",type:EntityType.ITEM,currentTime:0}).id};};
  const draft=(q:ReturnType<typeof quarter>)=>({name:"Sable Ingram",startingLocationId:q.office.id,upbringing:"Heir to a fishing fleet.",
    background:"An unusual life at sea.",occupation:"Fleet owner",ambitions:["Expand the fleet"]});
  const rich=fresh();
  const big=createReviewedCharacter(rich.w,draft(rich.q),{version:1,coins:5_000_000,items:[{itemId:rich.item,quantity:3}]},
    {version:1,coinBudget:5_000_000,maxItemTypes:1,maxItemQuantity:3,allowedItemIds:[rich.item]});
  assert.equal(rich.w.economy.getWallet(big.profile.entityId).balance,5_000_000);
  const modest=fresh();
  assert.throws(()=>createReviewedCharacter(modest.w,draft(modest.q),{version:1,coins:5_000_000,items:[]},
    {version:1,coinBudget:500,maxItemTypes:1,maxItemQuantity:3,allowedItemIds:[modest.item]}),/exceed the approved starting policy/);
  assert.equal(modest.w.getPlayerId(),null,"a refused request changes nothing");
  const humble=createReviewedCharacter(modest.w,draft(modest.q),{version:1,coins:0,items:[]},
    {version:1,coinBudget:500,maxItemTypes:1,maxItemQuantity:3,allowedItemIds:[modest.item]});
  assert.equal(humble.profile.occupation,"Fleet owner","an exceptional background is kept even when assets are modest");
});

test("organic local generation: a place made in play is local, routeless, and leaves established canon untouched",async()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const repo=new SqliteCampaignRepository(db),e=Expedition.start();
    const region=e.world.entities.create({name:"Outer Coast",type:EntityType.LOCATION,currentTime:0}).id;
    const town=e.world.entities.create({name:"Netley",type:EntityType.LOCATION,locationId:region,currentTime:0}).id;
    const hall=addOriginalPlace(e.world,{parentId:town,slug:"net-loft",name:"Net Loft",kind:"building"});
    e.world.entities.move(e.playerId,hall.id,0);
    const raw=e.checkpoint();raw.canonRegistry=canonBaseline(raw.entities,0);
    await repo.initialize({...scope,name:"Organic",snapshot:inspectSnapshot(JSON.stringify(raw))});
    const proposals=new Map<string,GatewayProposal>(),gateway=new TransactionalGateway(repo,{load:async(_s,id)=>proposals.get(id)??null});
    const run=async(intent:PlayerIntent,id:string,revision:number)=>{
      proposals.set(id,{...scope,version:1,kind:"propose",proposalId:id,expectedRevision:revision,intent});
      return gateway.execute({...scope,version:1,kind:"execute",proposalId:id,commandId:id,expectedRevision:revision},
        {...scope,currentRevision:revision,playerId:e.playerId,playerAvailable:true,approval:{...scope,playerId:e.playerId,proposalId:id,expectedRevision:revision,intent}});
    };
    const made=await run({kind:"create_entity",entityType:"location",name:"Mending Bench",locationId:hall.id},"bench",0);
    if(made.status!=="committed")assert.fail(JSON.stringify(made));
    const id=made.outcome.facts[0]!.subjectId!;
    const saved=JSON.parse((await repo.load(scope))!.snapshot.json) as WorldSnapshot;
    const bench=saved.entities.find(x=>x.id===id)!;
    assert.equal(bench.locationId,hall.id);
    assert.equal(bench.placeKind,"site","inside a building a new place can only be a site");
    assert.deepEqual(saved.routes,raw.routes,"no route is added");
    assert.deepEqual(saved.canonRegistry!.identities.slice(0,raw.canonRegistry.identities.length),raw.canonRegistry.identities,"no established identity is revised");
    assert.deepEqual(saved.canonRegistry!.history.map(h=>[h.kind,h.entityId]),[["identity_established",id]]);
    for(const before of raw.entities.filter(x=>x.id!==e.playerId))assert.deepEqual(saved.entities.find(x=>x.id===before.id),before,"no existing entity is rewritten");
  }finally{db.close();}
});

// Decision 014: the creation request itself carries traits, age, prior learning, looks and a companion.
function attributeFixture(){
  const w=newWorld(),q=quarter(w);
  const ration=w.entities.create({name:"Shore Ration",type:EntityType.ITEM,currentTime:0}).id;
  const draft={name:"Wren Castellan",startingLocationId:q.office.id,ageYears:34,upbringing:"Grew up on the tide flats.",
    background:"A decade of shoreline survey work.",occupation:"Shore naturalist",ambitions:["Map the tide pools"]};
  const policy={version:1 as const,coinBudget:500,maxItemTypes:1,maxItemQuantity:5,allowedItemIds:[ration],
    maxBackgroundHours:6_000,companionSpeciesIds:["wingull"],companionRationId:ration};
  const request={version:1 as const,coins:300,items:[{itemId:ration,quantity:5}],
    attributes:{personality:{openness:85,courage:70,patience:40},born:"1996-07-14",appearance:"Weathered, tall, with a salt-stained coat.",
      skills:[{skillId:"field-observation",practiceHours:4_000,studyHours:1_000},{skillId:"species-identification",practiceHours:2_000,studyHours:1_500}]},
    companion:{speciesId:"wingull",name:"Skerry"}};
  return {w,q,ration,draft,policy,request};
}

test("the creation request sets traits, age, prior learning, appearance and a starting companion within policy, and all of it reloads",async()=>{
  const {w,ration,draft,policy,request}=attributeFixture();
  // A character is created with a new campaign, so it is in the first saved checkpoint.
  const {review}=createReviewedCharacter(w,draft,request,policy);
  assert.deepEqual(review.approvedAttributes,request.attributes);
  assert.deepEqual([review.approvedCompanion?.speciesId,review.approvedCompanion?.name],["wingull","Skerry"]);
  const {restored}=await persist(w,world=>{new SimulationCoordinator(world).advanceTo(TIME.DAY);return [review.approvedCompanion!.companionId];});
  const me=restored.getPlayerId()!,saved=restored.getStartingReview()!;
  assert.deepEqual(saved.approvedAttributes?.personality,{openness:85,courage:70,patience:40});
  assert.equal(saved.approvedAttributes?.appearance,"Weathered, tall, with a salt-stained coat.");
  // The birth date is the families module's record: age and life stage follow from it.
  assert.equal(restored.families.ageOf(me),34);
  assert.equal(restored.families.person(me)?.stage,"adult");
  // Prior learning is real proficiency, not a label.
  for(const skill of ["field-observation","species-identification"])assert.ok(restored.education.proficiency(me,skill)>0,skill);
  assert.ok(restored.education.history(me).every(e=>e.kind==="background"&&!!e.note?.endsWith("Reviewed starting background.")));
  assert.equal(restored.education.proficiency(me,"data-analysis"),0);
  // The companion is a Pokémon of the allowed species, in the handler's care, with a body.
  const companionId=saved.approvedCompanion!.companionId,companion=restored.entities.get(companionId)!;
  assert.deepEqual([companion.type,companion.name,companion.locationId],[EntityType.POKEMON,"Skerry",restored.getCharacterProfile()!.startingLocationId]);
  assert.deepEqual(restored.companions.handledBy(me),[companionId]);
  assert.equal(restored.companions.getCondition(companionId)?.rationId,ration);
  assert.equal(restored.physiology.state(companionId).speciesId,"wingull");
});

test("attributes and companions outside the campaign policy are refused before anything is created",()=>{
  const cases:[(f:ReturnType<typeof attributeFixture>)=>[unknown,unknown,unknown],RegExp][]=[
    [f=>[f.draft,{...f.request,companion:{speciesId:"wooper",name:"Mud"}},f.policy],/species is not allowed/],
    [f=>[f.draft,{...f.request,companion:{speciesId:"no-such-species",name:"Mud"}},f.policy],/species is not allowed/],
    [f=>[f.draft,f.request,{...f.policy,companionSpeciesIds:undefined,companionRationId:undefined}],/species is not allowed/],
    [f=>[f.draft,f.request,{...f.policy,maxBackgroundHours:4_000}],/exceed the approved starting policy/],
    [f=>[f.draft,f.request,{...f.policy,maxBackgroundHours:undefined}],/exceed the approved starting policy/],
    [f=>[{...f.draft,ageYears:30},f.request,f.policy],/does not match the birth date/],
    [f=>[f.draft,{...f.request,attributes:{born:"2040-01-01"}},f.policy],/born before the campaign starts/],
    [f=>[f.draft,{...f.request,attributes:{born:"1996-02-30"}},f.policy],/YYYY-MM-DD/],
    [f=>[f.draft,{...f.request,attributes:{personality:{courage:101}}},f.policy],/0 to 100/],
    [f=>[f.draft,{...f.request,attributes:{personality:{charisma:50}}},f.policy],/0 to 100/],
    [f=>[f.draft,{...f.request,attributes:{skills:[{skillId:"sword-fighting",practiceHours:10,studyHours:0}]}},f.policy],/Unknown skill/],
    [f=>[f.draft,{...f.request,attributes:{strength:18}},f.policy],/Unexpected starting circumstance field/],
    [f=>[f.draft,f.request,{...f.policy,companionRationId:f.q.office.id}],/no available companion ration/]];
  for(const [args,why] of cases){
    const f=attributeFixture(),before=f.w.entities.getAll().length;
    assert.throws(()=>createReviewedCharacter(f.w,...args(f)),why);
    assert.deepEqual([f.w.getPlayerId(),f.w.entities.getAll().length],[null,before],`${why} changed nothing`);
  }
  // Without the policy fields, an older-style request still works exactly as before.
  const f=attributeFixture(),plain=createReviewedCharacter(f.w,f.draft,{version:1,coins:0,items:[]},
    {version:1,coinBudget:0,maxItemTypes:0,maxItemQuantity:0,allowedItemIds:[]});
  assert.equal(plain.review.approvedAttributes,undefined);
  assert.deepEqual(f.w.companions.handledBy(plain.profile.entityId),[]);
});
