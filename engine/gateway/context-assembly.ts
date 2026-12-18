import { createHash } from "node:crypto";
import type { AssembledPlayerContext, ContextAssemblyRequest, VisibleFact } from "./contracts.js";
import { intentFocus,reasoningPlan } from "./reasoning.js";

interface ContextProjection {
  status():VisibleFact[];
  entity(id:string):VisibleFact[];
  history():VisibleFact[];
}
const canonical=(fact:VisibleFact)=>JSON.stringify([fact.factId??null,fact.topic??null,fact.subjectId??null,fact.learnedAt??null,fact.provenance??null,fact.text]);
const bytes=(value:unknown)=>Buffer.byteLength(JSON.stringify(value),"utf8");
export function digestContext(body:Omit<AssembledPlayerContext,"contextDigest">):string{
  return createHash("sha256").update(JSON.stringify([body.campaignId,body.timelineId,body])).digest("hex");
}

/** The input projection must already enforce player knowledge. No raw snapshot,
 * arbitrary history reader, or hidden counts enter ranking or budget accounting. */
export function assembleVisibleContext(request:ContextAssemblyRequest,playerId:string,inWorldTime:number,projection:ContextProjection):AssembledPlayerContext {
  const plan=reasoningPlan(request.intent),focus=intentFocus(request.intent);
  const ids=new Set([...focus.ids,...request.entityIds??[]]);
  const topics=new Set([...focus.topics,...request.topics??[]]);
  const candidates=new Map<string,{fact:VisibleFact,rank:number,order:number}>();
  const matches=(fact:VisibleFact)=>Number(fact.subjectId!==undefined&&ids.has(fact.subjectId))*2+Number(fact.topic!==undefined&&topics.has(fact.topic));
  function add(fact:VisibleFact,origin:"status"|"entity"|"history"){
    // Mandatory decisions and current player facts precede relevant history.
    const mandatory=origin==="status"&&(fact.topic==="decision"||fact.provenance==="Your action record"||
      fact.provenance==="Current player state"||fact.provenance==="Your wallet");
    const commitment=origin==="status"&&(fact.provenance==="Your agreed promise"||fact.provenance==="Your agreed job");
    const rank=mandatory?100:commitment?90:matches(fact)?60+matches(fact):origin==="entity"?50:origin==="status"?40:10;
    const key=canonical(fact),prior=candidates.get(key);
    if(!prior)candidates.set(key,{fact,rank,order:candidates.size});
    else prior.rank=Math.max(prior.rank,rank);
  }
  for(const fact of projection.status())add(fact,"status");
  for(const id of ids)for(const fact of projection.entity(id))add(fact,"entity");
  for(const fact of projection.history())add(fact,"history");
  const sorted=[...candidates.values()].sort((a,b)=>b.rank-a.rank||(b.fact.learnedAt??-1)-(a.fact.learnedAt??-1)||a.order-b.order);
  // Keep both verbatim lines of a witnessed exchange together. No rewriting or
  // partial quotations to fit the budget. Oversized facts may be retrieved by query.
  const grouped=new Map<string,VisibleFact[]>();
  for(const entry of sorted){
    const fact=entry.fact;
    const group=fact.topic==="dialogue"&&fact.factId&&fact.provenance?.includes("recorded words")?"dialogue:"+fact.factId:"fact:"+canonical(fact);
    const list=grouped.get(group)??[];
    list.push(fact);grouped.set(group,list);
  }
  const facts:VisibleFact[]=[];
  const body={status:"available" as const,campaignId:request.campaignId,timelineId:request.timelineId,revision:request.expectedRevision,playerId,inWorldTime,plan,facts,omitted:candidates.size};
  const placeholder="0".repeat(64);
  for(const group of grouped.values()){
    if(facts.length+group.length>plan.maxFacts)continue;
    const next={...body,facts:[...facts,...group],omitted:candidates.size-facts.length-group.length,contextDigest:placeholder};
    if(bytes(next)>plan.maxContextBytes)continue;
    facts.push(...group);
  }
  body.omitted=candidates.size-facts.length;
  const contextDigest=digestContext(body);
  const result={...body,contextDigest};
  if(bytes(result)>plan.maxContextBytes)throw new Error("Context envelope over budget.");
  return result;
}
