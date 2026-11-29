import type { EntityRegistry } from "./entities.js";
import type { EventEngine, WorldEvent } from "./events.js";
import type { DiceResult, RandomEngine } from "./random.js";
import { EntityStatus, EntityType } from "./types.js";
import type { EntityId, HumanAttributes, LocationId, SimulationTime } from "./types.js";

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
  | (ActionOptions & { kind: "move"; destinationId: LocationId; check?: ActionCheck });

export interface PendingAction {
  id: string;
  request: ActionRequest;
  originId: LocationId | null;
  startedAt: SimulationTime;
  dueAt: SimulationTime;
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
  entities: EntityRegistry;
  events: EventEngine;
  random: RandomEngine;
  getTime(): SimulationTime;
}

function checkModifier(check: ActionCheck): number {
  const sources = new Set<string>();
  if (
    !Number.isSafeInteger(check.attributeModifier) ||
    !Number.isSafeInteger(check.skill.rank) ||
    check.skill.rank < 0 ||
    !check.skill.id.trim() ||
    !Number.isSafeInteger(check.difficulty) ||
    check.difficulty <= 0 ||
    !check.stakes.success.trim() ||
    !check.stakes.failure.trim()
  ) {
    throw new Error("Invalid action check or stakes.");
  }

  let total = check.attributeModifier + check.skill.rank;
  for (const circumstance of check.circumstances) {
    const source = circumstance.source.trim();
    if (!source || sources.has(source) || !Number.isSafeInteger(circumstance.modifier)) {
      throw new Error("Invalid or duplicate circumstance modifier.");
    }
    sources.add(source);
    total += circumstance.modifier;
  }

  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(total + 20)) {
    throw new Error("Action check modifier is out of range.");
  }
  return total;
}

export class ActionEngine {
  private nextSequence: number;
  private pending: PendingAction | null;
  private readonly history = new Map<string, ActionRecord>();
  private advancing = false;

  constructor(private readonly context: ActionContext, snapshot?: ActionSnapshot) {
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
    if (request.kind !== "wait" && request.kind !== "move") {
      throw new Error("Unknown action kind.");
    }

    const startedAt = this.context.getTime();
    const dueAt = startedAt + request.durationSeconds;
    if (
      !Number.isSafeInteger(request.durationSeconds) ||
      request.durationSeconds < 0 ||
      !Number.isSafeInteger(dueAt)
    ) {
      throw new Error("Invalid action duration.");
    }
    if (this.nextSequence >= Number.MAX_SAFE_INTEGER) {
      throw new Error("Action sequence overflow.");
    }

    const action: PendingAction = {
      id: `action-${this.nextSequence}`,
      request: structuredClone(request),
      originId: this.context.entities.get(request.actorId)?.locationId ?? null,
      startedAt,
      dueAt
    };
    const reason = this.getBlocker(action);
    if (reason) throw new Error(reason);
    if (request.kind === "move" && request.check) checkModifier(request.check);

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
      let blocker = this.getBlocker(action);
      if (blocker) return this.finish(action, "blocked", blocker);
      if (this.context.getTime() > action.dueAt) {
        return this.finish(action, "blocked", "The action completion time has passed.");
      }

      const events = this.context.events.processUntil(action.dueAt, {
        interruptForPlayer: true,
        stopAfterEvent: () => {
          blocker = this.getBlocker(action);
          return blocker !== null;
        }
      });
      if (events.interruptedBy) {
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
      if (blocker) return this.finish(action, "blocked", blocker);

      const request = action.request;
      if (request.kind === "wait") return this.finish(action, "succeeded");

      const check = request.check;
      const roll = check ? this.context.random.dice(1, 20, checkModifier(check)) : null;
      if (check && roll && roll.total < check.difficulty) {
        return this.finish(action, "failed", check.stakes.failure, roll);
      }

      this.context.entities.move(request.actorId, request.destinationId, this.context.getTime());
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

  private getBlocker(action: PendingAction): string | null {
    const request = action.request;
    const actor = this.context.entities.get(request.actorId);
    if (
      !actor ||
      actor.status !== EntityStatus.ACTIVE ||
      (actor.type !== EntityType.HUMAN && actor.type !== EntityType.POKEMON) ||
      actor.updatedAt > this.context.getTime()
    ) {
      return "The actor is unavailable.";
    }
    if (actor.locationId !== action.originId) return "The actor's location changed.";

    if (request.kind === "move") {
      const target = this.context.entities.get(request.destinationId);
      if (
        !target ||
        target.status !== EntityStatus.ACTIVE ||
        (target.type !== EntityType.LOCATION && target.type !== EntityType.HABITAT)
      ) {
        return "The destination is unavailable.";
      }
      if (target.id === action.originId) return "The actor is already at the destination.";
    }
    return null;
  }

  private finish(
    action: PendingAction,
    status: ActionRecord["status"],
    reason: string | null = null,
    roll: DiceResult | null = null
  ): ActionRecord {
    const endedAt = this.context.getTime();
    const record = { action, status, endedAt, elapsedSeconds: endedAt - action.startedAt, reason, roll };
    this.history.set(action.id, record);
    this.pending = null;
    return structuredClone(record);
  }
}
