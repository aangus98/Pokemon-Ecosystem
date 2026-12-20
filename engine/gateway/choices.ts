import { EntityStatus,EntityType } from "../types.js";
import type { WorldState } from "../../saves/worldstate.js";
import { EXPEDITION_DELIVERY_JOB_ID,EXPEDITION_DELIVERY_DEADLINE,EXPEDITION_DELIVERY_PAYOUT,EXPEDITION_STOPS } from "../../scenarios/expedition.js";
import type { PlayerChoice,VisibleFact } from "./contracts.js";

/** Current observable choices. The fixed Saltmarsh trail signs are public
 * local scenario information, not discovery of arbitrary world routes. Do not
 * expose actual remote access status, future events, or hidden occupants. */
export function playerChoices(w:WorldState,playerId:string,status:readonly VisibleFact[]):PlayerChoice[]{
  const player=w.getPlayer();
  if(!player||player.id!==playerId)return [];
  const out:PlayerChoice[]=[];
  const decision=status.find(f=>f.topic==="decision"&&f.factId);
  if(decision?.factId)out.push({label:"Acknowledge the delivered notice",intent:{kind:"acknowledge_event",eventId:decision.factId}});
  const pending=w.actions.getPending();
  if(pending?.request.actorId===playerId){
    if(!decision)out.push({label:"Resume your paused action",intent:{kind:"resume_action",actionId:pending.id}});
    out.push({label:"Cancel your paused action",intent:{kind:"cancel_action",actionId:pending.id}});
    return out;
  }
  if(decision)return out;
  for(const r of w.playerRoutines.list())if(r.playerId===playerId)out.push({label:`Advance routine: ${r.name} (one hour)`,intent:{kind:"advance_routine",routineId:r.id,requestedSeconds:3600}});
  out.push({label:"Wait 15 minutes",intent:{kind:"wait",requestedSeconds:900}},{label:"Wait one hour",intent:{kind:"wait",requestedSeconds:3600}},{label:"Wait until this time tomorrow",intent:{kind:"advance_time",unit:"day",count:1}});
  if(player.locationId===null)return out;
  const place=w.entities.get(player.locationId);
  if(!place||place.status!==EntityStatus.ACTIVE)return out;
  if(w.isModuleEnabled("wildlife")&&place.type===EntityType.HABITAT&&place.habitatProfileId)out.push({label:"Survey for 15 minutes",intent:{kind:"survey",requestedMinutes:15}});
  // These routes were established as the expedition's public local travel map.
  const publicStops:readonly string[]=Object.values(EXPEDITION_STOPS);
  // Fixed signposted paths and advertised durations; never enumerate live route
  // access or expose a newly created route that happens to use familiar names.
  const signs:readonly [string,string,number][]=[
    [EXPEDITION_STOPS.store,EXPEDITION_STOPS.office,35],[EXPEDITION_STOPS.store,EXPEDITION_STOPS.pond,25],
    [EXPEDITION_STOPS.office,EXPEDITION_STOPS.estuary,55],[EXPEDITION_STOPS.office,EXPEDITION_STOPS.pond,50],
    [EXPEDITION_STOPS.pond,EXPEDITION_STOPS.estuary,45]
  ];
  if(w.getMetadata().name==="Saltmarsh Expedition"&&publicStops.includes(place.name)){
    for(const [a,b,minutes] of signs){
      const name=place.name===a?b:place.name===b?a:undefined;
      if(!name)continue;
      const matches=w.entities.getAll().filter(e=>e.name===name&&(e.type===EntityType.HABITAT||e.type===EntityType.LOCATION));
      if(matches.length===1)out.push({label:`Trail sign: ${name} (nominal ${minutes} min; access checked on declaration)`,intent:{kind:"travel",destinationId:matches[0]!.id}});
    }
    if(w.isModuleEnabled("jobs")&&place.name===EXPEDITION_STOPS.store&&!w.jobs.getDelivery(EXPEDITION_DELIVERY_JOB_ID)&&w.getTime()<EXPEDITION_DELIVERY_DEADLINE)
      out.push({label:`Parcel delivery offer at the store (${EXPEDITION_DELIVERY_PAYOUT} coins; deadline 09:00)`,intent:{kind:"accept_job",jobId:EXPEDITION_DELIVERY_JOB_ID}});
  }
  // A separately authored sign is locally visible without revealing remote
  // access restrictions, hidden route failures, or unadvertised paths.
  for(const route of w.routes.getRoutesFrom(place.id)){
    if(route.transport?.signposted!==true)continue;
    const destination=w.entities.get(route.destinationId);
    if(!destination)continue;
    out.push({label:`Signposted ${route.transport.mode} to ${destination.name} (nominal fare ${route.transport.fareCoins} coins; access checked on departure)`,
      intent:route.transport.fareCoins>0?
        {kind:"travel_transport",destinationId:route.destinationId,mode:route.transport.mode}:
        {kind:"travel",destinationId:route.destinationId}});
  }
  // Work posted at this site is public here; its recipient and destination are part of the offer.
  for(const offer of w.optionalModule("jobs")?.getOffersAt(place.id)??[]){
    const destination=w.entities.get(offer.destinationId);
    if(!destination)continue;
    out.push({label:`Posted work: ${offer.description} (to ${destination.name}; ${offer.payout} coins; deadline ${new Date(w.getCurrentDate().getTime()+(offer.deadline-w.getTime())*1000).toISOString()})`,
      intent:{kind:"accept_job",jobId:offer.id}});
  }
  for(const job of w.optionalModule("jobs")?.exportSnapshot()??[]){
    if(job.courierId===playerId&&job.status==="accepted"&&job.destinationId===place.id)
      out.push({label:"Attempt to complete your accepted delivery",intent:{kind:"complete_job",jobId:job.id}});
  }
  for(const c of w.optionalModule("companions")?.exportSnapshot()??[]){
    if(c.handlerId!==playerId)continue;
    const companion=w.entities.get(c.companionId);
    if(companion?.status!==EntityStatus.ACTIVE||companion.locationId!==place.id)continue;
    out.push({label:`Feed ${companion.name}`,intent:{kind:"care",companionId:companion.id,task:"feed"}},
      {label:`Rest with ${companion.name}`,intent:{kind:"care",companionId:companion.id,task:"rest"}});
  }
  // Goods on the shelves of shops here, at their posted prices (III.2.2).
  if(w.isModuleEnabled("economy")){
    for(const shop of w.entities.getAll()){
      if(shop.type!==EntityType.BUSINESS||shop.locationId!==place.id||shop.status!==EntityStatus.ACTIVE)continue;
      for(const s of w.economy.getStock(shop.id)){
        if(w.economy.purchaseBlocker(playerId,shop.id,s.itemId,1))continue;
        out.push({label:`Buy 1 × ${w.entities.get(s.itemId)?.name??"item"} at ${shop.name} (${s.unitPrice} coins)`,intent:{kind:"buy",shopId:shop.id,itemId:s.itemId,quantity:1}});
      }
    }
  }
  // Skills the player already has some grounding in (III.2.1).
  const education=w.optionalModule("education");
  if(education){
    const known=new Set(education.history(playerId).map(e=>e.skillId));
    for(const skill of education.skills())if(known.has(skill.id)&&!education.learningBlocker(playerId,skill.id,1))
      out.push({label:`Study ${skill.name} for an hour`,intent:{kind:"learn",skillId:skill.id,method:"study",requestedMinutes:60}},
        {label:`Practise ${skill.name} for an hour`,intent:{kind:"learn",skillId:skill.id,method:"practice",requestedMinutes:60}});
  }
  return out.slice(0,64);
}
