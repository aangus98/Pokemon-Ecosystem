import { containmentProblem } from "./places.js";
import { TIME } from "./clock.js";
import type { EventEngine } from "./events.js";
import { DIALOGUE_DURATION, validWords } from "../systems/dialogue.js";
import type { ActionCheck, ActionRequest, ActionSnapshot, PendingAction } from "./actions.js";
import type { RouteNetwork } from "./routes.js";
import type { EntityRegistry } from "./entities.js";
import { EntityStatus, EntityType, SimulationTier } from "./types.js";
import type { LocationId } from "./types.js";
import { CARE_DURATION } from "../systems/companions.js";
import type { WildlifeSystem } from "../systems/pokemon.js";
import type { CompanionSystem } from "../systems/companions.js";
import { hasHabitatProfile, isHabitatConditions } from "../systems/ecology.js";

export interface ValidationIssue {
  code: "invalid_action" | "invalid_duration" | "invalid_check" | "actor_unavailable" |
    "actor_relocated" | "destination_unavailable" | "already_at_destination" | "survey_site_unavailable" |
    "action_pending" | "dialogue_unavailable" | "care_unavailable" | "route_unavailable" | "invalid_world" | "invalid_entity" | "invalid_player";
  message: string;
}

interface ActionValidationContext {
  entities: EntityRegistry;
  companions?: CompanionSystem;
  events?: EventEngine;
  routes?: RouteNetwork;
  wildlife?: WildlifeSystem;
  isModuleEnabled?(id:string):boolean;
  getTime(): number;
  getCurrentDate?(): Date;
}

export type ActionValidationResult =
  | { valid: true; request: ActionRequest; originId: LocationId | null }
  | { valid: false; issue: ValidationIssue };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isTime(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isPlace(type: EntityType): boolean {
  return type === EntityType.LOCATION || type === EntityType.HABITAT;
}

const attributes = new Set(["strength", "dexterity", "constitution", "intelligence", "wisdom", "charisma"]);

function parseCheck(value: unknown): ActionCheck {
  if (
    !isRecord(value) || !isText(value.attribute) || !attributes.has(value.attribute) ||
    typeof value.attributeModifier !== "number" || !isRecord(value.skill) ||
    !isText(value.skill.id) || !isTime(value.skill.rank) ||
    !Array.isArray(value.circumstances) || !isTime(value.difficulty) || value.difficulty === 0 ||
    !isRecord(value.stakes) || !isText(value.stakes.success) || !isText(value.stakes.failure)
  ) {
    throw new Error("Invalid action check or stakes.");
  }
  const circumstances = value.circumstances.map((entry: unknown) => {
    if (!isRecord(entry) || !isText(entry.source) || typeof entry.modifier !== "number") {
      throw new Error("Invalid circumstance modifier.");
    }
    return { source: entry.source.trim(), modifier: entry.modifier };
  });
  const check: ActionCheck = {
    attribute: value.attribute as ActionCheck["attribute"],
    attributeModifier: value.attributeModifier,
    skill: { id: value.skill.id, rank: value.skill.rank },
    circumstances,
    difficulty: value.difficulty,
    stakes: { success: value.stakes.success, failure: value.stakes.failure }
  };
  checkModifier(check);
  return check;
}

export function checkModifier(check: ActionCheck): number {
  const sources = new Set<string>();
  let total = BigInt(0);

  for (const modifier of [check.attributeModifier, check.skill.rank]) {
    if (!Number.isSafeInteger(modifier)) throw new Error("Invalid action check modifier.");
    total += BigInt(modifier);
  }
  for (const circumstance of check.circumstances) {
    if (sources.has(circumstance.source) || !Number.isSafeInteger(circumstance.modifier)) {
      throw new Error("Invalid or duplicate circumstance modifier.");
    }
    sources.add(circumstance.source);
    total += BigInt(circumstance.modifier);
  }

  if (!Number.isSafeInteger(Number(total)) || !Number.isSafeInteger(Number(total + 20n))) {
    throw new Error("Action check modifier is out of range.");
  }
  return Number(total);
}

function readAction(
  value: unknown, now: number
): { request: ActionRequest } | { issue: ValidationIssue } {
  if (
    !isRecord(value) || !isText(value.actorId) ||
    (value.kind !== "wait" && value.kind !== "move" && value.kind !== "survey" && value.kind !== "care" && value.kind !== "dialogue")
  ) {
    return { issue: { code: "invalid_action", message: "Unknown action kind or missing actor." } };
  }
  if (!isTime(value.durationSeconds) || !isTime(now + value.durationSeconds)) {
    return { issue: { code: "invalid_duration", message: "Invalid action duration." } };
  }

  const common = { actorId: value.actorId, durationSeconds: value.durationSeconds };
  if (value.kind === "wait" || value.kind === "survey") {
    if (value.check !== undefined) {
      const message = value.kind === "wait"
        ? "Waiting does not use an action check."
        : "Surveys do not use an action check.";
      return { issue: { code: "invalid_check", message } };
    }
    if (value.kind === "survey" && value.durationSeconds === 0) {
      return { issue: { code: "invalid_duration", message: "A survey needs a positive duration." } };
    }
    if (value.kind === "wait") return { request: { ...common, kind: "wait" } };
    const { trackerId, station, supervisorId } = value;
    if (
      (trackerId !== undefined && !isText(trackerId)) ||
      (station !== undefined && station !== "blind") ||
      (supervisorId !== undefined && (!isText(supervisorId) || station !== "blind"))
    ) return { issue: { code: "invalid_action", message: "Invalid survey assistance or station." } };
    if (trackerId !== undefined && value.durationSeconds % TIME.QUARTER_HOUR !== 0) {
      return { issue: { code: "invalid_duration", message: "Tracking uses complete 15-minute search intervals." } };
    }
    return { request: {
      ...common, kind: "survey", ...(trackerId && { trackerId }), ...(station && { station }),
      ...(supervisorId && { supervisorId })
    } };
  }
  if (value.kind === "dialogue") {
    if (!isText(value.npcId) || !validWords(value.playerWords) || !validWords(value.npcWords) ||
        value.durationSeconds !== DIALOGUE_DURATION || value.check !== undefined) {
      return { issue: { code:"invalid_action", message:"Invalid dialogue declaration." } };
    }
    return { request:{...common,kind:"dialogue",npcId:value.npcId,playerWords:value.playerWords,npcWords:value.npcWords} };
  }
  if (value.kind === "care") {
    const { task, companionId } = value;
    if ((task !== "feed" && task !== "rest") || !isText(companionId)) {
      return { issue: { code: "invalid_action", message: "A care action needs a task and companion." } };
    }
    if (value.durationSeconds !== CARE_DURATION[task]) {
      return { issue: { code: "invalid_duration", message: "Invalid duration for this care task." } };
    }
    if (value.check !== undefined) {
      return { issue: { code: "invalid_check", message: "Routine care does not use an action check." } };
    }
    return { request: { ...common, kind: "care", task, companionId } };
  }
  if (!isText(value.destinationId)) {
    return { issue: { code: "destination_unavailable", message: "The destination is unavailable." } };
  }

  const request: ActionRequest = { ...common, kind: "move", destinationId: value.destinationId };
  if (value.viaRoute !== undefined) {
    if (value.viaRoute !== true) {
      return { issue: { code: "invalid_action", message: "Invalid route requirement." } };
    }
    request.viaRoute = true;
  }
  if (value.transportMode !== undefined) {
    if(value.viaRoute!==undefined||!["walk","bicycle","road_vehicle","rail","ferry"].includes(value.transportMode as string))
      return {issue:{code:"invalid_action",message:"Invalid transport declaration."}};
    request.transportMode=value.transportMode as "walk"|"bicycle"|"road_vehicle"|"rail"|"ferry";
  }
  if (value.check !== undefined) {
    try {
      request.check = parseCheck(value.check);
    } catch (error) {
      return { issue: { code: "invalid_check", message: (error as Error).message } };
    }
  }
  return { request };
}

export function getActionBlocker(
  request: ActionRequest, context: ActionValidationContext, originId: LocationId | null
): ValidationIssue | null {
  const actor = context.entities.get(request.actorId);
  if (
    !actor || actor.status !== EntityStatus.ACTIVE ||
    (actor.type !== EntityType.HUMAN && actor.type !== EntityType.POKEMON) ||
    actor.updatedAt > context.getTime()
  ) {
    return { code: "actor_unavailable", message: "The actor is unavailable." };
  }
  if (actor.locationId !== originId) {
    return { code: "actor_relocated", message: "The actor's location changed." };
  }
  if (request.kind === "dialogue") {
    const npc=context.entities.get(request.npcId);
    const place=originId===null?undefined:context.entities.get(originId);
    const busy=context.events?.getPending().some(event=>event.type==="human.urgent-care-end" &&
      event.entityIds[0]===request.npcId && event.dueAt>context.getTime());
    if (actor.type!==EntityType.HUMAN || !npc || npc.id===actor.id || npc.type!==EntityType.HUMAN ||
        npc.status!==EntityStatus.ACTIVE || npc.updatedAt>context.getTime() || npc.locationId!==originId ||
        !place || !isPlace(place.type) || place.status!==EntityStatus.ACTIVE || busy) {
      return {code:"dialogue_unavailable",message:"The other participant is unavailable for conversation."};
    }
  }
  if (request.kind === "care") {
    if (context.isModuleEnabled?.("companions")===false||!context.companions) return { code: "care_unavailable", message: "Companion care is unavailable." };
    const message = context.companions.getBlocker(actor.id, request.companionId, request.task);
    return message ? { code: "care_unavailable", message } : null;
  }
  if (request.kind === "survey") {
    if(context.isModuleEnabled?.("wildlife")===false)return {code:"survey_site_unavailable",message:"Wildlife survey module is disabled."};
    const habitat = originId === null ? undefined : context.entities.get(originId);
    if (
      actor.type !== EntityType.HUMAN || habitat?.type !== EntityType.HABITAT ||
      habitat.status !== EntityStatus.ACTIVE || !habitat.habitatProfileId ||
      !hasHabitatProfile(habitat.habitatProfileId)
    ) {
      return { code: "survey_site_unavailable", message: "A human observer must be at an open, profiled habitat." };
    }
    if (request.supervisorId) {
      const supervisor = context.entities.get(request.supervisorId);
      if (
        supervisor?.type !== EntityType.HUMAN || supervisor.id === actor.id ||
        supervisor.status !== EntityStatus.ACTIVE || supervisor.locationId !== originId ||
        supervisor.updatedAt > context.getTime()
      ) return { code: "survey_site_unavailable", message: "The survey supervisor must be present." };
    }
    if (request.trackerId) {
      const reason = context.isModuleEnabled?.("companions")!==false&&context.companions
        ? context.companions.getTrackingBlocker(actor.id, request.trackerId)
        : "Companion tracking is unavailable.";
      if (reason) return { code: "care_unavailable", message: reason };
      if (originId !== null && context.wildlife?.isDisturbed(originId)) {
        return { code: "care_unavailable", message: "The companion withdraws from the disturbance." };
      }
    }
  }
  if (request.kind === "move") {
    if(request.transportMode){
      const route=originId===null?undefined:context.routes?.getTransport(originId,request.destinationId);
      if(!route||route.closed||route.transport?.mode!==request.transportMode||route.durationSeconds!==request.durationSeconds)
        return {code:"route_unavailable",message:"The approved transport service is unavailable."};
    }
    if (request.viaRoute && (
      originId === null || context.routes?.getDuration(originId, request.destinationId) === undefined
    )) {
      return { code: "route_unavailable", message: "The direct trail is unavailable." };
    }
    const destination = context.entities.get(request.destinationId);
    if (!destination || destination.status !== EntityStatus.ACTIVE || !isPlace(destination.type)) {
      return { code: "destination_unavailable", message: "The destination is unavailable." };
    }
    if (destination.id === originId) {
      return { code: "already_at_destination", message: "The actor is already at the destination." };
    }
  }
  return null;
}

export function canReachTime(context: ActionValidationContext, time: number): boolean {
  const now = context.getTime();
  if (!isTime(time) || time < now) return false;

  const currentDate = context.getCurrentDate?.();
  return !currentDate || Number.isFinite(
    new Date(currentDate.getTime() + (time - now) * 1000).getTime()
  );
}

export function validateActionRequest(value: unknown, context: ActionValidationContext): ActionValidationResult {
  const now = context.getTime();
  const parsed = readAction(value, now);
  if ("issue" in parsed) return { valid: false, issue: parsed.issue };

  const { request } = parsed;
  if (!canReachTime(context, now + request.durationSeconds)) {
    return { valid: false, issue: { code: "invalid_duration", message: "Invalid action duration." } };
  }
  const originId = context.entities.get(request.actorId)?.locationId ?? null;
  const issue = getActionBlocker(request, context, originId);
  return issue ? { valid: false, issue } : { valid: true, request, originId };
}

function validateSurveyIntervals(action: PendingAction, lastPossibleEnd: number): void {
  const intervals = action.surveyIntervals;
  if (action.request.kind !== "survey" && intervals === undefined) return;
  if (action.request.kind !== "survey" || action.originId === null || !Array.isArray(intervals)) {
    throw new Error("Invalid saved survey intervals.");
  }

  let cursor = action.startedAt;
  for (const interval of intervals) {
    if (
      !interval || interval.startedAt !== cursor || !isTime(interval.endedAt) ||
      interval.endedAt < cursor || interval.endedAt > lastPossibleEnd
    ) {
      throw new Error("Invalid saved survey interval timing.");
    }
    if (interval.status === "completed") {
      if (
        interval.endedAt !== Math.min(cursor + TIME.QUARTER_HOUR, action.dueAt) ||
        interval.endedAt === cursor ||
        !(interval.tide === null || ["high", "falling", "low", "rising"].includes(interval.tide)) ||
        !Array.isArray(interval.evidence) || !interval.evidence.every(entry =>
          entry && isText(entry.speciesId) && (
            (entry.kind === "sighting" && ["foraging", "resting", "moving"].includes(entry.behavior)) ||
            (entry.kind === "sign" && entry.sign === "tracks" &&
              (entry.detectedBy === undefined || entry.detectedBy === "companion"))
          )
        )
      ) {
        throw new Error("Invalid saved survey observation.");
      }
    } else if (
      interval.status !== "interrupted" || !isText(interval.reason) ||
      (interval.eventId !== undefined && !isText(interval.eventId))
    ) {
      throw new Error("Invalid saved survey interruption.");
    }
    cursor = interval.endedAt;
  }
}

export function validateActionSnapshot(snapshot: ActionSnapshot): void {
  if (!isTime(snapshot.nextSequence) || snapshot.nextSequence === 0 || !Array.isArray(snapshot.history)) {
    throw new Error("Invalid saved action sequence or history.");
  }
  const ids = new Set<string>();
  function validate(action: PendingAction): void {
    if (!action || typeof action.id !== "string") {
      throw new Error("Invalid saved action identity.");
    }
    const sequence = Number(action.id.slice(7));
    if (
      !isTime(sequence) || sequence === 0 || action.id !== `action-${sequence}` ||
      sequence >= snapshot.nextSequence || ids.has(action.id) ||
      !isTime(action.startedAt) || !isTime(action.dueAt) ||
      (action.originId !== null && !isText(action.originId))
    ) {
      throw new Error("Invalid saved action identity or timing.");
    }
    const parsed = readAction(action.request, action.startedAt);
    if ("issue" in parsed || action.dueAt !== action.startedAt + parsed.request.durationSeconds) {
      throw new Error("Invalid saved action request or duration.");
    }
    ids.add(action.id);
  }

  for (const record of snapshot.history) {
    if (!record) throw new Error("Invalid saved action outcome.");
    validate(record.action);
    if (
      !["succeeded", "failed", "blocked", "cancelled"].includes(record.status) ||
      !isTime(record.endedAt) || record.endedAt < record.action.startedAt ||
      record.elapsedSeconds !== record.endedAt - record.action.startedAt
    ) {
      throw new Error("Invalid saved action outcome.");
    }
    validateSurveyIntervals(record.action, record.endedAt);
    if (["care","dialogue"].includes(record.action.request.kind) && record.status === "succeeded" && record.endedAt !== record.action.dueAt) {
      throw new Error("Invalid saved care or dialogue completion.");
    }
    if (record.action.request.kind === "survey" && record.status === "succeeded" &&
      (record.endedAt !== record.action.dueAt || record.action.surveyIntervals?.at(-1)?.endedAt !== record.endedAt)
    ) {
      throw new Error("Invalid saved survey completion.");
    }
  }
  if (snapshot.pending !== null) {
    validate(snapshot.pending);
    validateSurveyIntervals(snapshot.pending, snapshot.pending.dueAt);
  }
}

interface WorldValidationContext extends ActionValidationContext {
  getCurrentDate(): Date;
  getTurn(): number;
  getPlayerId(): string | null;
}

export function validateWorld(world: WorldValidationContext): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const now = world.getTime();
  if (!isTime(now) || !isTime(world.getTurn()) || !Number.isFinite(world.getCurrentDate().getTime())) {
    issues.push({ code: "invalid_world", message: "The world clock or turn is invalid." });
  }

  const entities = world.entities.getAll();
  const byId = new Map(entities.map(entity => [entity.id, entity]));
  const entityTypes = new Set(Object.values(EntityType));
  const entityStatuses = new Set(Object.values(EntityStatus));
  for (const entity of entities) {
    if (
      !isText(entity.id) || !isText(entity.name) ||
      !entityTypes.has(entity.type) || !entityStatuses.has(entity.status) ||
      !Number.isInteger(entity.simulationTier) ||
      entity.simulationTier < SimulationTier.ACTIVE || entity.simulationTier > SimulationTier.GLOBAL ||
      !isTime(entity.createdAt) || !isTime(entity.updatedAt) ||
      entity.createdAt > entity.updatedAt || entity.updatedAt > now
    ) {
      issues.push({ code: "invalid_entity", message: `Entity ${entity.id} has invalid data or timestamps.` });
    }
    if (
      entity.habitatProfileId !== undefined &&
      (entity.type !== EntityType.HABITAT || !hasHabitatProfile(entity.habitatProfileId))
    ) {
      issues.push({ code: "invalid_entity", message: `Entity ${entity.id} has an invalid habitat profile.` });
    }
    if (entity.placeKind !== undefined && entity.locationId === null)
      issues.push({ code: "invalid_entity", message: `Entity ${entity.id}: a ${entity.placeKind} needs a parent place.` });
    if (entity.habitatConditions !== undefined &&
      (entity.type !== EntityType.HABITAT || !entity.habitatProfileId || !isHabitatConditions(entity.habitatConditions))
    ) {
      issues.push({ code: "invalid_entity", message: `Entity ${entity.id} has invalid habitat conditions.` });
    }
    if (entity.locationId !== null) {
      const location = byId.get(entity.locationId);
      // Locations and habitats can be nested, but a location cannot contain itself.
      if (!location || !isPlace(location.type) || location.id === entity.id) {
        issues.push({ code: "invalid_entity", message: `Entity ${entity.id} has an invalid location.` });
      }
      const nesting = location && containmentProblem(entity, location);
      if (nesting) issues.push({ code: "invalid_entity", message: `Entity ${entity.id}: ${nesting}` });
    }
  }

  const playerId = world.getPlayerId();
  if (playerId !== null && byId.get(playerId)?.type !== EntityType.HUMAN) {
    issues.push({ code: "invalid_player", message: "The player must reference a human entity." });
  }
  return issues;
}
