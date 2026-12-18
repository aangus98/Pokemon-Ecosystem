import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { validateFoundationRegister,inspectFoundationConflicts,candidateFoundationBindings } from "../engine/foundation-sources.js";
import type { FoundationRegister } from "../engine/foundation-sources.js";
import { canonBaseline } from "../engine/canon.js";
import { EntityType } from "../engine/types.js";

const digest="a".repeat(64);
const official={id:"primary-game",title:"Game version pinned",creator:"Publisher",medium:"game" as const,
  locator:"archive:game-version-1",review:"verified" as const,contentDigest:digest};
const original={id:"author-campaign",title:"Campaign notes",creator:"World author",
  medium:"original_worldbuilding" as const,locator:"project:campaign",review:"identified" as const};
const verified=(claims:FoundationRegister["claims"]):FoundationRegister=>({version:1,sources:[official,original],claims});
const fact={id:"kanto",subject:"region:kanto",predicate:"identity.name",value:"Kanto",category:"official" as const,
  sourceIds:["primary-game"]};
test("initial source register identifies references but does not claim verification or fabricate canonical facts",()=>{
  const file=JSON.parse(readFileSync(new URL("../data/canon-source-register.json",import.meta.url),"utf8"));
  const registry=validateFoundationRegister(file);
  assert.equal(registry.claims.length,0);
  assert.ok(registry.sources.length>=3);
  assert.ok(registry.sources.every(s=>s.review==="identified"));
  assert.equal(candidateFoundationBindings(registry,new Map([["kanto","Kanto"]])).size,0);
});
test("official facts require pinned verified primary evidence and cannot derive from campaign prose",()=>{
  assert.deepEqual(validateFoundationRegister(verified([fact])).claims[0],fact);
  assert.throws(()=>validateFoundationRegister({version:1,sources:[{...official,review:"identified"}],claims:[fact]}),/Official claims require verified/);
  assert.throws(()=>validateFoundationRegister({version:1,sources:[{...original,review:"verified",contentDigest:digest}],claims:[{...fact,sourceIds:["author-campaign"]}]}),/Official claims require verified/);
  assert.throws(()=>validateFoundationRegister({version:1,sources:[{...official,contentDigest:undefined}],claims:[]}),/Invalid foundation source|verified source requires/);
  assert.throws(()=>validateFoundationRegister(verified([{...fact,sourceIds:["imaginary"]}])),/unknown source/);
});
test("biological reinterpretations cite exact inspiration but never masquerade as official rules",()=>{
  const biological={id:"kanto-ecology",subject:"region:kanto",predicate:"climate.interpretation",value:"A regional habitat model may include managed wetlands.",
    category:"interpretation" as const,sourceIds:["author-campaign"],derivedFrom:["kanto"],rationale:"World simulation extends official geography."};
  assert.equal(validateFoundationRegister(verified([fact,biological])).claims.length,2);
  assert.throws(()=>validateFoundationRegister(verified([{...biological,derivedFrom:[]}])),/Interpretations require/);
  assert.throws(()=>validateFoundationRegister(verified([fact,{...biological,subject:"region:johto"}])),/same subject/);
  assert.throws(()=>validateFoundationRegister(verified([fact,{...biological,derivedFrom:["not-a-fact"]}])),/reference an official/);
  assert.throws(()=>validateFoundationRegister(verified([{...fact,category:"original",sourceIds:["primary-game"]}])),/Original additions require/);
});
test("conflicting accounts and open questions remain explicit, not overridden by source order",()=>{
  const second={...fact,id:"alt-kanto",value:"Different regional name"};
  const open={...fact,id:"unresolved-kanto",value:"Kanto",category:"unresolved" as const,sourceIds:["author-campaign"]};
  const registry=verified([fact,second,open]);
  assert.deepEqual(inspectFoundationConflicts(registry).map(x=>x.reason),["unresolved_claim","conflicting_evidence"]);
  assert.equal(candidateFoundationBindings(registry,new Map([["kanto","Kanto"]])).size,0);
  assert.deepEqual(inspectFoundationConflicts(verified([fact])),[]);
});
test("verified exact identity binding can seed immutable canon but never silently override an entity name",()=>{
  const identity={...fact,id:"seed-entity",subject:"entity:region-1"};
  const registry=verified([identity]);
  const matches=candidateFoundationBindings(registry,new Map([["region-1","Kanto"],["region-2","Johto"]]));
  assert.deepEqual([...matches],[["region-1","primary-game"]]);
  assert.equal(candidateFoundationBindings(registry,new Map([["region-1","Johto"]])).size,0);
  const entity={id:"region-1",name:"Kanto",type:EntityType.LOCATION,locationId:null,createdAt:0};
  const canon=canonBaseline([entity],0,matches);
  assert.equal(canon.identities[0]?.layer,"foundational");
  assert.deepEqual(canon.identities[0]?.origin,{kind:"foundation",sourceId:"primary-game"});
  assert.equal(canon.history.length,0);
});
test("malformed and duplicate sources or claims fail without stripping unknown fields",()=>{
  assert.throws(()=>validateFoundationRegister({...verified([]),extra:true}),/Invalid foundation record fields/);
  assert.throws(()=>validateFoundationRegister({version:1,sources:[official,official],claims:[]}),/duplicate/);
  assert.throws(()=>validateFoundationRegister(verified([fact,fact])),/duplicate|identity/);
  assert.throws(()=>validateFoundationRegister(verified([{...fact,debug:true} as never])),/Invalid foundation record fields/);
  assert.throws(()=>validateFoundationRegister(verified([{...fact,sourceIds:["primary-game","primary-game"]}])),/citations/);
});
