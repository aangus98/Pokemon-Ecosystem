import { TIME } from "../engine/clock.js";
import type { JsonValue, WorldEvent } from "../engine/events.js";
import { EntityStatus, EntityType } from "../engine/types.js";
import type { EntityId, LocationId, NpcProfile, Personality, SimulationTime } from "../engine/types.js";
import { canReachTime } from "../engine/validation.js";
import type { WorldState } from "../saves/worldstate.js";

import { chooseActivity, createNpcProfile, defaultNpcProfile, validateOptions } from "./behavior.js";
import type { ActivityOption } from "./behavior.js";
import type { NeedId } from "./psychology.js";

const DECISION_EVENT = "human.activity-decision";
const ROUTINE_EVENT = "human.daily-routine";
const URGENT_CARE_START = "human.urgent-care-start";
const URGENT_CARE_END = "human.urgent-care-end";

export interface UrgentCareTask {
  dueAt: SimulationTime;
  durationSeconds: number;
  locationId: LocationId;
  activity: string;
}

export interface DailyRoutineSlot {
  /** Seconds after midnight on the world calendar. */
  timeOfDay: number;
  locationId: LocationId;
  activity: string;
}

export interface WeeklyRoutineSlot extends DailyRoutineSlot {
  /** Day of the UTC week, from Sunday (0) through Saturday (6). */
  dayOfWeek: number;
}

interface RoutineOccurrence {
  activity: string;
  locationId: LocationId;
  at: SimulationTime;
}

type RoutineWorld = Pick<WorldState, "entities" | "events" | "getTime" | "getCurrentDate" | "getPlayerId" | "optionalModule">;

export class HumanRoutines {
  constructor(private readonly world: RoutineWorld) {
    world.events.registerHandler(DECISION_EVENT, {
      condition: event => this.checkNpcAvailability(event.entityIds[0]),
      execute: (event, reportResult) => reportResult(this.resolveDecision(event))
    });
    world.events.registerHandler(ROUTINE_EVENT, {
      condition: event => this.checkAvailability(event),
      execute: event => this.moveNpc(event)
    });
    world.events.registerHandler(URGENT_CARE_START, {
      condition: event => this.checkAvailability(event),
      execute: event => this.startUrgentCare(event)
    });
    // A pending end event marks the care assignment as active in the save.
    world.events.registerHandler(URGENT_CARE_END, { execute: () => {} });
  }

  setProfile(npcId: EntityId, role: string, traits: Partial<Personality> = {}): NpcProfile {
    if (!this.isActiveNpc(npcId)) throw new Error("Profiles require an active human NPC.");
    const npcProfile = createNpcProfile(role, traits);
    this.world.entities.update(npcId, { npcProfile }, this.world.getTime());
    return npcProfile;
  }

  scheduleDecision(npcId: EntityId, dueAt: SimulationTime, options: readonly ActivityOption[]): WorldEvent {
    if (!this.isActiveNpc(npcId)) throw new Error("Activity decisions require an active human NPC.");
    if (!canReachTime(this.world, dueAt)) throw new Error("Invalid NPC decision time.");
    validateOptions(options, dueAt);
    return this.world.events.schedule({
      type: DECISION_EVENT,
      kind: "scheduled",
      dueAt,
      // Care and scheduled arrivals run before an NPC considers new options.
      priority: 0,
      entityIds: [npcId],
      payload: options.map(({ id, activity, locationId, priority, trait, deadline, reschedulable, continuing, roles, satisfies }) => ({
        id, activity, locationId, priority, trait,
        deadline: deadline ?? null,
        reschedulable: reschedulable ?? true,
        continuing: continuing ?? false,
        roles: roles ? [...roles] : null,
        ...(satisfies !== undefined && { satisfies })
      }))
    });
  }

  scheduleUrgentCare(npcId: EntityId, task: UrgentCareTask): WorldEvent {
    if (!this.isActiveNpc(npcId)) throw new Error("Urgent care requires an active human NPC.");
    if (!this.isOpenLocation(task.locationId)) throw new Error("Urgent care destination is unavailable.");
    if (
      !Number.isSafeInteger(task.durationSeconds) || task.durationSeconds <= 0 ||
      !canReachTime(this.world, task.dueAt) ||
      !canReachTime(this.world, task.dueAt + task.durationSeconds)
    ) {
      throw new Error("Invalid urgent care time or duration.");
    }
    const activity = task.activity.trim();
    if (!activity) throw new Error("Urgent care activity cannot be empty.");

    return this.world.events.schedule({
      type: URGENT_CARE_START,
      kind: "scheduled",
      dueAt: task.dueAt,
      priority: 2,
      entityIds: [npcId, task.locationId],
      payload: { activity, durationSeconds: task.durationSeconds }
    });
  }

  scheduleDaily(npcId: EntityId, slots: readonly DailyRoutineSlot[]): void {
    this.scheduleRoutine(npcId, slots, "daily");
  }

  scheduleWeekly(npcId: EntityId, slots: readonly WeeklyRoutineSlot[]): void {
    this.scheduleRoutine(npcId, slots, "weekly");
  }

  private scheduleRoutine(
    npcId: EntityId,
    slots: readonly (DailyRoutineSlot & { dayOfWeek?: number })[],
    cadence: "daily" | "weekly"
  ): void {
    if (!this.isActiveNpc(npcId)) throw new Error("Routines require an active human NPC.");
    if (slots.length === 0) throw new Error("A routine needs at least one activity.");

    const { pending, nextSequence } = this.world.events.exportSnapshot();
    if (pending.some(event => this.belongsTo(event, npcId))) {
      throw new Error("This NPC already has a routine.");
    }
    if (slots.length > Number.MAX_SAFE_INTEGER - nextSequence) {
      throw new Error("Event sequence overflow.");
    }

    const now = this.world.getCurrentDate();
    const secondsToday = now.getUTCHours() * TIME.HOUR + now.getUTCMinutes() * TIME.MINUTE + now.getUTCSeconds();
    const weekly = cadence === "weekly";
    const cycle = weekly ? TIME.WEEK : TIME.DAY;
    const elapsedInCycle = weekly ? now.getUTCDay() * TIME.DAY + secondsToday : secondsToday;
    const times = new Set<number>();
    const plan = slots.map(slot => {
      const { timeOfDay, locationId } = slot;
      if (!Number.isSafeInteger(timeOfDay) || timeOfDay < 0 || timeOfDay >= TIME.DAY) {
        throw new Error("Each routine slot needs a valid time within the day.");
      }
      const day = weekly ? slot.dayOfWeek : 0;
      if (day === undefined || !Number.isInteger(day) || day < 0 || day > 6) {
        throw new Error("Each weekly routine slot needs a day of the week from 0 to 6.");
      }
      const time = day * TIME.DAY + timeOfDay;
      if (times.has(time)) throw new Error(`Each routine slot needs a unique time within the ${weekly ? "week" : "day"}.`);
      times.add(time);
      const activity = slot.activity.trim();
      if (!activity) throw new Error("A routine activity cannot be empty.");
      if (!this.isOpenLocation(locationId)) throw new Error("Routine destination is unavailable.");

      const offset = (time - elapsedInCycle + cycle) % cycle;
      const dueAt = this.world.getTime() + offset;
      if (!canReachTime(this.world, dueAt)) throw new Error("Routine time is outside the world calendar.");
      return { dueAt, locationId, activity };
    });

    for (const slot of plan) {
      this.world.events.schedule({
        type: ROUTINE_EVENT,
        kind: "recurring",
        dueAt: slot.dueAt,
        repeatEvery: cycle,
        entityIds: [npcId, slot.locationId],
        payload: slot.activity
      });
    }
  }

  getStatus(npcId: EntityId): {
    locationId: LocationId | null;
    lastActivity: RoutineOccurrence | null;
    nextActivity: RoutineOccurrence | null;
    urgentCare: { activity: string; locationId: LocationId; endsAt: SimulationTime } | null;
  } {
    const npc = this.world.entities.get(npcId);
    if (!npc || npc.type !== EntityType.HUMAN) throw new Error("Unknown human entity.");

    const last = this.world.events.getHistory().reverse().find(
      record => record.outcome === "completed" && this.belongsTo(record.event, npcId)
    );
    const pending = this.world.events.getPending();
    const next = pending.find(event => this.belongsTo(event, npcId));
    const care = this.findActiveCare(npcId, pending);
    const active = care ? this.occurrence(care, care.dueAt) : null;
    return {
      locationId: npc.locationId,
      lastActivity: last ? this.occurrence(last.event, last.processedAt) : null,
      nextActivity: next ? this.occurrence(next, next.dueAt) : null,
      urgentCare: active ? { activity: active.activity, locationId: active.locationId, endsAt: active.at } : null
    };
  }

  private findActiveCare(npcId: EntityId, pending: readonly WorldEvent[]): WorldEvent | undefined {
    return pending.find(event =>
      event.type === URGENT_CARE_END && event.entityIds[0] === npcId && event.dueAt > this.world.getTime()
    );
  }

  private checkNpcAvailability(npcId: EntityId | undefined): true | string {
    if (!npcId || !this.isActiveNpc(npcId)) return "NPC is unavailable.";
    if (this.findActiveCare(npcId, this.world.events.getPending())) {
      return "NPC is attending to urgent care.";
    }
    const engaged = this.world.optionalModule("agency")?.engagedIn(npcId);
    if (engaged) return `NPC is committed to: ${engaged.activity}.`;
    return true;
  }

  private checkAvailability(event: WorldEvent): true | string {
    const [npcId, locationId] = event.entityIds;
    const available = this.checkNpcAvailability(npcId);
    if (available !== true) return available;
    if (!locationId || !this.isOpenLocation(locationId)) return "Destination is unavailable.";
    return true;
  }

  private resolveDecision(event: WorldEvent): JsonValue {
    const npcId = event.entityIds[0];
    if (!npcId || !Array.isArray(event.payload)) throw new Error("Invalid saved NPC decision.");

    const options = event.payload.map(value => {
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new Error("Invalid saved NPC activity option.");
      }
      return { ...value, deadline: value.deadline ?? undefined, roles: value.roles ?? undefined } as unknown as ActivityOption;
    });
    validateOptions(options, event.dueAt);
    const npc = this.world.entities.get(npcId);
    const profile = npc?.npcProfile ?? defaultNpcProfile;
    const now = this.world.getTime();
    const mind = this.world.optionalModule("psychology");
    const choice = chooseActivity(options, profile, now, id => this.isOpenLocation(id),
      need => mind ? 100 - mind.need(npcId, need as NeedId) : 0);
    if (!choice) return { status: "no_feasible_activity" };
    const urgency = choice.satisfies && mind ? 100 - mind.need(npcId, choice.satisfies as NeedId) : null;
    if (choice.satisfies && mind) mind.satisfy(npcId, choice.satisfies as NeedId);

    if (npc?.locationId !== choice.locationId) this.world.entities.move(npcId, choice.locationId, now);
    return {
      status: "selected",
      optionId: choice.id,
      activity: choice.activity,
      locationId: choice.locationId,
      priority: choice.priority,
      trait: choice.trait,
      traitScore: profile.personality[choice.trait],
      ...(choice.satisfies && { satisfies: choice.satisfies, ...(urgency !== null && { needUrgency: urgency }) })
    };
  }

  private startUrgentCare(event: WorldEvent): void {
    const payload = event.payload;
    if (
      !payload || typeof payload !== "object" || Array.isArray(payload) ||
      typeof payload.activity !== "string" || typeof payload.durationSeconds !== "number" ||
      !Number.isSafeInteger(payload.durationSeconds) || payload.durationSeconds <= 0
    ) {
      throw new Error("Invalid urgent care event.");
    }
    const endsAt = this.world.getTime() + payload.durationSeconds;
    if (!canReachTime(this.world, endsAt)) throw new Error("Urgent care end is outside the world calendar.");
    this.world.events.schedule({
      type: URGENT_CARE_END,
      kind: "scheduled",
      dueAt: endsAt,
      priority: 2,
      entityIds: event.entityIds,
      payload: payload.activity
    });
    this.moveNpc(event);
  }

  private moveNpc(event: WorldEvent): void {
    const [npcId, locationId] = event.entityIds;
    if (!npcId || !locationId) throw new Error("Activity is missing its NPC or destination.");
    if (this.world.entities.get(npcId)?.locationId !== locationId) {
      this.world.entities.move(npcId, locationId, this.world.getTime());
    }
  }

  private isActiveNpc(id: EntityId): boolean {
    const entity = this.world.entities.get(id);
    return entity?.type === EntityType.HUMAN && entity.status === EntityStatus.ACTIVE &&
      entity.updatedAt <= this.world.getTime() && id !== this.world.getPlayerId();
  }

  private isOpenLocation(id: LocationId): boolean {
    const entity = this.world.entities.get(id);
    return entity?.status === EntityStatus.ACTIVE &&
      (entity.type === EntityType.LOCATION || entity.type === EntityType.HABITAT);
  }

  private belongsTo(event: WorldEvent, npcId: EntityId): boolean {
    return event.type === ROUTINE_EVENT && event.entityIds[0] === npcId;
  }

  private occurrence(event: WorldEvent, at: SimulationTime): RoutineOccurrence {
    const locationId = event.entityIds[1];
    if (!locationId || typeof event.payload !== "string") {
      throw new Error("Invalid NPC activity event.");
    }
    return { activity: event.payload, locationId, at };
  }
}
