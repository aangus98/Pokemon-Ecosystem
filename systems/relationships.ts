import { EntityStatus, EntityType } from "../engine/types.js";
import type { BaseEntity, EntityId, LocationId, SimulationTime } from "../engine/types.js";
import { canReachTime } from "../engine/validation.js";
import type { WorldState } from "../saves/worldstate.js";

const PROMISE_EXPIRY = "relationships.promise-expiry";
type RelationshipWorld = Pick<WorldState, "entities" | "events" | "getTime" | "getCurrentDate">;

export interface PromiseTerms {
  scope: string;
  description: string;
  locationId: LocationId;
  deadline: SimulationTime;
}

interface PromiseIdentity extends PromiseTerms {
  id: string;
  makerId: EntityId;
  recipientId: EntityId;
  agreedAt: SimulationTime;
  expiryEventId?: string;
}

export type PromiseRecord = PromiseIdentity & (
  | { status: "pending"; resolvedAt: null }
  | { status: "kept" | "missed"; resolvedAt: SimulationTime }
);

export interface FavorTerms {
  sourceId: string;
  scope: string;
  description: string;
}

interface FavorRecord extends FavorTerms {
  witnessId: EntityId;
  benefactorId: EntityId;
  recordedAt: SimulationTime;
}

export interface RelationshipSnapshot {
  promises: PromiseRecord[];
  favors: FavorRecord[];
}

export type Reliability = "unreliable" | "uncertain" | "neutral" | "reliable" | "trusted";

function reliabilityBand(balance: number): Reliability {
  if (balance >= 2) return "trusted";
  if (balance === 1) return "reliable";
  if (balance === -1) return "uncertain";
  if (balance <= -2) return "unreliable";
  return "neutral";
}

export class RelationshipSystem {
  private readonly promises = new Map<string, PromiseRecord>();
  private readonly favors: FavorRecord[];

  constructor(private readonly world: RelationshipWorld, snapshot?: RelationshipSnapshot) {
    for (const promise of snapshot?.promises ?? []) {
      if (this.promises.has(promise.id)) throw new Error("Duplicate saved promise identity.");
      this.promises.set(promise.id, structuredClone(promise));
    }
    this.favors = structuredClone(snapshot?.favors ?? []);

    world.events.registerHandler(PROMISE_EXPIRY, {
      execute: (event, reportResult) => {
        const id = typeof event.payload === "string" ? event.payload : event.id;
        const promise = this.promises.get(id);
        if (!promise || promise.status !== "pending" || (promise.expiryEventId ?? promise.id) !== event.id) throw new Error("Invalid pending promise.");
        this.promises.set(promise.id, { ...promise, status: "missed", resolvedAt: world.getTime() });
        reportResult({ promiseId: promise.id, status: "missed" });
      }
    });
  }

  makePromise(makerId: EntityId, recipientId: EntityId, terms: PromiseTerms): PromiseRecord {
    this.requireMeeting(makerId, recipientId);
    this.requireOpenLocation(terms.locationId);
    const now = this.world.getTime();
    // Arrival and fulfillment are still valid during the agreed deadline second.
    const expiresAt = terms.deadline + 1;
    if (!canReachTime(this.world, terms.deadline) || !canReachTime(this.world, expiresAt)) {
      throw new Error("Invalid promise deadline.");
    }
    const scope = terms.scope.trim();
    const description = terms.description.trim();
    if (!scope || !description) throw new Error("A promise needs a scope and description.");

    const event = this.world.events.schedule({
      type: PROMISE_EXPIRY,
      kind: "scheduled",
      dueAt: expiresAt,
      entityIds: [makerId, recipientId]
    });
    const promise: PromiseRecord = {
      id: event.id, makerId, recipientId, agreedAt: now, scope, description,
      locationId: terms.locationId, deadline: terms.deadline, status: "pending", resolvedAt: null
    };
    this.promises.set(promise.id, promise);
    return structuredClone(promise);
  }

  extendPromise(id: string, deadline: SimulationTime): PromiseRecord {
    const promise = this.promises.get(id);
    if (!promise || promise.status !== "pending" || this.world.getTime() > promise.deadline) {
      throw new Error("Only a current promise can be extended.");
    }
    this.requireMeeting(promise.makerId, promise.recipientId);
    if (deadline <= promise.deadline || !canReachTime(this.world, deadline + 1)) {
      throw new Error("The extension needs a later deadline.");
    }
    const oldEventId = promise.expiryEventId ?? promise.id;
    if (!this.world.events.getPending().some(event => event.id === oldEventId && event.type === PROMISE_EXPIRY)) {
      throw new Error("The promise is missing its deadline event.");
    }
    const event = this.world.events.schedule({
      type: PROMISE_EXPIRY, kind: "scheduled", dueAt: deadline + 1,
      entityIds: [promise.makerId, promise.recipientId], payload: promise.id
    });
    this.world.events.cancel(oldEventId);
    const extended = { ...promise, deadline, expiryEventId: event.id };
    this.promises.set(id, extended);
    return structuredClone(extended);
  }

  fulfillPromise(id: string): PromiseRecord {
    const promise = this.promises.get(id);
    if (!promise) throw new Error("Unknown promise.");
    if (promise.status === "kept") return structuredClone(promise);
    const now = this.world.getTime();
    if (promise.status === "missed" || now > promise.deadline) {
      throw new Error("The promise deadline has passed.");
    }
    if (this.requireMeeting(promise.makerId, promise.recipientId) !== promise.locationId) {
      throw new Error("The participants must meet at the agreed location.");
    }
    if (!this.world.events.cancel(promise.expiryEventId ?? id)) throw new Error("The promise is missing its deadline event.");

    const kept: PromiseRecord = { ...promise, status: "kept", resolvedAt: now };
    this.promises.set(id, kept);
    return structuredClone(kept);
  }

  getPromise(id: string): PromiseRecord | undefined {
    return structuredClone(this.promises.get(id));
  }

  recordFavor(witnessId: EntityId, benefactorId: EntityId, terms: FavorTerms): FavorRecord {
    const sourceId = terms.sourceId.trim();
    const scope = terms.scope.trim();
    const description = terms.description.trim();
    if (!sourceId || !scope || !description) throw new Error("A favor needs a source, scope, and description.");

    const existing = this.favors.find(favor =>
      favor.witnessId === witnessId && favor.benefactorId === benefactorId && favor.sourceId === sourceId
    );
    if (existing) {
      if (existing.scope !== scope || existing.description !== description) {
        throw new Error("That favor source has already been recorded with different details.");
      }
      return structuredClone(existing);
    }
    this.requireMeeting(witnessId, benefactorId);
    const favor = { witnessId, benefactorId, sourceId, scope, description, recordedAt: this.world.getTime() };
    this.favors.push(favor);
    return structuredClone(favor);
  }

  getRelationship(witnessId: EntityId, otherId: EntityId, scope: string): {
    reliability: Reliability;
    rapport: "neutral" | "warm" | "close";
    promises: PromiseRecord[];
    favors: FavorRecord[];
  } {
    const key = scope.trim();
    const promises = [...this.promises.values()].filter(promise =>
      promise.recipientId === witnessId && promise.makerId === otherId && promise.scope === key
    );
    const favors = this.favors.filter(favor =>
      favor.witnessId === witnessId && favor.benefactorId === otherId && favor.scope === key
    );
    let balance = 0;
    for (const promise of promises) {
      if (promise.status === "kept") balance++;
      if (promise.status === "missed") balance--;
    }
    const rapport = favors.length >= 2 ? "close" : favors.length === 1 ? "warm" : "neutral";
    return structuredClone({ reliability: reliabilityBand(balance), rapport, promises, favors });
  }

  exportSnapshot(): RelationshipSnapshot {
    return structuredClone({ promises: [...this.promises.values()], favors: this.favors });
  }

  private requireMeeting(firstId: EntityId, secondId: EntityId): LocationId {
    const first = this.world.entities.get(firstId);
    const second = this.world.entities.get(secondId);
    if (firstId === secondId || !this.isActiveHuman(first) || !this.isActiveHuman(second)) {
      throw new Error("An agreement or favor needs two different active humans.");
    }
    if (!first.locationId || first.locationId !== second.locationId) {
      throw new Error("The participants must be together.");
    }
    this.requireOpenLocation(first.locationId);
    return first.locationId;
  }

  private isActiveHuman(entity: BaseEntity | undefined): entity is BaseEntity {
    return entity?.type === EntityType.HUMAN && entity.status === EntityStatus.ACTIVE &&
      entity.updatedAt <= this.world.getTime();
  }

  private requireOpenLocation(id: LocationId): void {
    const location = this.world.entities.get(id);
    if (
      location?.status !== EntityStatus.ACTIVE ||
      (location.type !== EntityType.LOCATION && location.type !== EntityType.HABITAT)
    ) {
      throw new Error("The meeting location is unavailable.");
    }
  }
}
