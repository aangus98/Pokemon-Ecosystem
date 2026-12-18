import { randomUUID } from "node:crypto";
import { EntityType } from "../../engine/types.js";
import { validateCanon,validateGeography } from "../../engine/canon.js";
import type { BaseEntity,EntityId } from "../../engine/types.js";
import { inspectSnapshot } from "./contracts.js";
import type { Checkpoint, TimelineRef } from "./contracts.js";

/** Identity is a tuple, not a display name or a concatenated string. */
export interface EntityRef extends TimelineRef {
  readonly entityId: EntityId;
}

export interface EntityProjection extends EntityRef {
  readonly entityType: EntityType;
  readonly name: string;
  readonly createdAt: number;
  readonly updatedRevision: number;
  readonly entityJson: string;
}

function id(value: unknown, label: string): asserts value is string {
  // Legacy IDs are opaque, not required to be UUIDs. Never normalize them.
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) {
    throw new Error(`Invalid ${label} identity.`);
  }
}

function revision(value: unknown): asserts value is number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error("Invalid storage revision.");
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function validateTimelineRef(ref: TimelineRef): void {
  id(ref.campaignId, "campaign");
  id(ref.timelineId, "timeline");
}

/** Generate an independent campaign and root timeline. Persist the returned IDs once. */
export function newCampaignRef(): TimelineRef {
  return { campaignId: randomUUID(), timelineId: randomUUID() };
}

/** Allocate a new timeline within an existing campaign; no fork is performed here. */
export function newTimelineRef(parent: TimelineRef): TimelineRef {
  validateTimelineRef(parent);
  return { campaignId: parent.campaignId, timelineId: randomUUID() };
}

export function entityRef(timeline: TimelineRef, entityId: EntityId): EntityRef {
  validateTimelineRef(timeline);
  id(entityId, "entity");
  return { campaignId: timeline.campaignId, timelineId: timeline.timelineId, entityId };
}

export function entityKey(ref: EntityRef): string {
  // Tuple encoding avoids collisions even with separator characters in legacy IDs.
  const scoped = entityRef(ref, ref.entityId);
  return JSON.stringify([scoped.campaignId, scoped.timelineId, scoped.entityId]);
}

function sameTimeline(a: TimelineRef, b: TimelineRef): boolean {
  return a.campaignId === b.campaignId && a.timelineId === b.timelineId;
}

const entityTypes = new Set<string>(Object.values(EntityType));
const placeTypes = [EntityType.LOCATION, EntityType.HABITAT] as const;

/**
 * Build a scoped, revisioned identity projection from the authoritative checkpoint.
 * Does not rewrite engine IDs, generate missing IDs, restore the world, or write SQL.
 * Snapshot/domain validation remains the simulation engine's responsibility.
 */
export class CheckpointIdentityIndex {
  readonly scope: Readonly<TimelineRef>;
  readonly revision: number;
  readonly worldId: string;
  private readonly entities = new Map<EntityId, Readonly<EntityProjection>>();

  constructor(checkpoint: Checkpoint) {
    validateTimelineRef(checkpoint);
    revision(checkpoint.revision);
    this.scope = Object.freeze({ campaignId: checkpoint.campaignId, timelineId: checkpoint.timelineId });
    this.revision = checkpoint.revision;
    const envelope = inspectSnapshot(checkpoint.snapshot.json);
    if (
      envelope.worldId !== checkpoint.snapshot.worldId ||
      envelope.snapshotSchemaVersion !== checkpoint.snapshot.snapshotSchemaVersion ||
      envelope.simulationTime !== checkpoint.snapshot.simulationTime
    ) throw new Error("Checkpoint envelope does not match its JSON.");
    this.worldId = envelope.worldId;
    id(this.worldId, "world");

    const raw: unknown = JSON.parse(envelope.json);
    if (!record(raw) || !Array.isArray(raw.entities)) throw new Error("Missing checkpoint entities.");
    const locations = new Map<EntityId, unknown>();
    for (const entry of raw.entities) {
      if (!record(entry)) throw new Error("Invalid checkpoint entity.");
      id(entry.id, "entity");
      if (this.entities.has(entry.id)) throw new Error(`Duplicate entity identity: ${entry.id}.`);
      if (typeof entry.type !== "string" || !entityTypes.has(entry.type) ||
          typeof entry.name !== "string" || !entry.name.trim()) throw new Error("Invalid entity classification or name.");
      const createdAt = entry.createdAt;
      revision(createdAt);
      if (createdAt > envelope.simulationTime) throw new Error("Entity creation is after checkpoint time.");
      this.entities.set(entry.id, Object.freeze({
        ...entityRef(this.scope, entry.id),
        entityType: entry.type as EntityType,
        name: entry.name,
        createdAt,
        updatedRevision: this.revision,
        entityJson: JSON.stringify(entry)
      }));
      locations.set(entry.id, entry.locationId);
    }

    // References in the legacy snapshot inherit the checkpoint namespace.
    for (const [entityId, location] of locations) {
      if (location === null) continue;
      id(location, "location");
      if (location === entityId) throw new Error("An entity cannot contain itself.");
      this.require(entityRef(this.scope, location), placeTypes);
    }
    if (raw.playerId !== null) {
      id(raw.playerId, "player");
      this.require(entityRef(this.scope, raw.playerId), [EntityType.HUMAN]);
    }
    validateGeography(raw.entities as BaseEntity[]);
    if(raw.canonRegistry!==undefined)validateCanon(raw.canonRegistry,raw.entities as BaseEntity[],envelope.simulationTime);
    if (raw.routes !== undefined) {
      if (!Array.isArray(raw.routes)) throw new Error("Invalid route references.");
      for (const route of raw.routes) {
        if (!record(route)) throw new Error("Invalid route reference.");
        id(route.originId, "route origin");
        id(route.destinationId, "route destination");
        this.require(entityRef(this.scope, route.originId), placeTypes);
        this.require(entityRef(this.scope, route.destinationId), placeTypes);
      }
    }
  }

  /** Never resolve a reference against another campaign or timeline, even if the ID matches. */
  require(ref: EntityRef, allowedTypes?: readonly EntityType[]): Readonly<EntityProjection> {
    validateTimelineRef(ref);
    id(ref.entityId, "entity");
    if (!sameTimeline(this.scope, ref)) throw new Error("Entity reference belongs to another timeline.");
    const entity = this.entities.get(ref.entityId);
    if (!entity) throw new Error(`Unknown entity identity: ${ref.entityId}.`);
    if (allowedTypes && !allowedTypes.includes(entity.entityType)) {
      throw new Error(`Entity reference has the wrong type: ${ref.entityId}.`);
    }
    return entity;
  }

  /** Rows correspond to the existing SQL entities composite primary key. */
  rows(): readonly Readonly<EntityProjection>[] {
    return [...this.entities.values()];
  }
}

/**
 * Validate a proposed next revision within one timeline. Terminal entities remain
 * addressable for history; a missing identity must not silently become a new one.
 * Forks and explicit audited corrections are separate operations.
 */
export function assertIdentityContinuity(previous: CheckpointIdentityIndex, next: CheckpointIdentityIndex): void {
  if (!sameTimeline(previous.scope, next.scope) || previous.worldId !== next.worldId) {
    throw new Error("Checkpoint identity scope or world changed.");
  }
  if (next.revision !== previous.revision + 1) throw new Error("Expected consecutive storage revisions.");
  for (const entity of previous.rows()) {
    const updated = next.require(entity);
    if (entity.entityType !== updated.entityType || entity.createdAt !== updated.createdAt) {
      throw new Error(`Immutable entity identity changed: ${entity.entityId}.`);
    }
  }
}
