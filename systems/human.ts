import { TIME } from "../engine/clock.js";
import type { WorldEvent } from "../engine/events.js";
import { EntityStatus, EntityType } from "../engine/types.js";
import type { EntityId, LocationId, SimulationTime } from "../engine/types.js";
import { canReachTime } from "../engine/validation.js";
import type { WorldState } from "../saves/worldstate.js";

const ROUTINE_EVENT = "human.daily-routine";

export interface DailyRoutineSlot {
  /** Seconds after midnight on the world calendar. */
  timeOfDay: number;
  locationId: LocationId;
  activity: string;
}

interface RoutineOccurrence {
  activity: string;
  locationId: LocationId;
  at: SimulationTime;
}

type RoutineWorld = Pick<WorldState, "entities" | "events" | "getTime" | "getCurrentDate" | "getPlayerId">;

export class HumanRoutines {
  constructor(private readonly world: RoutineWorld) {
    world.events.registerHandler(ROUTINE_EVENT, {
      condition: event => {
        const [npcId, locationId] = event.entityIds;
        return npcId !== undefined && locationId !== undefined &&
          this.isActiveNpc(npcId) && this.isOpenLocation(locationId);
      },
      execute: event => {
        const [npcId, locationId] = event.entityIds;
        if (npcId === undefined || locationId === undefined) {
          throw new Error("Routine event is missing its NPC or destination.");
        }
        if (world.entities.get(npcId)?.locationId !== locationId) {
          world.entities.move(npcId, locationId, world.getTime());
        }
      }
    });
  }

  scheduleDaily(npcId: EntityId, slots: readonly DailyRoutineSlot[]): void {
    if (!this.isActiveNpc(npcId)) throw new Error("Daily routines require an active human NPC.");
    if (slots.length === 0) throw new Error("A daily routine needs at least one activity.");

    const { pending, nextSequence } = this.world.events.exportSnapshot();
    if (pending.some(event => this.belongsTo(event, npcId))) {
      throw new Error("This NPC already has a daily routine.");
    }
    if (slots.length > Number.MAX_SAFE_INTEGER - nextSequence) {
      throw new Error("Event sequence overflow.");
    }

    const now = this.world.getCurrentDate();
    const secondsToday = now.getUTCHours() * TIME.HOUR + now.getUTCMinutes() * TIME.MINUTE + now.getUTCSeconds();
    const times = new Set<number>();
    const plan = slots.map(slot => {
      const { timeOfDay, locationId } = slot;
      if (!Number.isSafeInteger(timeOfDay) || timeOfDay < 0 || timeOfDay >= TIME.DAY || times.has(timeOfDay)) {
        throw new Error("Each routine slot needs a unique time within the day.");
      }
      times.add(timeOfDay);
      const activity = slot.activity.trim();
      if (!activity) throw new Error("A routine activity cannot be empty.");
      if (!this.isOpenLocation(locationId)) throw new Error("Routine destination is unavailable.");

      // A time already passed today begins recurring tomorrow.
      const offset = (timeOfDay - secondsToday + TIME.DAY) % TIME.DAY;
      const dueAt = this.world.getTime() + offset;
      if (!canReachTime(this.world, dueAt)) throw new Error("Routine time is outside the world calendar.");
      return { dueAt, locationId, activity };
    });

    for (const slot of plan) {
      this.world.events.schedule({
        type: ROUTINE_EVENT,
        kind: "recurring",
        dueAt: slot.dueAt,
        repeatEvery: TIME.DAY,
        entityIds: [npcId, slot.locationId],
        payload: slot.activity
      });
    }
  }

  getStatus(npcId: EntityId): {
    locationId: LocationId | null;
    lastActivity: RoutineOccurrence | null;
    nextActivity: RoutineOccurrence | null;
  } {
    const npc = this.world.entities.get(npcId);
    if (!npc || npc.type !== EntityType.HUMAN) throw new Error("Unknown human entity.");

    const last = this.world.events.getHistory().reverse().find(
      record => record.outcome === "completed" && this.belongsTo(record.event, npcId)
    );
    const next = this.world.events.getPending().find(event => this.belongsTo(event, npcId));
    return {
      locationId: npc.locationId,
      lastActivity: last ? this.occurrence(last.event, last.processedAt) : null,
      nextActivity: next ? this.occurrence(next, next.dueAt) : null
    };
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
      throw new Error("Invalid daily routine event.");
    }
    return { activity: event.payload, locationId, at };
  }
}
