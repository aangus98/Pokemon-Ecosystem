/** Editorial evidence for Pokémon world foundations. This is NOT the living
 * world's state and does not automatically make a proposed fact true. */
import { canonNameKey } from "./canon.js";

export type SourceMedium="game"|"anime"|"official_reference"|"campaign_archive"|"original_worldbuilding";
export type SourceReview="identified"|"verified";
export interface FoundationSource{
  readonly id:string;
  readonly title:string;
  readonly medium:SourceMedium;
  readonly creator:string;
  /** Stable URL, publication locator or archived source pointer. */
  readonly locator:string;
  readonly review:SourceReview;
  /** Optional immutable exact-source digest; verification is a separate human process. */
  readonly contentDigest?:string;
}
export type ClaimCategory="official"|"interpretation"|"original"|"unresolved";
export interface FoundationClaim{
  readonly id:string;
  /** Namespace-qualified persistent concept, e.g. region:kanto or species:wooper. */
  readonly subject:string;
  readonly predicate:string;
  readonly value:string;
  readonly category:ClaimCategory;
  readonly sourceIds:readonly string[];
  /** Official claims require verified primary citations; interpretations must
   * identify a factual inspiration without treating it as an official rule. */
  readonly derivedFrom?:readonly string[];
  readonly rationale?:string;
}
export interface FoundationRegister{
  readonly version:1;
  readonly sources:readonly FoundationSource[];
  readonly claims:readonly FoundationClaim[];
}
export interface FoundationConflict{
  readonly subject:string;
  readonly predicate:string;
  readonly claimIds:readonly string[];
  readonly reason:"conflicting_evidence"|"unresolved_claim";
}
const object=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==="object"&&!Array.isArray(x);
const identifier=(x:unknown):x is string=>typeof x==="string"&&/^[a-z][a-z0-9._:-]{1,127}$/.test(x);
const words=(x:unknown):x is string=>typeof x==="string"&&x.trim()===x&&x.length>0&&x.length<=4000&&!x.includes("\0");
const exact=(x:Record<string,unknown>,required:string[],optional:string[]=[])=>{
  const keys=Object.keys(x);
  if(required.some(k=>!Object.hasOwn(x,k))||keys.some(k=>![...required,...optional].includes(k)))
    throw new Error("Invalid foundation record fields.");
};
function uniqueIds(input:unknown):string[]{
  if(!Array.isArray(input)||input.length>16||new Set(input).size!==input.length||input.some(id=>!identifier(id)))
    throw new Error("Invalid foundation citations.");
  return input as string[];
}
const primary=(medium:SourceMedium)=>medium==="game"||medium==="anime"||medium==="official_reference";
export function validateFoundationRegister(input:unknown):FoundationRegister{
  if(!object(input))throw new Error("Invalid foundation register.");
  exact(input,["version","sources","claims"]);
  if(input.version!==1||!Array.isArray(input.sources)||!Array.isArray(input.claims)||
    input.sources.length>20000||input.claims.length>100000)throw new Error("Unsupported foundation register.");
  const sources:FoundationSource[]=[],claims:FoundationClaim[]=[];
  const sourceIds=new Set<string>();
  for(const raw of input.sources){
    if(!object(raw))throw new Error("Invalid foundation source.");
    exact(raw,["id","title","medium","creator","locator","review"],["contentDigest"]);
    const medium=raw.medium as SourceMedium;
    if(!identifier(raw.id)||sourceIds.has(raw.id)||!words(raw.title)||!words(raw.creator)||!words(raw.locator)||
      !["game","anime","official_reference","campaign_archive","original_worldbuilding"].includes(medium)||
      (raw.review!=="identified"&&raw.review!=="verified")||
      (raw.contentDigest!==undefined&&(typeof raw.contentDigest!=="string"||!/^[a-f0-9]{64}$/.test(raw.contentDigest))))
      throw new Error("Invalid foundation source or duplicate identity.");
    if(raw.review==="verified"&&!raw.contentDigest)
      throw new Error("A verified source requires a pinned content digest.");
    const source:FoundationSource={id:raw.id,title:raw.title,medium,creator:raw.creator,locator:raw.locator,review:raw.review,
      ...(raw.contentDigest&&{contentDigest:raw.contentDigest as string})};
    sources.push(source);sourceIds.add(source.id);
  }
  const claimIds=new Set<string>();
  for(const raw of input.claims){
    if(!object(raw))throw new Error("Invalid foundation claim.");
    exact(raw,["id","subject","predicate","value","category","sourceIds"],["derivedFrom","rationale"]);
    const category=raw.category as ClaimCategory;
    if(!identifier(raw.id)||claimIds.has(raw.id)||!identifier(raw.subject)||!identifier(raw.predicate)||
      !words(raw.value)||!["official","interpretation","original","unresolved"].includes(category)||
      (raw.rationale!==undefined&&!words(raw.rationale)))throw new Error("Invalid foundation claim identity.");
    const citations=uniqueIds(raw.sourceIds),derived=raw.derivedFrom===undefined?[]:uniqueIds(raw.derivedFrom);
    if(citations.some(id=>!sourceIds.has(id)))throw new Error("Foundation claim cites an unknown source.");
    if(category==="official"&&(!citations.length||citations.some(id=>{
      const s=sources.find(x=>x.id===id)!;
      return !primary(s.medium)||s.review!=="verified";
    })))throw new Error("Official claims require verified primary sources.");
    if(category==="interpretation"&&(!citations.length||!derived.length||!raw.rationale))
      throw new Error("Interpretations require citations, inspiration and rationale.");
    if(category==="original"&&(!citations.length||citations.some(id=>{
      const medium=sources.find(x=>x.id===id)!.medium;
      return medium!=="original_worldbuilding"&&medium!=="campaign_archive";
    })))throw new Error("Original additions require a worldbuilding or campaign source.");
    const claim:FoundationClaim={id:raw.id,subject:raw.subject,predicate:raw.predicate,value:raw.value,
      category,sourceIds:citations,...(derived.length&&{derivedFrom:derived}),
      ...(raw.rationale!==undefined&&{rationale:raw.rationale as string})};
    claims.push(claim);claimIds.add(claim.id);
  }
  const byClaim=new Map(claims.map(x=>[x.id,x]));
  for(const c of claims){
    for(const from of c.derivedFrom??[]){
      const parent=byClaim.get(from);
      if(!parent||from===c.id||parent.category!=="official"||
         parent.subject!==c.subject)throw new Error("Interpretation must reference an official claim on the same subject.");
    }
    if(c.category==="interpretation"&&!c.derivedFrom?.length)
      throw new Error("Interpretation has no verified source claim.");
    if(c.category!=="interpretation"&&c.derivedFrom?.length)
      throw new Error("Only interpretations may derive from claims.");
  }
  return structuredClone({version:1,sources,claims});
}
/** Contradictions stay unresolved for player/author review. Multiple layers
 * are allowed, but none overrides another by mere registration order. */
export function inspectFoundationConflicts(input:FoundationRegister):FoundationConflict[]{
  const registry=validateFoundationRegister(input);
  const grouped=new Map<string,FoundationClaim[]>();
  for(const c of registry.claims){
    const key=JSON.stringify([c.subject,c.predicate]);
    grouped.set(key,[...(grouped.get(key)??[]),c]);
  }
  const findings:FoundationConflict[]=[];
  for(const group of grouped.values()){
    if(group.some(x=>x.category==="unresolved"))
      findings.push({subject:group[0]!.subject,predicate:group[0]!.predicate,claimIds:group.map(x=>x.id),reason:"unresolved_claim"});
    const distinct=new Set(group.map(x=>canonNameKey(x.value)));
    if(distinct.size>1)
      findings.push({subject:group[0]!.subject,predicate:group[0]!.predicate,claimIds:group.map(x=>x.id),reason:"conflicting_evidence"});
  }
  return findings;
}
/** A clean, sourced identity may be proposed to canonBaseline, but this
 * function never mutates the campaign and never silently overwrites canon. */
export function candidateFoundationBindings(input:FoundationRegister,entityNames:ReadonlyMap<string,string>):Map<string,string>{
  const registry=validateFoundationRegister(input),conflicts=inspectFoundationConflicts(registry);
  const rejected=new Set(conflicts.map(f=>JSON.stringify([f.subject,f.predicate])));
  const out=new Map<string,string>();
  for(const c of registry.claims){
    if(c.category!=="official"||c.predicate!=="identity.name"||
      rejected.has(JSON.stringify([c.subject,c.predicate])))continue;
    if(!c.subject.startsWith("entity:"))continue;
    const entityId=c.subject.slice(7);
    if(!entityNames.has(entityId)||canonNameKey(entityNames.get(entityId)!)!==canonNameKey(c.value))continue;
    if(out.has(entityId))continue;
    out.set(entityId,c.sourceIds[0]!);
  }
  return out;
}
