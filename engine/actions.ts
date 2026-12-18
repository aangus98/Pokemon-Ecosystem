import { TIME } from "./clock.js";
import type { RouteNetwork,TransportMode } from "./routes.js";
import type { EntityRegistry } from "./entities.js";
import type { EventEngine, WorldEvent } from "./events.js";
import type { DiceResult, RandomEngine } from "./random.js";
import type { EntityId, HumanAttributes, LocationId, SimulationTime } from "./types.js";
import type { CareTask, CompanionSystem } from "../systems/companions.js";
import type { EcologySystem, TidePhase } from "../systems/ecology.js";
import type { WildlifeEvidence, WildlifeSystem } from "../systems/pokemon.js";
import {
  canReachTime, checkModifier, getActionBlocker, validateActionRequest, validateActionSnapshot
} from "./validation.js";

export interface ActionCheck {
  attribute: keyof HumanAttributes;
  attributeModifier: number;
  skill: { id: string; rank: number };
  circumstances: readonly { source: string; modifier: number }[];
  difficulty: number;
  stakes: { success: string; failure: string };
}

interface ActionOptions {
  actorId: EntityId;
  durationSeconds: number;
}

// These are engine declarations. Gameplay rules supply movement duration,
// feasibility beyond entity state, and any consequential check and stakes.
export type ActionRequest =
  | (ActionOptions & { kind: "wait" })
  | (ActionOptions & { kind: "dialogue"; npcId: EntityId; playerWords: string; npcWords: string })
  | (ActionOptions & { kind: "survey"; trackerId?: EntityId; station?: "blind"; supervisorId?: EntityId })
  | (ActionOptions & { kind: "care"; task: CareTask; companionId: EntityId })
  | (ActionOptions & { kind: "move"; destinationId: LocationId; viaRoute?: true; transportMode?:TransportMode; check?: ActionCheck });

export type SurveyInterval = { startedAt: SimulationTime; endedAt: SimulationTime } & (
  | { status: "completed"; tide: TidePhase | null; evidence: WildlifeEvidence[] }
  | { status: "interrupted"; reason: string; eventId?: string }
);

export interface SurveyNotes {
  actionId: string;
  habitatId: LocationId;
  status: ActionRecord["status"] | "pending";
  intervals: SurveyInterval[];
  station?: "blind";
}

export interface PendingAction {
  id: string;
  request: ActionRequest;
  originId: LocationId | null;
  startedAt: SimulationTime;
  dueAt: SimulationTime;
  surveyIntervals?: SurveyInterval[];
}

export interface ActionRecord {
  action: PendingAction;
  status: "succeeded" | "failed" | "blocked" | "cancelled";
  endedAt: SimulationTime;
  elapsedSeconds: number;
  roll: DiceResult | null;
  reason: string | null;
}

export type ActionResult = ActionRecord | {
  action: PendingAction;
  status: "interrupted";
  event: WorldEvent;
  elapsedSeconds: number;
};

export interface ActionSnapshot {
  nextSequence: number;
  pending: PendingAction | null;
  history: ActionRecord[];
}

interface ActionContext {
  isModuleEnabled?(id:string):boolean;
  entities: EntityRegistry;
  events: EventEngine;
  random: RandomEngine;
  ecology: EcologySystem;
  companions: CompanionSystem;
  routes?: RouteNetwork;
  wildlife: WildlifeSystem;
  getTime(): SimulationTime;
  getCurrentDate(): Date;
}

export class ActionEngine {
  private nextSequence: number;
  private pending: PendingAction | null;
  private readonly history = new Map<string, ActionRecord>();
  private advancing = false;

  constructor(private readonly context: ActionContext, snapshot?: ActionSnapshot) {
    if (snapshot) validateActionSnapshot(snapshot);
    this.nextSequence = snapshot?.nextSequence ?? 1;
    this.pending = structuredClone(snapshot?.pending ?? null);
    for (const record of snapshot?.history ?? []) {
      this.history.set(record.action.id, structuredClone(record));
    }
  }

  begin(request: ActionRequest): PendingAction {
    if (this.pending) {
      throw new Error("Resolve or cancel the pending action first.");
    }
    const validation = validateActionRequest(request, this.context);
    if (!validation.valid) throw new Error(validation.issue.message);

    const startedAt = this.context.getTime();
    const dueAt = startedAt + validation.request.durationSeconds;
    if (this.nextSequence >= Number.MAX_SAFE_INTEGER) {
      throw new Error("Action sequence overflow.");
    }

    const action: PendingAction = {
      id: `action-${this.nextSequence}`,
      request: validation.request,
      originId: validation.originId,
      startedAt,
      dueAt
    };

    if (action.request.kind === "survey") action.surveyIntervals = [];
    this.nextSequence++;
    this.pending = action;
    return structuredClone(action);
  }

  advance(id: string): ActionResult {
    const previous = this.history.get(id);
    if (previous) return structuredClone(previous);
    if (this.advancing) throw new Error("Action advancement is already running.");

    const action = this.requirePending(id);
    this.advancing = true;
    try {
      let blocker = getActionBlocker(action.request, this.context, action.originId)?.message ?? null;
      if (blocker) return this.finish(action, "blocked", blocker);
      if (!canReachTime(this.context, action.dueAt)) {
        return this.finish(action, "blocked", "The action completion time is no longer reachable.");
      }

      do {
        const intervalStart = this.surveyIntervalStart(action);
        const target = action.surveyIntervals
          ? Math.min(intervalStart + TIME.QUARTER_HOUR, action.dueAt)
          : action.dueAt;
        if (target < this.context.getTime()) {
          return this.finish(action, "blocked", "Time advanced past the observation interval.");
        }
        const events = this.context.events.processUntil(target, {
          interruptForPlayer: true,
          stopAfterEvent: () => {
            blocker = getActionBlocker(action.request, this.context, action.originId)?.message ?? null;
            return blocker !== null;
          }
        });
        if (events.interruptedBy) {
          this.interruptSurvey(action, `Paused for ${events.interruptedBy.type}.`, events.interruptedBy.id);
          return {
            action: structuredClone(action),
            status: "interrupted",
            event: events.interruptedBy,
            elapsedSeconds: events.reachedTime - action.startedAt
          };
        }

        const failedEvent = events.processed.at(-1);
        if (failedEvent?.outcome === "failed") {
          return this.finish(
            action, "blocked", `Event ${failedEvent.event.id} failed: ${failedEvent.reason}`
          );
        }
        blocker ??= getActionBlocker(action.request, this.context, action.originId)?.message ?? null;
        if (blocker) return this.finish(action, "blocked", blocker);
        if (action.surveyIntervals && action.originId !== null && target > intervalStart) {
          const tracker = action.request.kind === "survey" && target - intervalStart === TIME.QUARTER_HOUR
            ? action.request.trackerId : undefined;
          const evidence = this.context.wildlife.observeHabitat(
            action.originId, tracker ? this.context.companions.getTrackDetectionWindow(tracker) : undefined
          );
          if (tracker) this.context.companions.finishTrackInterval(tracker, this.context.getCurrentDate());
          action.surveyIntervals.push({
            status: "completed",
            startedAt: intervalStart,
            endedAt: target,
            tide: this.context.ecology.getFieldGuide(action.originId)?.tide ?? null,
            evidence
          });
        }
        if (this.context.getTime() < action.dueAt) {
          blocker = getActionBlocker(action.request, this.context, action.originId)?.message ?? null;
          if (blocker) return this.finish(action, "blocked", blocker);
        }
      } while (this.context.getTime() < action.dueAt);

      const request = action.request;
      if (request.kind === "care") {
        this.context.companions.finishCare(request.actorId, request.companionId, request.task);
      }
      if (request.kind !== "move") return this.finish(action, "succeeded");

      const check = request.check;
      const roll = check ? this.context.random.dice(1, 20, checkModifier(check)) : null;
      if (check && roll && roll.total < check.difficulty) {
        return this.finish(action, "failed", check.stakes.failure, roll);
      }

      this.context.entities.move(request.actorId, request.destinationId, this.context.getTime());
      if(this.context.isModuleEnabled?.("companions")!==false)this.context.companions.followMovement(request.actorId, action.originId, request.destinationId);
      return this.finish(action, "succeeded", check?.stakes.success ?? null, roll);
    } finally {
      this.advancing = false;
    }
  }

  cancel(id: string): ActionRecord {
    const previous = this.history.get(id);
    if (previous) return structuredClone(previous);
    if (this.advancing) throw new Error("Action advancement is already running.");
    return this.finish(this.requirePending(id), "cancelled", "Action cancelled.");
  }

  recheckPending(eventFailure?: string): ActionRecord | null {
    if (this.advancing) throw new Error("Action advancement is already running.");
    const action = this.pending;
    if (!action) return null;

    const reason = eventFailure ?? getActionBlocker(action.request, this.context, action.originId)?.message;
    return reason ? this.finish(action, "blocked", reason) : null;
  }

  getPending(): PendingAction | null {
    return structuredClone(this.pending);
  }

  getSurveyNotes(observerId: EntityId): SurveyNotes[] {
    const notes: SurveyNotes[] = [];
    function add(action: PendingAction, status: SurveyNotes["status"]): void {
      if (action.request.actorId === observerId && action.surveyIntervals && action.originId !== null) {
        notes.push({
          actionId: action.id, habitatId: action.originId, status, intervals: action.surveyIntervals,
          ...(action.request.kind === "survey" && action.request.station && { station: action.request.station })
        });
      }
    }

    for (const record of this.history.values()) add(record.action, record.status);
    if (this.pending) add(this.pending, "pending");
    return structuredClone(notes);
  }

  exportSnapshot(): ActionSnapshot {
    return structuredClone({
      nextSequence: this.nextSequence,
      pending: this.pending,
      history: [...this.history.values()]
    });
  }

  private requirePending(id: string): PendingAction {
    if (!this.pending || this.pending.id !== id) throw new Error(`Unknown action ${id}.`);
    return this.pending;
  }

  private surveyIntervalStart(action: PendingAction): SimulationTime {
    return action.surveyIntervals?.at(-1)?.endedAt ?? action.startedAt;
  }

  private interruptSurvey(action: PendingAction, reason: string, eventId?: string): void {
    if (!action.surveyIntervals) return;
    const prior = action.surveyIntervals.at(-1);
    if (eventId !== undefined && prior?.status === "interrupted" && prior.eventId === eventId) return;

    const startedAt = this.surveyIntervalStart(action);
    const endedAt = this.context.getTime();
    if (eventId === undefined && endedAt === startedAt && prior) return;
    action.surveyIntervals.push({
      status: "interrupted", startedAt, endedAt, reason, ...(eventId === undefined ? {} : { eventId })
    });
  }

  private finish(
    action: PendingAction,
    status: ActionRecord["status"],
    reason: string | null = null,
    roll: DiceResult | null = null
  ): ActionRecord {
    if (status === "blocked" || status === "cancelled") {
      this.interruptSurvey(action, reason ?? "Survey ended early.");
    }
    const endedAt = this.context.getTime();
    const record = { action, status, endedAt, elapsedSeconds: endedAt - action.startedAt, reason, roll };
    this.history.set(action.id, record);
    this.pending = null;
    return structuredClone(record);
  }
}
