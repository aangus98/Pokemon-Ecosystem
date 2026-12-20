import type { ActionCheck, ActionRecord, ActionResult } from "./actions.js";
import { requiresPlayerDecision } from "./events.js";
import type { EventHandler, EventProcessingResult } from "./events.js";
import type { EntityId, LocationId, SimulationTime } from "./types.js";
import { canReachTime, validateActionRequest, validateWorld } from "./validation.js";
import type { ValidationIssue } from "./validation.js";
import { WorldState } from "../saves/worldstate.js";
import type { WorldSnapshot } from "../saves/worldstate.js";
import { CARE_DURATION } from "../systems/companions.js";
import type { CareTask } from "../systems/companions.js";
import { isNotable, planAdvance } from "../systems/timekeeping.js";
import type { AdvanceEntry, AdvanceRequest, AdvanceStop } from "../systems/timekeeping.js";

export type SimulationActionResult =
  | ActionResult
  | { status: "rejected"; issue: ValidationIssue };

export interface DecisionResult {
  events: EventProcessingResult;
  blockedAction: ActionRecord | null;
}

export class SimulationCoordinator {
  private running = false;

  constructor(readonly world: WorldState) {
    const issues = validateWorld(world);
    if (issues.length) throw new Error(issues.map(issue => issue.message).join(" "));
  }

  static fromSnapshot(snapshot: WorldSnapshot): SimulationCoordinator {
    return new SimulationCoordinator(WorldState.fromSnapshot(snapshot));
  }

  checkpoint(): WorldSnapshot {
    if (this.running) throw new Error("Cannot save during a simulation step.");
    const issues = validateWorld(this.world);
    if (issues.length) throw new Error(issues.map(issue => issue.message).join(" "));
    return this.world.exportSnapshot();
  }

  registerEventHandler(type: string, handler: EventHandler): void {
    this.world.events.registerHandler(type, handler);
  }

  submitAction(request: unknown): SimulationActionResult {
    return this.step(() => {
      if (this.world.actions.getPending()) {
        return {
          status: "rejected",
          issue: { code: "action_pending", message: "Resolve or cancel the pending action first." }
        };
      }
      const validation = validateActionRequest(request, this.world);
      if (!validation.valid) return { status: "rejected", issue: validation.issue };

      this.requireTurnCapacity();
      return this.runAction(this.world.actions.begin(validation.request).id);
    });
  }

  travelTo(actorId: EntityId, destinationId: LocationId, check?: ActionCheck): SimulationActionResult {
    const actor = this.world.entities.get(actorId);
    const durationSeconds = actor?.locationId
      ? this.world.routes.getDuration(actor.locationId, destinationId)
      : undefined;
    if (durationSeconds === undefined) {
      return {
        status: "rejected",
        issue: { code: "route_unavailable", message: "There is no open direct route from the actor's current location." }
      };
    }
    return this.submitAction({ kind: "move", actorId, destinationId, durationSeconds, viaRoute: true, check });
  }

  careFor(actorId: EntityId, companionId: EntityId, task: CareTask): SimulationActionResult {
    return this.submitAction({ kind: "care", actorId, companionId, task, durationSeconds: CARE_DURATION[task] });
  }

  resumeAction(): ActionResult {
    return this.step(() => {
      const pending = this.world.actions.getPending();
      if (!pending) throw new Error("There is no action to resume.");
      this.requireTurnCapacity();
      return this.runAction(pending.id);
    });
  }

  cancelAction(): ActionRecord {
    return this.step(() => {
      const pending = this.world.actions.getPending();
      if (!pending) throw new Error("There is no action to cancel.");
      return this.world.actions.cancel(pending.id);
    });
  }

  advanceTo(time: SimulationTime): EventProcessingResult {
    return this.step(() => {
      if (this.world.actions.getPending()) {
        throw new Error("Resolve or cancel the pending action before advancing idle time.");
      }
      if (!canReachTime(this.world, time)) throw new Error("Invalid simulation target time.");
      return this.world.events.processUntil(time, { interruptForPlayer: true });
    });
  }

  /**
   * Adaptive advancement (II.10.4): by a calendar span, until a date, or until the next
   * notable event. Stops early for a decision the player must make or a failed handler.
   * The advance is logged when the timekeeping module is enabled.
   */
  advance(request: AdvanceRequest): AdvanceEntry {
    return this.step(() => {
      if (this.world.actions.getPending()) throw new Error("Resolve or cancel the pending action before advancing idle time.");
      const plan = planAdvance(this.world, request), from = this.world.getTime(), before = this.world.events.historyLength();
      if (!canReachTime(this.world, plan.target)) throw new Error("Invalid simulation target time.");
      const types = request.kind === "next-event" ? request.types : undefined;
      let notable: { id: string; type: string; at: number } | undefined;
      const result = this.world.events.processUntil(plan.target, {
        interruptForPlayer: true,
        ...(request.kind === "next-event" && { stopAfterEvent: () => {
          const last = this.world.events.lastProcessed();
          if (!last || !isNotable(last, types)) return false;
          notable = { id: last.id, type: last.type, at: this.world.getTime() };
          return true;
        } })
      });
      const failed = result.processed.at(-1)?.outcome === "failed" ? result.processed.at(-1)! : undefined;
      const stopped: AdvanceStop = result.interruptedBy ? "decision" : failed ? "failure" : notable ? "notable" : "reached";
      const event = result.interruptedBy ? { id: result.interruptedBy.id, type: result.interruptedBy.type, at: result.interruptedBy.dueAt }
        : failed ? { id: failed.event.id, type: failed.event.type, at: failed.processedAt } : notable;
      const entry = { request: structuredClone(request), label: plan.label, from, target: plan.target, to: this.world.getTime(), stopped,
        ...(event && { event }), recorded: this.world.events.historyLength() - before, routine: result.routine ?? 0 };
      return this.world.optionalModule("timekeeping")?.record(entry) ?? { seq: 0, ...entry };
    });
  }

  acknowledgeEvent(id: string): DecisionResult {
    return this.step(() => {
      const time = this.world.getTime();
      const event = this.world.events.getPending()[0];
      if (!event || event.id !== id || event.dueAt > time || !requiresPlayerDecision(event)) {
        throw new Error("This event is not awaiting a player decision.");
      }

      // Process one decision at a time, including simultaneous decisions.
      const events = this.world.events.processUntil(time, {
        interruptForPlayer: true,
        acknowledgedEventId: id,
        stopAfterEvent: () => true
      });
      const record = events.processed[0];
      const failure = record?.outcome === "failed" ? `Event ${id} failed: ${record.reason}` : undefined;
      const blockedAction = this.world.actions.recheckPending(failure);
      return { events, blockedAction };
    });
  }

  private requireTurnCapacity(): void {
    if (this.world.getTurn() >= Number.MAX_SAFE_INTEGER) {
      throw new Error("Simulation turn counter overflow.");
    }
  }

  private runAction(id: string): ActionResult {
    const result = this.world.actions.advance(id);
    if (result.status === "succeeded" || result.status === "failed") {
      this.world.incrementTurn();
    }
    return result;
  }

  private step<T>(operation: () => T): T {
    if (this.running) throw new Error("A simulation step is already running.");
    this.running = true;
    try {
      return operation();
    } finally {
      this.running = false;
    }
  }
}
