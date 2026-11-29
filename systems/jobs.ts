import { EntityStatus, EntityType } from "../engine/types.js";
import type { EntityId, LocationId, SimulationTime } from "../engine/types.js";
import { canReachTime } from "../engine/validation.js";
import type { WorldState } from "../saves/worldstate.js";

const DELIVERY_EXPIRY = "jobs.delivery-expiry";
type JobWorld = Pick<WorldState, "entities" | "economy" | "actions" | "events" | "getTime" | "getCurrentDate">;

export interface DeliveryTerms {
  id: string;
  pickupId: LocationId;
  destinationId: LocationId;
  recipientId: EntityId;
  deadline: SimulationTime;
  payout: number;
}

export type DeliveryJob = DeliveryTerms & {
  courierId: EntityId;
  acceptedAt: SimulationTime;
  expiryEventId: string;
} & (
  | { status: "accepted"; resolvedAt: null }
  | { status: "delivered" | "expired"; resolvedAt: SimulationTime }
);

export class JobSystem {
  private deliveries = new Map<string, DeliveryJob>();

  constructor(private readonly world: JobWorld) {
    world.events.registerHandler(DELIVERY_EXPIRY, {
      execute: event => {
        const job = typeof event.payload === "string" ? this.deliveries.get(event.payload) : undefined;
        if (!job || job.status !== "accepted" || job.expiryEventId !== event.id) {
          throw new Error("Invalid delivery expiry event.");
        }
        this.deliveries.set(job.id, { ...job, status: "expired", resolvedAt: world.getTime() });
      }
    });
  }

  // Accepting at the pickup site puts this job's parcel in the courier's custody.
  acceptDelivery(courierId: EntityId, terms: DeliveryTerms): DeliveryJob {
    const { id, pickupId, destinationId, recipientId, deadline, payout } = terms;
    const now = this.world.getTime();
    if (typeof id !== "string" || !id || id.trim() !== id || this.deliveries.has(id)) {
      throw new Error("Invalid or already accepted delivery ID.");
    }
    if (
      !Number.isSafeInteger(payout) || payout <= 0 || deadline <= now ||
      !canReachTime(this.world, deadline) || !canReachTime(this.world, deadline + 1)
    ) {
      throw new Error("Invalid delivery deadline or payout.");
    }
    const courier = this.requireCourierAvailable(courierId);
    if (courier.locationId !== pickupId || !this.isOpenPlace(pickupId)) {
      throw new Error("The courier must collect the parcel at the pickup site.");
    }
    if (
      pickupId === destinationId || !this.isOpenPlace(destinationId) ||
      recipientId === courierId || !this.getActiveHuman(recipientId)
    ) {
      throw new Error("A delivery needs a different open destination and an available recipient.");
    }

    // Arrival and handoff are valid through the deadline second.
    const expiry = this.world.events.schedule({
      kind: "scheduled", type: DELIVERY_EXPIRY, dueAt: deadline + 1, payload: id,
      entityIds: [courierId, recipientId]
    });
    const job: DeliveryJob = {
      id, pickupId, destinationId, recipientId, deadline, payout,
      expiryEventId: expiry.id, courierId, acceptedAt: now, status: "accepted", resolvedAt: null
    };
    this.deliveries.set(id, job);
    return structuredClone(job);
  }

  completeDelivery(courierId: EntityId, id: string): DeliveryJob {
    const job = this.deliveries.get(id);
    if (!job || job.courierId !== courierId) throw new Error("This courier did not accept the delivery.");
    if (job.status === "delivered") return structuredClone(job);
    const now = this.world.getTime();
    if (job.status === "expired" || now > job.deadline) throw new Error("The delivery deadline has passed.");

    const courier = this.requireCourierAvailable(courierId);
    const recipient = this.getActiveHuman(job.recipientId);
    if (
      !this.isOpenPlace(job.destinationId) || courier.locationId !== job.destinationId ||
      recipient?.locationId !== job.destinationId
    ) {
      throw new Error("The courier and recipient must meet at the delivery site.");
    }

    // If credit fails, the parcel stays with the courier and the deadline stays pending.
    this.world.economy.credit(courierId, job.payout);
    const delivered: DeliveryJob = { ...job, status: "delivered", resolvedAt: now };
    this.deliveries.set(id, delivered);
    this.world.events.cancel(job.expiryEventId);
    return structuredClone(delivered);
  }

  getDelivery(id: string): DeliveryJob | undefined {
    return structuredClone(this.deliveries.get(id));
  }

  exportSnapshot(): DeliveryJob[] {
    return structuredClone([...this.deliveries.values()]);
  }

  restore(snapshot: DeliveryJob[]): void {
    if (!Array.isArray(snapshot)) throw new Error("Invalid saved deliveries.");
    const restored = new Map<string, DeliveryJob>();
    const pending = new Map(this.world.events.getPending().map(event => [event.id, event]));
    for (const job of snapshot) {
      if (
        !job || typeof job.id !== "string" || !job.id || job.id.trim() !== job.id || restored.has(job.id) ||
        typeof job.expiryEventId !== "string" || job.pickupId === job.destinationId ||
        !this.isPlace(job.pickupId) || !this.isPlace(job.destinationId) ||
        job.courierId === job.recipientId ||
        this.world.entities.get(job.courierId)?.type !== EntityType.HUMAN ||
        this.world.entities.get(job.recipientId)?.type !== EntityType.HUMAN ||
        !Number.isSafeInteger(job.payout) || job.payout <= 0 ||
        !Number.isSafeInteger(job.acceptedAt) || job.acceptedAt < 0 ||
        !Number.isSafeInteger(job.deadline + 1) || job.deadline <= job.acceptedAt ||
        job.acceptedAt > this.world.getTime()
      ) {
        throw new Error("Invalid saved delivery.");
      }
      const expiry = pending.get(job.expiryEventId);
      if (job.status === "accepted") {
        if (
          job.resolvedAt !== null || expiry?.type !== DELIVERY_EXPIRY || expiry.payload !== job.id ||
          expiry.dueAt !== job.deadline + 1
        ) throw new Error("Invalid pending delivery deadline.");
      } else if (
        (job.status !== "delivered" && job.status !== "expired") || expiry ||
        !Number.isSafeInteger(job.resolvedAt) || job.resolvedAt < job.acceptedAt ||
        job.resolvedAt > this.world.getTime() || (job.resolvedAt > job.deadline) !== (job.status === "expired")
      ) {
        throw new Error("Invalid resolved delivery.");
      }
      restored.set(job.id, structuredClone(job));
    }
    this.deliveries = restored;
  }

  private getActiveHuman(id: EntityId) {
    const human = this.world.entities.get(id);
    return human?.type === EntityType.HUMAN && human.status === EntityStatus.ACTIVE &&
      human.updatedAt <= this.world.getTime() ? human : undefined;
  }

  private requireCourierAvailable(id: EntityId) {
    const courier = this.getActiveHuman(id);
    if (!courier || this.world.actions.getPending()?.request.actorId === id) {
      throw new Error("The courier is unavailable.");
    }
    return courier;
  }

  private isPlace(id: LocationId): boolean {
    const type = this.world.entities.get(id)?.type;
    return type === EntityType.LOCATION || type === EntityType.HABITAT;
  }

  private isOpenPlace(id: LocationId): boolean {
    const site = this.world.entities.get(id);
    return site?.status === EntityStatus.ACTIVE && site.updatedAt <= this.world.getTime() &&
      (site.type === EntityType.LOCATION || site.type === EntityType.HABITAT);
  }
}
