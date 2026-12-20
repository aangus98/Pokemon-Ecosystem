import { playerChoices } from "./choices.js";
import { playerDashboard } from "./dashboards.js";
import { assembleVisibleContext } from "./context-assembly.js";
import { dialogueTranscript } from "../../systems/dialogue.js";
import { createHash } from "node:crypto";
import type { CampaignRepository, Checkpoint, TimelineRef } from "../../saves/persistence/contracts.js";
import type { WorldSnapshot } from "../../saves/worldstate.js";
import { SimulationCoordinator } from "../simulation.js";
import { EntityStatus, EntityType } from "../types.js";
import { requiresPlayerDecision } from "../events.js";
import { appointmentTiming } from "../legacy-chronicle.js";
import type { LegacyChronicleEntry } from "../legacy-chronicle.js";
import type { ContextAssemblyResult, GatewayFailure, GatewayQuery, GatewayQueryResult, TrustedPlayerContext, VisibleFact, PlayerChoice, Dashboard } from "./contracts.js";
import { parseGatewayRequest } from "./validation.js";

function failure(code:GatewayFailure["code"],message:string):GatewayFailure {
  return {status:"rejected",code,message};
}
function sameScope(a:TimelineRef,b:TimelineRef):boolean {
  return a.campaignId===b.campaignId&&a.timelineId===b.timelineId;
}
type World=SimulationCoordinator["world"];

/** Only player-owned current-state fields and confirmed personal records are projected.
 * No generic history/ledger query, event payload dump, or NPC profile is exposed.
 */
class PlayerProjection {
  private readonly known=new Map<string,VisibleFact>();
  private occurred(time:number):boolean{return Number.isSafeInteger(time)&&time>=0&&time<=this.world.getTime();}
  private reports(){return this.world.knowledge.getReports(this.playerId).filter(r=>this.occurred(r.learnedAt));}
  constructor(private readonly world:World,private readonly playerId:string) {
    const player=world.getPlayer()!;
    this.know(playerId,"Your character.");
    if(player.locationId)this.know(player.locationId,"Your current location.");
    for(const item of world.optionalModule("economy")?.getWallet(playerId).inventory??[])this.know(item.itemId,"An item in your inventory.");
    for(const c of world.optionalModule("companions")?.exportSnapshot()??[])if(c.handlerId===playerId)this.know(c.companionId,"Your companion.");
    for(const r of this.reports()){
      this.know(r.kind==="observed"?r.locationId:r.senderId,"Referenced in your own report.",r.learnedAt);
    }
    for(const p of world.optionalModule("relationships")?.exportSnapshot().promises??[]){
      if((p.makerId!==playerId&&p.recipientId!==playerId)||!this.occurred(p.agreedAt))continue;
      this.know(p.makerId===playerId?p.recipientId:p.makerId,"Participant in your promise.",p.agreedAt);
      this.know(p.locationId,"Place specified in your promise.",p.agreedAt);
    }
    for(const job of world.optionalModule("jobs")?.exportSnapshot()??[]){
      if(job.courierId!==playerId||!this.occurred(job.acceptedAt))continue;
      this.know(job.pickupId,"Pickup location for your delivery.",job.acceptedAt);
      this.know(job.destinationId,"Destination for your delivery.",job.acceptedAt);
      this.know(job.recipientId,"Recipient of your delivery.",job.acceptedAt);
    }
    for(const e of world.getLegacyChronicle()?.entries??[]){
      for(const id of e.entityIds)this.know(id,"Named in your campaign records from before play resumed.",0);
      if(e.locationId)this.know(e.locationId,"A place in your campaign records from before play resumed.",0);
    }
    for(const r of world.actions.exportSnapshot().history){
      if(r.action.request.actorId!==playerId||!this.occurred(r.endedAt))continue;
      if(r.action.originId)this.know(r.action.originId,"Location of your recorded action.",r.endedAt);
      if(r.action.request.kind==="dialogue"&&r.status==="succeeded")this.know(r.action.request.npcId,"Someone you spoke with.",r.endedAt);
      if(r.action.request.kind==="move"&&r.status==="succeeded")this.know(r.action.request.destinationId,"A location you visited.",r.endedAt);
    }
  }
  /** Entities the player has a personal reason to know. */
  knownIds():string[]{return [...this.known.keys()];}
  private know(id:string,text:string,learnedAt?:number):void {
    if(!this.known.has(id))this.known.set(id,{text,subjectId:id,provenance:"Personal records",...(learnedAt!==undefined&&{learnedAt})});
  }

  private localFacts():VisibleFact[] {
    const player=this.world.getPlayer()!;
    const facts:VisibleFact[]=[
      {subjectId:player.id,text:`Your character: ${player.name}.`,provenance:"Current player state"},
      {text:`In-world date: ${this.world.getCurrentDate().toISOString()}.`,provenance:"Current player state"}
    ];
    const origin=this.world.getCharacterProfile();
    if(origin?.entityId===this.playerId){
      facts.push({subjectId:player.id,topic:"character",text:`Your chosen occupation: ${origin.occupation.slice(0,200)}.`,provenance:"Your self-authored history; not independently verified"});
      facts.push({subjectId:player.id,topic:"character",text:`Your upbringing: ${origin.upbringing.slice(0,400)}.`,provenance:"Your self-authored history; not independently verified"});
      for(const goal of origin.ambitions.slice(0,3))facts.push({subjectId:player.id,topic:"character",text:`Your personal ambition: ${goal.slice(0,200)}.`,provenance:"Your declared aspiration"});
    }
    if(player.locationId){
      const location=this.world.entities.get(player.locationId);
      if(location)facts.push({subjectId:location.id,text:`Current location: ${location.name}.`,provenance:"Current player state"});
    }
    if(player.locationId!==null){
      for(const entity of this.world.entities.getByLocation(player.locationId)){
        if(entity.id===player.id||entity.status!==EntityStatus.ACTIVE||!this.occurred(entity.createdAt)||!this.occurred(entity.updatedAt))continue;
        if(entity.type===EntityType.HUMAN){
          this.know(entity.id,"A person you can currently approach.");
          facts.push({subjectId:entity.id,text:"A person is present.",provenance:"Current surroundings"});
          // Only an outward bearing strong enough to notice; never its cause, memories or beliefs.
          const bearing=this.world.optionalModule("psychology")?.demeanor(entity.id);
          if(bearing)facts.push({subjectId:entity.id,text:`They seem ${BEARING[bearing]}.`,provenance:"Current surroundings; your impression"});
        }
        // Local businesses and places are visible as entities, not their accounts or operations.
        if(entity.type===EntityType.BUSINESS||entity.type===EntityType.LOCATION){
          this.know(entity.id,"A local place you can observe.");
          facts.push({subjectId:entity.id,text:`Local ${entity.type}: ${entity.name}.`,provenance:"Current surroundings"});
        }
      }
    }
    const wallet=this.world.optionalModule("economy")?.getWallet(this.playerId);
    if(wallet)facts.push({text:`Balance: ${wallet.balance} coins.`,provenance:"Your wallet"});
    for(const item of wallet?.inventory??[]){
      const entity=this.world.entities.get(item.itemId);
      if(entity)facts.push({subjectId:entity.id,text:`Inventory: ${entity.name} × ${item.quantity}.`,provenance:"Your inventory"});
    }
    for(const c of this.world.optionalModule("companions")?.exportSnapshot()??[]){
      if(c.handlerId!==this.playerId)continue;
      const entity=this.world.entities.get(c.companionId);
      // Do not reveal a remote companion's live position or condition.
      if(entity&&player.locationId!==null&&entity.locationId===player.locationId&&entity.status===EntityStatus.ACTIVE){
        facts.push({subjectId:entity.id,text:`Companion present: ${entity.name}; nutrition ${c.nutrition}/100, energy ${c.energy}/100.`,provenance:"Your present companion"});
      }else facts.push({subjectId:c.companionId,text:"Your registered companion. Current condition not available.",provenance:"Your companion records"});
    }
    for(const routine of this.world.playerRoutines.list())if(routine.playerId===this.playerId)facts.push({factId:routine.id,topic:"routine",text:`Your routine: ${routine.name}. Schedule (UTC minutes after midnight): ${JSON.stringify(routine.steps)}.`,provenance:"Your approved routine"});
    return facts;
  }

  status():VisibleFact[] {
    const facts:VisibleFact[]=[];
    const now=this.world.getTime();
    const pending=this.world.actions.getPending();
    if(pending?.request.actorId===this.playerId){
      facts.push({factId:pending.id,topic:"action",text:`Your ${pending.request.kind} action is pending.`,learnedAt:pending.startedAt,provenance:"Your action record"});
    }
    // Only a delivered and identified player notice can become a visible decision.
    // Do not reveal future scheduled events or generic urgent event IDs.
    const first=this.world.events.getPending()[0];
    if(first&&first.type==="knowledge.player-alert"&&first.entityIds[0]===this.playerId&&
      first.dueAt<=now&&requiresPlayerDecision(first)&&first.payload&&typeof first.payload==="object"&&!Array.isArray(first.payload)){
      const noticeId=first.payload.noticeId;
      if(typeof noticeId==="string"&&this.reports().some(r=>r.id===noticeId)){
        facts.push({factId:first.id,topic:"decision",text:"A delivered notice is awaiting your acknowledgment.",provenance:"Delivered notice"});
      }
    }
    facts.push(...this.localFacts());
    for(const job of this.world.optionalModule("jobs")?.exportSnapshot()??[]){
      if(job.courierId===this.playerId&&job.status==="accepted"&&this.occurred(job.acceptedAt))facts.push({factId:job.id,topic:"job",subjectId:job.recipientId,text:`Your delivery is accepted; deadline at simulation second ${job.deadline}, payout ${job.payout} coins.`,provenance:"Your agreed job"});
    }
    for(const p of this.world.optionalModule("relationships")?.exportSnapshot().promises??[]){
      if((p.makerId===this.playerId||p.recipientId===this.playerId)&&p.status==="pending"&&this.occurred(p.agreedAt))facts.push({factId:p.id,topic:p.scope,text:`Pending promise: ${p.description}; deadline at simulation second ${p.deadline}.`,provenance:"Your agreed promise"});
    }
    for(const e of this.world.getLegacyChronicle()?.entries??[]){
      if(e.kind!=="appointment"||e.status!=="scheduled")continue;
      const timing=appointmentTiming(e,this.world.getCurrentDate());
      facts.push({factId:e.id,topic:"appointment",subjectId:e.entityIds.find(id=>id!==this.playerId)??this.playerId,learnedAt:0,
        text:`Recorded appointment: ${e.text}; ${e.date??"no date recorded"}${e.time?` at ${e.time} UTC`:""}${timing==="upcoming"?" (upcoming)":timing==="past"?" (the recorded time has passed; no outcome is recorded)":""}.`,
        provenance:chronicleProvenance(e)});
    }
    return facts;
  }

  entity(id:string):VisibleFact[] {
    const currentFacts=this.localFacts();
    const known=this.known.get(id);
    if(!known)return [];
    // Only inspect self/current location/possessions/present companions, not remote
    // truth. A previously known name/role may have changed without an observation.
    const current=currentFacts.filter(f=>f.subjectId===id);
    return current.length?current:[known];
  }

  knowledge():VisibleFact[] {
    return this.reports().map(r=>({
      factId:r.id,topic:r.topic,text:r.text,learnedAt:r.learnedAt,
      subjectId:r.kind==="observed"?r.locationId:r.senderId,
      provenance:r.kind==="observed"?"Your observation":"Report delivered to you"
    }));
  }

  history():VisibleFact[] {
    const facts=this.knowledge();
    for(const r of this.world.actions.exportSnapshot().history){
      if(r.action.request.actorId!==this.playerId||!this.occurred(r.endedAt))continue;
      facts.push({factId:r.action.id,topic:"action",text:`Your ${r.action.request.kind} action: ${r.status}; elapsed ${r.elapsedSeconds} seconds.`,learnedAt:r.endedAt,provenance:"Your action record"});
      const transcript=dialogueTranscript(r);
      if(transcript){
        facts.push({factId:transcript.actionId,topic:"dialogue",subjectId:transcript.npcId,learnedAt:transcript.spokenAt,text:transcript.playerWords,provenance:"Your recorded words"});
        facts.push({factId:transcript.actionId,topic:"dialogue",subjectId:transcript.npcId,learnedAt:transcript.spokenAt,text:transcript.npcWords,provenance:"Other participant's recorded words; claims unverified"});
      }
      // Raw check, roll, reason and interruption event payload may reveal hidden facts.
    }
    for(const note of this.world.actions.getSurveyNotes(this.playerId)){
      for(const interval of note.intervals){
        if(interval.status!=="completed"||!this.occurred(interval.endedAt))continue;
        const evidence=interval.evidence.map(e=>e.kind==="sighting"?`${e.speciesId}: ${e.behavior}`:`${e.speciesId}: tracks`).join("; ");
        facts.push({factId:`${note.actionId}:${interval.startedAt}`,topic:"survey",subjectId:note.habitatId,text:`Completed survey interval: ${evidence||"no sightings or signs recorded"}.`,learnedAt:interval.endedAt,provenance:"Your field notes"});
      }
    }
    for(const p of this.world.optionalModule("relationships")?.exportSnapshot().promises??[]){
      if((p.makerId!==this.playerId&&p.recipientId!==this.playerId)||!this.occurred(p.agreedAt)||!this.occurred(p.resolvedAt??p.agreedAt))continue;
      facts.push({factId:p.id,topic:p.scope,subjectId:p.makerId===this.playerId?p.recipientId:p.makerId,text:`Agreed promise: ${p.description}; deadline at simulation second ${p.deadline}; status ${p.status}.`,learnedAt:p.resolvedAt??p.agreedAt,provenance:"Your agreed promise"});
    }
    for(const f of this.world.optionalModule("relationships")?.exportSnapshot().favors??[]){
      if(f.witnessId!==this.playerId||!this.occurred(f.recordedAt))continue;
      facts.push({topic:f.scope,subjectId:f.benefactorId,text:f.description,learnedAt:f.recordedAt,provenance:"Your witnessed favor"});
    }
    for(const job of this.world.optionalModule("jobs")?.exportSnapshot()??[]){
      if(job.courierId!==this.playerId||!this.occurred(job.acceptedAt)||!this.occurred(job.resolvedAt??job.acceptedAt))continue;
      facts.push({factId:job.id,topic:"job",subjectId:job.recipientId,text:`Your delivery: ${job.status}; agreed payout ${job.payout} coins.`,learnedAt:job.resolvedAt??job.acceptedAt,provenance:"Your agreed job"});
    }
    const chronicle=this.world.getLegacyChronicle();
    for(const e of chronicle?.entries??[])facts.push({factId:e.id,topic:`legacy.${e.kind}`,learnedAt:0,
      subjectId:e.entityIds.find(id=>id!==this.playerId)??this.playerId,
      text:`${e.when?`${e.when}: `:""}${e.text}`,provenance:chronicleProvenance(e)});
    for(const g of chronicle?.gaps??[])facts.push({factId:g.id,topic:"legacy.gap",learnedAt:0,
      text:`Not settled by your campaign records: ${g.question}`,provenance:`Unresolved during reconstruction; passages ${g.passageIds.join(", ")||"none"}`});
    for(const report of this.world.optionalModule("research")?.exportSnapshot()??[]){
      if(report.researcherId!==this.playerId||!this.occurred(report.submittedAt))continue;
      facts.push({factId:report.id,topic:"research",text:`Your submitted question: ${report.question}; hypothesis: ${report.hypothesis}.`,learnedAt:report.submittedAt,provenance:"Your submitted research"});
    }
    return facts;
  }
}

const BEARING:Record<string,string>={joy:"cheerful",gratitude:"warm",pride:"pleased with themselves",anger:"angry",fear:"frightened",sadness:"downcast",shame:"embarrassed"};

function chronicleProvenance(e:LegacyChronicleEntry):string{
  return `Legacy campaign record${e.certainty==="inferred"?" (reviewer-accepted inference)":""}; passages ${e.passageIds.join(", ")}`;
}

type PagedQuery=Extract<GatewayQuery["query"],{kind:"knowledge"|"known_history"}>;
function paginate(facts:VisibleFact[],query:PagedQuery,checkpoint:Checkpoint,playerId:string):{facts:VisibleFact[];continuation?:string} {
  const filtered=facts.filter(f=>query.topic===undefined||query.topic===f.topic).sort((a,b)=>(a.learnedAt??0)-(b.learnedAt??0));
  const fingerprint=createHash("sha256").update(JSON.stringify([checkpoint.campaignId,checkpoint.timelineId,checkpoint.revision,playerId,query.kind,query.topic??null])).digest("hex");
  let offset=0;
  if(query.after!==undefined){
    const match=/^([a-f0-9]{64}):(0|[1-9][0-9]*)$/.exec(query.after);
    if(!match||match[1]!==fingerprint)throw new Error("Invalid context cursor.");
    offset=Number(match[2]);
    if(!Number.isSafeInteger(offset)||offset>filtered.length)throw new Error("Invalid context cursor.");
  }
  const limit=query.limit??25;
  const end=Math.min(offset+limit,filtered.length);
  return {facts:filtered.slice(offset,end),...(end<filtered.length&&{continuation:`${fingerprint}:${end}`})};
}

/** Player-only reader. The repository is loaded at the authenticated scope and
 * current revision; an AI cannot choose a different actor or request raw state.
 */
export class PlayerContextReader {
  constructor(private readonly repository:Pick<CampaignRepository,"load">){}
  async assemble(input:unknown,context:TrustedPlayerContext):Promise<ContextAssemblyResult>{
    const parsed=parseGatewayRequest(input);
    if(parsed.status!=="parsed"||parsed.request.kind!=="assemble")return failure("malformed","Invalid context assembly request.");
    const request=parsed.request;
    if(!sameScope(request,context))return failure("scope_mismatch","Request is not in this campaign timeline.");
    if(request.expectedRevision!==context.currentRevision)return failure("revision_conflict","Campaign state has changed; refresh your context.");
    if(!context.playerAvailable||typeof context.playerId!=="string"||!context.playerId.trim())return failure("player_unavailable","Player context is unavailable.");
    try{
      const checkpoint=await this.repository.load({campaignId:context.campaignId,timelineId:context.timelineId});
      if(!checkpoint)return failure("not_found","Player context is unavailable.");
      if(!sameScope(checkpoint,context))return failure("scope_mismatch","Request is not in this campaign timeline.");
      if(checkpoint.revision!==context.currentRevision)return failure("revision_conflict","Campaign state has changed; refresh your context.");
      const world=SimulationCoordinator.fromSnapshot(JSON.parse(checkpoint.snapshot.json) as WorldSnapshot).world;
      const player=world.getPlayer();
      if(!player||player.id!==context.playerId||player.type!==EntityType.HUMAN||player.status!==EntityStatus.ACTIVE)
        return failure("player_unavailable","Player context is unavailable.");
      return assembleVisibleContext(request,player.id,world.getTime(),new PlayerProjection(world,player.id));
    }catch{return failure("storage_failure","Player context could not be assembled.");}
  }
  async query(input:unknown,context:TrustedPlayerContext):Promise<GatewayQueryResult>{
    const parsed=parseGatewayRequest(input);
    if(parsed.status!=="parsed"||parsed.request.kind!=="query")return failure("malformed","Invalid player context request.");
    const request=parsed.request;
    if(!sameScope(request,context))return failure("scope_mismatch","Request is not in this campaign timeline.");
    if(!context.playerAvailable||typeof context.playerId!=="string"||!context.playerId.trim())return failure("player_unavailable","Player context is unavailable.");
    try{
      const checkpoint=await this.repository.load({campaignId:context.campaignId,timelineId:context.timelineId});
      if(!checkpoint)return failure("not_found","Player context is unavailable.");
      if(!sameScope(checkpoint,context))return failure("scope_mismatch","Request is not in this campaign timeline.");
      if(checkpoint.revision!==context.currentRevision)return failure("revision_conflict","Campaign state has changed; refresh your context.");
      const world=SimulationCoordinator.fromSnapshot(JSON.parse(checkpoint.snapshot.json) as WorldSnapshot).world;
      const player=world.getPlayer();
      if(!player||player.id!==context.playerId||player.type!==EntityType.HUMAN||player.status!==EntityStatus.ACTIVE)
        return failure("player_unavailable","Player context is unavailable.");
      const projection=new PlayerProjection(world,player.id);
      const q=request.query;
      let page:{facts:VisibleFact[];continuation?:string;choices?:PlayerChoice[];dashboard?:Dashboard};
      switch(q.kind){
        case "status":{
          const facts=projection.status();
          // Keep status bounded; longer personal records are separately paginable.
          page={facts:facts.length<=100?facts:[...facts.slice(0,99),{text:"Additional personal records omitted; query your known history.",provenance:"Context limit"}]};
          break;
        }
        case "choices":{
          const status=projection.status();
          page={facts:[],choices:playerChoices(world,player.id,status)};
          break;
        }
        case "known_entity":
          page={facts:projection.entity(q.entityId)};
          if(!page.facts.length)return failure("not_found","No known information about this entity.");
          break;
        case "knowledge":
        case "known_history":
          try{page=paginate(q.kind==="knowledge"?projection.knowledge():projection.history(),q,checkpoint,player.id);}
          catch{return failure("malformed","Context continuation is invalid or no longer current.");}
          break;
        case "dashboard":
          page={facts:[],dashboard:playerDashboard(world,player.id,q.section,projection)};
          break;
      }
      return {status:"available",revision:checkpoint.revision,view:{playerId:player.id,inWorldTime:world.getTime(),...page}};
    }catch{return failure("storage_failure","Player context could not be retrieved.");}
  }
}
