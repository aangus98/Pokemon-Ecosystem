import type { WorldState } from "../saves/worldstate.js";
import type { SimulationCoordinator } from "./simulation.js";
import type { ActionRequest } from "./actions.js";
import { canReachTime, validateActionRequest } from "./validation.js";
import { EntityStatus, EntityType } from "./types.js";
import { CARE_DURATION } from "../systems/companions.js";
import { requiresPlayerDecision } from "./events.js";

export const ROUTINE_LIMIT=8, ROUTINE_HORIZON=86400, COMMITMENT_BUFFER=900;
export type RoutineAction =
  | {kind:"travel";destinationId:string}
  | {kind:"care";companionId:string;task:"feed"|"rest"}
  | {kind:"wait";requestedSeconds:number};
export interface RoutineDefinition {id:string;name:string;steps:{minuteOfDay:number;action:RoutineAction}[]}
export interface SavedRoutine extends RoutineDefinition {playerId:string;lastAttemptedAt:number|null}

function record(v:unknown,fields:string[]):Record<string,unknown>{
  if(!v||typeof v!=="object"||Array.isArray(v)||Object.keys(v).length!==fields.length||fields.some(k=>!Object.hasOwn(v,k)))throw new Error("Invalid routine fields.");
  return v as Record<string,unknown>;
}
function str(v:unknown,max=256):string{
  if(typeof v!=="string"||!v.trim()||v.length>max||v.includes("\0"))throw new Error("Invalid routine text.");
  return v;
}
function int(v:unknown,min:number,max:number):number{
  if(typeof v!=="number"||!Number.isSafeInteger(v)||v<min||v>max)throw new Error("Invalid routine number.");
  return v;
}
export function parseRoutineDefinition(input:unknown):RoutineDefinition {
  const v=record(input,["id","name","steps"]);
  if(!Array.isArray(v.steps)||v.steps.length<1||v.steps.length>ROUTINE_LIMIT)throw new Error("Invalid routine schedule.");
  let previous=-1;
  const steps=v.steps.map(raw=>{
    const s=record(raw,["minuteOfDay","action"]),minuteOfDay=int(s.minuteOfDay,0,1439);
    if(minuteOfDay<=previous)throw new Error("Routine slots must be unique and ordered.");
    previous=minuteOfDay;
    const a=s.action as {kind?:unknown}|null;
    let action:RoutineAction;
    switch(a?.kind){
      case "travel":{const x=record(a,["kind","destinationId"]);action={kind:"travel",destinationId:str(x.destinationId)};break;}
      case "care":{const x=record(a,["kind","companionId","task"]);if(x.task!=="feed"&&x.task!=="rest")throw new Error("Invalid care task.");action={kind:"care",companionId:str(x.companionId),task:x.task};break;}
      case "wait":{const x=record(a,["kind","requestedSeconds"]);action={kind:"wait",requestedSeconds:int(x.requestedSeconds,1,ROUTINE_HORIZON)};break;}
      default:throw new Error("Action requires individual approval.");
    }
    return {minuteOfDay,action};
  });
  return {id:str(v.id),name:str(v.name,120),steps};
}

export class PlayerRoutineBook {
  private readonly entries=new Map<string,SavedRoutine>();
  list():SavedRoutine[]{return structuredClone([...this.entries.values()]);}
  get(id:string):SavedRoutine|undefined{return structuredClone(this.entries.get(id));}
  canSet(world:WorldState,definition:RoutineDefinition):boolean{
    const actor=world.getPlayerId();
    if(!actor||(!this.entries.has(definition.id)&&this.entries.size>=ROUTINE_LIMIT))return false;
    return definition.steps.every(({action})=>{
      if(action.kind==="travel")return [EntityType.LOCATION,EntityType.HABITAT].includes(world.entities.get(action.destinationId)?.type as EntityType);
      if(action.kind==="care")return world.optionalModule("companions")?.getCondition(action.companionId)?.handlerId===actor;
      return true;
    });
  }
  set(world:WorldState,input:RoutineDefinition):void {
    const definition=parseRoutineDefinition(input);
    if(!this.canSet(world,definition))throw new Error("Routine unavailable.");
    this.entries.set(definition.id,{...definition,playerId:world.getPlayerId()!,lastAttemptedAt:this.entries.get(definition.id)?.lastAttemptedAt??null});
  }
  remove(id:string):void{if(!this.entries.delete(id))throw new Error("Routine unavailable.");}
  mark(id:string,time:number):void{
    const entry=this.entries.get(id);
    if(!entry||(entry.lastAttemptedAt!==null&&time<=entry.lastAttemptedAt))throw new Error("Repeated routine slot.");
    this.entries.set(id,{...entry,lastAttemptedAt:time});
  }
  restore(input:unknown,world:WorldState):void{
    if(!Array.isArray(input)||input.length>ROUTINE_LIMIT)throw new Error("Invalid saved routines.");
    for(const raw of input){
      const v=record(raw,["id","name","steps","playerId","lastAttemptedAt"]);
      const definition=parseRoutineDefinition({id:v.id,name:v.name,steps:v.steps});
      if(v.playerId!==world.getPlayerId()||typeof v.playerId!=="string"||this.entries.has(definition.id))throw new Error("Invalid routine owner or identity.");
      this.entries.set(definition.id,{...definition,playerId:v.playerId,lastAttemptedAt:v.lastAttemptedAt===null?null:int(v.lastAttemptedAt,0,world.getTime())});
    }
  }
}

function nextSlot(w:WorldState,r:SavedRoutine){
  const now=w.getTime(),date=w.getCurrentDate(),second=date.getUTCHours()*3600+date.getUTCMinutes()*60+date.getUTCSeconds();
  const midnight=now-second;
  for(const day of [0,1,2])for(const step of r.steps){
    const at=midnight+day*ROUTINE_HORIZON+step.minuteOfDay*60;
    if(at>=now&&(r.lastAttemptedAt===null||at>r.lastAttemptedAt))return {at,action:step.action};
  }
  throw new Error("No next routine slot.");
}
function commitmentCutoff(w:WorldState,actor:string):number {
  const deadlines=[
    ...(w.optionalModule("jobs")?.exportSnapshot()??[]).filter(j=>j.courierId===actor&&j.status==="accepted").map(j=>j.deadline),
    ...(w.optionalModule("relationships")?.exportSnapshot().promises??[]).filter(p=>p.status==="pending"&&(p.makerId===actor||p.recipientId===actor)).map(p=>p.deadline)
  ];
  return deadlines.length?Math.max(w.getTime(),Math.min(...deadlines)-COMMITMENT_BUFFER):Infinity;
}
function request(w:WorldState,actorId:string,a:RoutineAction):ActionRequest|undefined{
  if(a.kind==="wait")return {kind:"wait",actorId,durationSeconds:a.requestedSeconds};
  if(a.kind==="care")return w.isModuleEnabled("companions")?{kind:"care",actorId,companionId:a.companionId,task:a.task,durationSeconds:CARE_DURATION[a.task]}:undefined;
  const origin=w.getPlayer()?.locationId;
  const duration=origin?w.routes.getDuration(origin,a.destinationId):undefined;
  return duration===undefined?undefined:{kind:"move",actorId,destinationId:a.destinationId,durationSeconds:duration,viaRoute:true};
}
export interface RoutineAdvance {
  status:"succeeded"|"interrupted"|"blocked"|"failed";
  reason:string;
  steps:{actionId:string;kind:RoutineAction["kind"];status:string;elapsedSeconds:number}[];
}
/** Reuse engine actions and event processing; never run an unapproved substitute. */
export function advanceRoutine(sim:SimulationCoordinator,actor:string,id:string,seconds:number):RoutineAdvance{
  const w=sim.world,start=w.getTime(),target=start+int(seconds,1,ROUTINE_HORIZON);
  if(!canReachTime(w,target)||w.getPlayerId()!==actor||w.playerRoutines.get(id)?.playerId!==actor||w.actions.getPending())throw new Error("Routine unavailable.");
  const steps:RoutineAdvance["steps"]=[];
  const finish=(status:RoutineAdvance["status"],reason:string):RoutineAdvance=>({status,reason,steps});
  while(w.getTime()<target){
    const now=w.getTime();
    if(w.getPlayer()?.status!==EntityStatus.ACTIVE)return finish("blocked","The player is unavailable.");
    if(w.events.getPending().some(e=>e.dueAt<=now&&requiresPlayerDecision(e)))return finish("interrupted","A decision is required.");
    const cutoff=commitmentCutoff(w,actor);
    if(cutoff<=now)return finish("blocked","An existing personal commitment needs attention.");
    const r=w.playerRoutines.get(id)!,slot=nextSlot(w,r);
    const stop=Math.min(target,cutoff,slot.at);
    if(stop>now){
      const outcome=sim.advanceTo(stop);
      if(outcome.interruptedBy)return finish("interrupted","A decision is required.");
      if(outcome.processed.some(e=>e.outcome==="failed")||w.getTime()!==stop)return finish("failed","Time advancement stopped before completion.");
      if(w.getTime()===cutoff)return finish("blocked","An existing personal commitment needs attention.");
      continue;
    }
    if(steps.length>=32)return finish("blocked","Routine action limit reached.");
    const action=request(w,actor,slot.action);
    if(!action||!validateActionRequest(action,w).valid)return finish("blocked","A scheduled step is not currently feasible.");
    const next=nextSlot(w,{...r,lastAttemptedAt:slot.at});
    if(now+action.durationSeconds>Math.min(target,cutoff,next.at))return finish("blocked","A scheduled step does not fit within the approved time or commitment boundary.");
    // Consume the slot only once the action starts, including interruptions.
    const result=sim.submitAction(action);
    if(result.status==="rejected")return finish("blocked","A scheduled step is not currently feasible.");
    w.playerRoutines.mark(id,slot.at);
    steps.push({actionId:result.action.id,kind:slot.action.kind,status:result.status,elapsedSeconds:result.elapsedSeconds});
    if(result.status!=="succeeded")return finish(result.status==="cancelled"?"blocked":result.status,"A scheduled step stopped; no replacement was chosen.");
  }
  return finish("succeeded","Approved routine time reached.");
}
