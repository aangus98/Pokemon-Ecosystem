import { spanEnd } from "../../systems/timekeeping.js";
import {transportQuote} from "../transport.js";
import { advanceRoutine } from "../player-routines.js";
import { canReachTime } from "../validation.js";
import type { Checkpoint, HistoryDraft } from "../../saves/persistence/contracts.js";
import { inspectSnapshot } from "../../saves/persistence/contracts.js";
import type { WorldSnapshot } from "../../saves/worldstate.js";
import { Expedition, EXPEDITION_DELIVERY_JOB_ID } from "../../scenarios/expedition.js";
import type { ExpeditionSnapshot } from "../../scenarios/expedition.js";
import { DIALOGUE_DURATION, dialogueTranscript } from "../../systems/dialogue.js";
import { canonBaseline,extendCanon } from "../canon.js";
import { draftCreation } from "./creation.js";
import { CARE_DURATION } from "../../systems/companions.js";
import { SimulationCoordinator } from "../simulation.js";
import type { SimulationActionResult } from "../simulation.js";
import { EntityStatus, EntityType } from "../types.js";
import { validateActionRequest } from "../validation.js";
import type { ActionRequest } from "../actions.js";
import { requiresPlayerDecision } from "../events.js";
import type { AuthorizedIntent, EngineFeasibility, EngineResolution, GatewayFailure, PublicOutcome, TrustedEngineAdapter, VisibleFact } from "./contracts.js";

const source={sourceId:"gateway-engine-v1",locator:"engine:gateway-v1"};
const worldKeys=["metadata","configuration","clock","playerId","entities","random","events","actions","relationships","routes","economy","deliveries","deliveryOffers","companions","researchReports","fieldCampaign","canonRegistry","playerRoutines","characterProfile","startingReview","legacyChronicle","minds","tiers","agency","social","cognition","continuity","biology","physiology","evolution","populations","welfare","tactics","medicine","competition","education","careers","science","institutions","dissemination","organizations","accounting","markets","finance","governance","regions","families","inheritance","development","timekeeping"];
function reject(code:GatewayFailure["code"],message:string):GatewayFailure{return {status:"rejected",code,message};}
const infeasible=()=>reject("infeasible","The declared action is not currently feasible.");
const unsupported=()=>reject("unsupported","This action is not supported by the current scenario.");
type World=SimulationCoordinator["world"];
interface Prepared {
  simulation:SimulationCoordinator;
  expedition?:Expedition;
  raw:WorldSnapshot;
  engineRequest?:ActionRequest;
}
function visibleNotice(world:World,playerId:string):{id:string;description:string}|undefined{
  const event=world.events.getPending()[0];
  if(!event||event.type!=="knowledge.player-alert"||event.entityIds[0]!==playerId||event.dueAt>world.getTime()||!requiresPlayerDecision(event)||
    !event.payload||typeof event.payload!=="object"||Array.isArray(event.payload))return undefined;
  const id=event.payload.noticeId;
  if(typeof id!=="string"||!world.knowledge.getReports(playerId).some(r=>r.id===id&&r.learnedAt<=world.getTime()))return undefined;
  return {id:event.id,description:"A delivered notice awaits your acknowledgment."};
}
function snapshot(prepared:Prepared):WorldSnapshot{
  const result=prepared.expedition?.checkpoint()??prepared.simulation.checkpoint();
  // Preserve opaque top-level extensions from earlier imports; known optional
  // engine fields must follow the actual engine export, not stale prior fields.
  const extensions=Object.fromEntries(Object.entries(prepared.raw).filter(([key])=>!worldKeys.includes(key)));
  return {...extensions,...result};
}
function reservedCreationIds(expedition?:Expedition):string[]{
  return expedition?[...Object.values(expedition.stops),expedition.shopId,expedition.reviewerId,expedition.rationId,expedition.companionId]:[];
}
function prepare(a:AuthorizedIntent,checkpoint:Checkpoint):Prepared|GatewayFailure{
  if(a.campaignId!==checkpoint.campaignId||a.timelineId!==checkpoint.timelineId)return reject("scope_mismatch","Action is outside this timeline.");
  if(a.expectedRevision!==checkpoint.revision)return reject("revision_conflict","Campaign state has changed.");
  const raw=JSON.parse(checkpoint.snapshot.json) as ExpeditionSnapshot;
  const expedition=raw.metadata.name==="Saltmarsh Expedition"?Expedition.fromSnapshot(raw):undefined;
  if(!expedition&&raw.fieldCampaign!==undefined)return unsupported();
  const simulation=expedition?.simulation??SimulationCoordinator.fromSnapshot(raw);
  const w=simulation.world,p=w.getPlayer();
  if(!p||p.id!==a.playerId||p.type!==EntityType.HUMAN||p.status!==EntityStatus.ACTIVE)return reject("player_unavailable","The player is unavailable.");
  const pending=w.actions.getPending(),i=a.intent;
  if((i.kind==="survey"&&(!w.isModuleEnabled("wildlife")||(i.trackerId!==undefined&&!w.isModuleEnabled("companions"))))||
     (i.kind==="care"&&!w.isModuleEnabled("companions"))||
     ((i.kind==="accept_job"||i.kind==="complete_job")&&!w.isModuleEnabled("jobs"))||
     (i.kind==="submit_research"&&!w.isModuleEnabled("research"))||
     (i.kind==="learn"&&!w.isModuleEnabled("education"))||
     (i.kind==="buy"&&!w.isModuleEnabled("economy")))return unsupported();
  if(i.kind==="resume_action"||i.kind==="cancel_action"){
    if(!pending||pending.id!==i.actionId||pending.request.actorId!==a.playerId)return infeasible();
  }else if(i.kind==="acknowledge_event"){
    if(visibleNotice(w,a.playerId)?.id!==i.eventId)return infeasible();
    if(pending&&pending.request.actorId!==a.playerId)return infeasible();
  }else if(pending)return infeasible();

  let engineRequest:ActionRequest|undefined;
  switch(i.kind){
    case "set_routine":
      if(!w.playerRoutines.canSet(w,i.routine))return infeasible();break;
    case "remove_routine":case "advance_routine":
      if(w.playerRoutines.get(i.routineId)?.playerId!==a.playerId)return infeasible();
      if(i.kind==="advance_routine"&&!canReachTime(w,w.getTime()+i.requestedSeconds))return infeasible();break;
    case "dialogue":
      engineRequest={kind:"dialogue",actorId:a.playerId,npcId:i.npcId,playerWords:i.playerWords,npcWords:i.npcWords,durationSeconds:DIALOGUE_DURATION};break;
    case "create_entity":
      if(!draftCreation(i,a,w,reservedCreationIds(expedition)))return infeasible();
      if(w.events.getPending().some(e=>e.dueAt<=w.getTime()&&requiresPlayerDecision(e)))return infeasible();
      break;
    case "travel_transport":{
      const quote=transportQuote(w,a.playerId,i.destinationId,i.mode);
      if(!quote)return infeasible();
      engineRequest={kind:"move",actorId:a.playerId,destinationId:i.destinationId,durationSeconds:quote.durationSeconds,transportMode:i.mode};
      break;
    }
    case "travel":{
      const duration=p.locationId===null?undefined:w.routes.getDuration(p.locationId,i.destinationId);
      if(duration===undefined)return infeasible();
      engineRequest={kind:"move",actorId:a.playerId,destinationId:i.destinationId,durationSeconds:duration,viaRoute:true};
      break;
    }
    case "wait":engineRequest={kind:"wait",actorId:a.playerId,durationSeconds:i.requestedSeconds};break;
    case "advance_time":{
      const now=w.getTime(),start=w.getCurrentDate().getTime()-now*1000;
      engineRequest={kind:"wait",actorId:a.playerId,durationSeconds:spanEnd(start,now,i.unit,i.count)-now};break;
    }
    case "survey":
      if(i.station==="blind"){
        if(!expedition||i.requestedMinutes!==15||i.trackerId!==undefined)return unsupported();
        // Scenario's own permit/supervisor rules are enforced by surveyBlind.
      }else engineRequest={kind:"survey",actorId:a.playerId,durationSeconds:i.requestedMinutes*60,...(i.trackerId!==undefined&&{trackerId:i.trackerId})};
      break;
    case "care":engineRequest={kind:"care",actorId:a.playerId,companionId:i.companionId,task:i.task,durationSeconds:CARE_DURATION[i.task]};break;
    case "learn":
      if(w.education.learningBlocker(a.playerId,i.skillId,i.requestedMinutes/60))return infeasible();
      engineRequest={kind:"wait",actorId:a.playerId,durationSeconds:i.requestedMinutes*60};break;
    case "buy":
      if(w.economy.purchaseBlocker(a.playerId,i.shopId,i.itemId,i.quantity))return infeasible();break;
    case "accept_job":
      if(expedition&&i.jobId===EXPEDITION_DELIVERY_JOB_ID){
        if(expedition.delivery||p.locationId!==expedition.stops.store||w.getTime()>=3600)return infeasible();
      }else if(p.locationId===null||!w.jobs.getOffersAt(p.locationId).some(o=>o.id===i.jobId))return infeasible();
      break;
    case "complete_job":{
      const job=w.jobs.getDelivery(i.jobId);
      if(!job||job.courierId!==a.playerId||job.status!=="accepted")return infeasible();
      break;
    }
    case "submit_research":
      if(!expedition&&!researchPlan(w,a.playerId))return infeasible();
      break;
  }
  if(engineRequest&&!validateActionRequest(engineRequest,w).valid)return infeasible();
  return {simulation,expedition,raw,engineRequest};
}

function historyDelta(before:WorldSnapshot,after:WorldSnapshot,a:AuthorizedIntent,createdId?:string,outcome?:PublicOutcome):HistoryDraft[]{
  const rows:HistoryDraft[]=[];
  const common={sourceId:source.sourceId,correlationId:a.commandId};
  const oldEvents=new Set(before.events.history.map(r=>r.event.id));
  const known=new Set(after.entities.map(e=>e.id));
  for(const r of after.events.history){
    if(oldEvents.has(r.event.id))continue;
    rows.push({...common,kind:"event",simulationTime:r.processedAt,eventId:r.event.id,
      entityIds:[...new Set(r.event.entityIds.filter(id=>known.has(id)))],payloadJson:JSON.stringify(r)});
  }
  const oldActions=new Set((before.actions?.history??[]).map(r=>r.action.id));
  for(const r of after.actions?.history??[]){
    if(oldActions.has(r.action.id))continue;
    const fields={...common,simulationTime:r.endedAt,actorId:r.action.request.actorId};
    rows.push({...fields,kind:"action",payloadJson:JSON.stringify(r)});
    const transcript=dialogueTranscript(r);
    if(transcript)rows.push({...fields,kind:"dialogue",topic:"dialogue",entityIds:[transcript.playerId,transcript.npcId],payloadJson:JSON.stringify(transcript)});
    if(r.roll)rows.push({...fields,kind:"roll",payloadJson:JSON.stringify(r.roll)});
  }
  if(createdId!==undefined){
    for(const entity of after.entities){
      if(entity.id!==createdId)continue;
      rows.push({...common,kind:"state_change",topic:"creation",simulationTime:entity.createdAt,actorId:a.playerId,entityIds:[entity.id],payloadJson:JSON.stringify({type:"entity_created",entity,canon:after.canonRegistry?.identities.find(r=>r.entityId===entity.id)})});
    }
  }
  const oldWallet=before.economy?.wallets.find(w=>w.actorId===a.playerId);
  const newWallet=after.economy?.wallets.find(w=>w.actorId===a.playerId);
  if(JSON.stringify(oldWallet)!==JSON.stringify(newWallet)){
    rows.push({...common,kind:"transaction",simulationTime:after.clock.currentTime,actorId:a.playerId,payloadJson:JSON.stringify({before:oldWallet??null,after:newWallet??null})});
  }
  if(a.intent.kind==="buy"){
    const shopId=a.intent.shopId,stock=(s:WorldSnapshot)=>s.economy?.shops.find(x=>x.shopId===shopId)?.stock??null;
    rows.push({...common,kind:"state_change",topic:"economy",simulationTime:after.clock.currentTime,actorId:a.playerId,entityIds:[shopId,a.intent.itemId],
      payloadJson:JSON.stringify({type:"purchase",intent:a.intent,shopStock:{before:stock(before),after:stock(after)}})});
  }
  const learnedBefore=before.education?.log.length??0;
  for(const entry of (after.education?.log??[]).slice(learnedBefore)){
    if(entry.personId!==a.playerId)continue;
    rows.push({...common,kind:"state_change",topic:"education",simulationTime:entry.at,actorId:a.playerId,payloadJson:JSON.stringify({type:"learning",entry})});
  }
  if(a.intent.kind==="set_routine"||a.intent.kind==="remove_routine"||a.intent.kind==="advance_routine"){
    rows.push({...common,kind:"state_change",topic:"routine",simulationTime:after.clock.currentTime,actorId:a.playerId,
      payloadJson:JSON.stringify({intent:a.intent,outcome})});
  }
  return rows.sort((a,b)=>a.simulationTime-b.simulationTime);
}
function actionOutcome(result:SimulationActionResult,world:World,playerId:string,elapsedSeconds:number):PublicOutcome|GatewayFailure{
  if(result.status==="rejected")return infeasible();
  const notice=visibleNotice(world,playerId);
  const transcript=result.status==="succeeded"?dialogueTranscript(result):undefined;
  const dialogueFacts:VisibleFact[]=transcript?[{factId:transcript.actionId,topic:"dialogue",subjectId:transcript.npcId,
    text:transcript.playerWords,provenance:"Your recorded words"},{factId:transcript.actionId,topic:"dialogue",subjectId:transcript.npcId,
    text:transcript.npcWords,provenance:"Other participant's recorded words; claims unverified"}]:[];
  return {status:result.status,elapsedSeconds,facts:[{factId:result.action.id,topic:"action",
    text:`Your ${result.action.request.kind} action: ${result.status}.`,provenance:"Simulation outcome"},...dialogueFacts],
    ...(notice&&{pendingDecision:notice})};
}

/** Outside the Saltmarsh scenario a report cites every completed survey interval
 * of the player's own that no earlier report cited. A reviewer is someone with
 * the reviewer role present at the same place; without one the report waits. */
function researchPlan(w:World,playerId:string):{citations:{actionId:string;startedAt:number}[];reviewerId?:string}|undefined{
  const player=w.getPlayer();
  if(!player||player.locationId===null)return undefined;
  const cited=new Set(w.research.exportSnapshot().filter(r=>r.researcherId===playerId).flatMap(r=>r.citations.map(c=>`${c.actionId}@${c.startedAt}`)));
  const citations=w.actions.getSurveyNotes(playerId).filter(n=>n.status!=="pending").flatMap(n=>n.intervals.flatMap(iv=>
    iv.status==="completed"&&iv.endedAt<=w.getTime()&&!cited.has(`${n.actionId}@${iv.startedAt}`)?[{actionId:n.actionId,startedAt:iv.startedAt}]:[]));
  if(!citations.length)return undefined;
  const reviewer=w.entities.getByLocation(player.locationId).find(e=>e.id!==playerId&&e.type===EntityType.HUMAN&&
    e.status===EntityStatus.ACTIVE&&e.updatedAt<=w.getTime()&&e.npcProfile?.role==="reviewer");
  return {citations,...(reviewer&&{reviewerId:reviewer.id})};
}

/** Local trusted adapter: resolves only the declared player intention on detached state. */
export class SimulationGatewayAdapter implements TrustedEngineAdapter {
  validate(a:AuthorizedIntent,checkpoint:Checkpoint):EngineFeasibility{
    try{
      const prepared=prepare(a,checkpoint);
      return "status" in prepared?prepared:{status:"feasible"};
    }catch{return infeasible();}
  }
  resolve(a:AuthorizedIntent,checkpoint:Checkpoint):EngineResolution{
    try{
      const prepared=prepare(a,checkpoint);
      if("status" in prepared)return prepared;
      const {simulation,expedition,raw,engineRequest}=prepared,w=simulation.world,i=a.intent;
      const start=w.getTime();
      const priorReports=new Set(w.knowledge.getReports(a.playerId).map(r=>r.id));
      let result:SimulationActionResult|undefined,facts:VisibleFact[]=[];
      let status:PublicOutcome["status"]="succeeded";
      let createdId:string|undefined;
      if(engineRequest){
        if(i.kind==="travel_transport"){
          const quote=transportQuote(w,a.playerId,i.destinationId,i.mode);
          if(!quote)return infeasible();
          if(quote.fareCoins>0)w.economy.debit(a.playerId,quote.fareCoins,{counterparty:"world:transport",memo:"Fare",cause:"travel"});
          facts.push({topic:"transport",text:`Boarding fare paid: ${quote.fareCoins} coins; ${i.mode} transport.`,provenance:"Your approved journey"});
        }
        result=simulation.submitAction(engineRequest);
        if(i.kind==="learn"&&result.status!=="rejected"){
          // Credit whole quarter hours actually spent; an interruption keeps what was learned so far.
          const hours=Math.floor((w.getTime()-start)/900)/4;
          if(hours>0){
            const skill=w.education.skills().find(s=>s.id===i.skillId)!;
            if(i.method==="study")w.education.study(a.playerId,i.skillId,hours);else w.education.practise(a.playerId,i.skillId,hours);
            facts.push({topic:"education",text:`${i.method==="study"?"Studied":"Practised"} ${skill.name} for ${hours} hour(s). Proficiency now ${w.education.proficiency(a.playerId,i.skillId)}.`,provenance:"Committed simulation outcome"});
          }else facts.push({topic:"education",text:"No time was spent learning before the session was interrupted.",provenance:"Committed simulation outcome"});
          if(result.status==="interrupted"){
            // A learning session is not a resumable wait: it ends at the interruption and keeps what was learned.
            simulation.cancelAction();
            facts.push({topic:"education",text:"The learning session ended at the interruption; start a new one to continue.",provenance:"Committed simulation outcome"});
          }
        }
      }
      else switch(i.kind){
        case "set_routine":
          w.playerRoutines.set(w,i.routine);
          facts=[{factId:i.routine.id,topic:"routine",text:`Saved your routine: ${i.routine.name}.`,provenance:"Your approved routine"}];break;
        case "remove_routine":
          w.playerRoutines.remove(i.routineId);
          facts=[{factId:i.routineId,topic:"routine",text:"Removed your routine.",provenance:"Your approved routine"}];break;
        case "advance_routine":{
          const run=advanceRoutine(simulation,a.playerId,i.routineId,i.requestedSeconds);
          status=run.status;
          facts=[{factId:i.routineId,topic:"routine",text:`Routine advanced ${w.getTime()-start} seconds. ${run.reason}`,provenance:"Committed simulation outcome"},
            ...run.steps.map(s=>({factId:s.actionId,topic:"action",text:`${s.kind}: ${s.status} (${s.elapsedSeconds} seconds).`,provenance:"Simulation action outcome"}))];
          break;
        }
        case "create_entity":{
          const entity=draftCreation(i,a,w,reservedCreationIds(expedition));
          if(!entity)return infeasible();
          w.entities.register(entity);
          createdId=entity.id;
          facts=[{subjectId:entity.id,topic:"creation",text:`Created ${entity.type}: ${entity.name}.`,provenance:"Committed local canon addition"}];
          break;
        }
        case "survey":result=expedition!.campaign.surveyBlind();break;
        case "accept_job":{
          const job=expedition&&i.jobId===EXPEDITION_DELIVERY_JOB_ID?expedition.acceptDelivery():w.jobs.acceptOffer(a.playerId,i.jobId);
          facts=[{factId:job.id,topic:"job",text:`Delivery accepted. Agreed payout: ${job.payout} coins.`,provenance:"Your agreed job"}];break;
        }
        case "complete_job":{
          const balance=w.economy.getWallet(a.playerId).balance;
          const job=w.jobs.completeDelivery(a.playerId,i.jobId);
          facts=[{factId:job.id,topic:"job",text:`Delivery completed. Received ${w.economy.getWallet(a.playerId).balance-balance} coins.`,provenance:"Your delivery"}];break;
        }
        case "submit_research":{
          if(expedition){
            const review=expedition.submitReport(i.question,i.hypothesis);
            facts=[{topic:"research",text:`Research review: ${review.outcome}. ${review.feedback}`,provenance:"Your submitted research"}];break;
          }
          const plan=researchPlan(w,a.playerId);
          if(!plan)return infeasible();
          const id=`research-${w.research.exportSnapshot().length+1}`;
          w.research.submitReport(a.playerId,{id,question:i.question,hypothesis:i.hypothesis,citations:plan.citations});
          const review=plan.reviewerId?w.research.reviewReport(id,plan.reviewerId):undefined;
          facts=[{factId:id,topic:"research",text:review?`Research review: ${review.outcome}. ${review.feedback}`:
            `Report submitted citing ${plan.citations.length} survey interval(s). No reviewer is present to review it yet.`,provenance:"Your submitted research"}];break;
        }
        case "buy":{
          const bought=w.economy.purchase(a.playerId,i.shopId,i.itemId,i.quantity);
          const name=w.entities.get(i.itemId)?.name??"item",shop=w.entities.get(i.shopId)?.name??"the shop";
          facts=[{subjectId:i.itemId,topic:"economy",text:`Bought ${bought.quantity} × ${name} at ${shop} for ${bought.total} coins. Balance ${bought.balance} coins.`,provenance:"Your approved purchase"}];break;
        }
        case "resume_action":result=simulation.resumeAction();break;
        case "cancel_action":result=simulation.cancelAction();break;
        case "acknowledge_event":{
          const decision=simulation.acknowledgeEvent(i.eventId);
          status=decision.blockedAction?"blocked":decision.events.processed.some(e=>e.outcome==="failed")?"failed":"succeeded";
          facts=[{factId:i.eventId,topic:"decision",text:"Your notice acknowledgment was processed.",provenance:"Simulation outcome"}];break;
        }
        default:return unsupported();
      }
      const elapsedSeconds=w.getTime()-start;
      const outcome=result?(()=>{const action=actionOutcome(result,w,a.playerId,elapsedSeconds);return "code" in action?action:{...action,facts:[...facts,...action.facts]};})():{status,elapsedSeconds,facts,...(visibleNotice(w,a.playerId)&&{pendingDecision:visibleNotice(w,a.playerId)!})};
      if("code" in outcome)return outcome;
      const newReports=w.knowledge.getReports(a.playerId).filter(r=>!priorReports.has(r.id)&&r.learnedAt<=w.getTime()).slice(0,32).map(r=>({factId:r.id,topic:r.topic,text:r.text,provenance:r.kind==="reported"?"Notice received; claim unverified":"Your observation",learnedAt:r.learnedAt}));
      const publicOutcome={...outcome,facts:[...outcome.facts,...newReports]};
      const after=snapshot(prepared);
      after.canonRegistry=extendCanon(raw.canonRegistry??canonBaseline(raw.entities,raw.clock.currentTime),after.entities,after.clock.currentTime,a.commandId);
      return {status:"resolved",snapshot:inspectSnapshot(JSON.stringify(after)),history:historyDelta(raw,after,a,createdId,publicOutcome),sources:[source],outcome:publicOutcome};
    }catch{return infeasible();}
  }
}
