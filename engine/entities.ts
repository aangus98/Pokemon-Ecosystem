
// ==========================================
// Pokemon Ecosystem
// Core Engine — Entity Management
// ==========================================

import { randomUUID } from "node:crypto";

import {
  EntityType,
  EntityStatus,
  SimulationTier
} from "./types.js";

import type {
  BaseEntity,
  EntityId,
  LocationId,
  SimulationTime
} from "./types.js";

// Entity creation parameters
export interface CreateEntityOptions {
  name: string;
  type: EntityType;
  currentTime: SimulationTime;
  locationId?: LocationId | null;
  simulationTier?: SimulationTier;
  habitatProfileId?: string;
}

// Generate a permanent unique identifier
export function generateEntityId(
  type: EntityType
): EntityId {
  return `${type}-${randomUUID()}`;
}

/** A UUID-shaped identifier derived from a basis and a counter (FNV-1a), so that a
 * world replayed from the same save names the entities it creates identically. */
export function derivedEntityId(type: EntityType, basis: string, n: number): EntityId {
  const fnv = (text: string) => { let h = 0x811c9dc5; for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h; };
  const hex = [0, 1, 2, 3].map(k => fnv(`${basis}|${type}|${n}|${k}`).toString(16).padStart(8, "0")).join("");
  const variant = "89ab"[parseInt(hex[16]!, 16) % 4];
  return `${type}-${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

// Create a foundational entity
export function createEntity(
  options: CreateEntityOptions,
  id?: EntityId
): BaseEntity {
  const name = options.name.trim();

  if (name.length === 0) {
    throw new Error("Entity name cannot be empty.");
  }

  if (
    !Number.isSafeInteger(options.currentTime) ||
    options.currentTime < 0
  ) {
    throw new Error("Invalid entity creation time.");
  }

  return {
    id: id ?? generateEntityId(options.type),
    name,
    type: options.type,
    status: EntityStatus.ACTIVE,

    locationId: options.locationId ?? null,
    ...(options.habitatProfileId === undefined ? {} : { habitatProfileId: options.habitatProfileId }),

    createdAt: options.currentTime,
    updatedAt: options.currentTime,

    simulationTier:
      options.simulationTier ?? SimulationTier.LOCAL
  };
}

// Entity registry
export class EntityRegistry {
  private entities = new Map<EntityId, BaseEntity>();
  private observer?: (id: EntityId, time: SimulationTime) => void;

  /** With a basis (the world's ID), new entities get derived identifiers instead of random ones (II.10.5). */
  constructor(private readonly basis?: () => string) {}

  /** Told whenever an entity appears, moves or changes status, with the time it happened. */
  observe(observer: (id: EntityId, time: SimulationTime) => void): void {
    this.observer = observer;
  }

  // Register an entity
  register(entity: BaseEntity): void {
    if (this.entities.has(entity.id)) {
      throw new Error(
        `Entity ${entity.id} already exists.`
      );
    }

    this.entities.set(entity.id, structuredClone(entity));
    this.observer?.(entity.id, entity.updatedAt);
  }

  // Create and register an entity
  create(options: CreateEntityOptions): BaseEntity {
    let id: EntityId | undefined;
    const basis = this.basis?.();
    if (basis) for (let n = this.entities.size; ; n++) { id = derivedEntityId(options.type, basis, n); if (!this.entities.has(id)) break; }
    const entity = createEntity(options, id);

    this.register(entity);

    return entity;
  }

  // Retrieve an entity by its ID
  get(id: EntityId): BaseEntity | undefined {
    const entity = this.entities.get(id);

    return entity
      ? structuredClone(entity)
      : undefined;
  }

  /** An entity's name, without copying the entity: for hot loops (II.10.5). */
  nameOf(id: EntityId): string | undefined { return this.entities.get(id)?.name; }

  /** Where an entity is, without copying the entity. */
  locationOf(id: EntityId): LocationId | null | undefined { return this.entities.get(id)?.locationId; }

  // Check whether an entity exists
  has(id: EntityId): boolean {
    return this.entities.has(id);
  }

  // Retrieve every registered entity
  getAll(): BaseEntity[] {
    return Array.from(
      this.entities.values(),
      entity => structuredClone(entity)
    );
  }

  // Retrieve entities by classification
  getByType(type: EntityType): BaseEntity[] {
    return this.getAll().filter(
      entity => entity.type === type
    );
  }

  // Retrieve entities at a location
  getByLocation(
    locationId: LocationId
  ): BaseEntity[] {
    return this.getAll().filter(
      entity => entity.locationId === locationId
    );
  }

  // Retrieve entities by simulation tier
  getByTier(tier: SimulationTier): BaseEntity[] {
    return this.getAll().filter(
      entity => entity.simulationTier === tier
    );
  }

  // Retrieve active entities
  getActive(): BaseEntity[] {
    return this.getAll().filter(
      entity => entity.status === EntityStatus.ACTIVE
    );
  }

  // Update mutable entity properties
  update(
    id: EntityId,
    changes: Partial<
      Pick<
        BaseEntity,
        "name" |
        "locationId" |
        "simulationTier" |
        "status" |
        "npcProfile" |
        "habitatConditions"
      >
    >,
    currentTime: SimulationTime
  ): BaseEntity {

    const entity = this.entities.get(id);

    if (!entity) {
      throw new Error(`Entity ${id} does not exist.`);
    }

    // Validate the timestamp
    if (
      !Number.isSafeInteger(currentTime) ||
      currentTime < 0
    ) {
      throw new Error("Invalid entity update time.");
    }

    // Prevent backward time movement
    if (currentTime < entity.updatedAt) {
      throw new Error(
        "Entity updates cannot move backward in time."
      );
    }

    const name = changes.name?.trim() ?? entity.name;

    if (name.length === 0) {
      throw new Error("Entity name cannot be empty.");
    }

    if (
      entity.status === EntityStatus.DECEASED ||
      entity.status === EntityStatus.DESTROYED
    ) {
      throw new Error(
        "Terminal entities cannot be modified."
      );
    }

    const updated: BaseEntity = {
      ...entity,
      name,
      locationId:
        changes.locationId === undefined
          ? entity.locationId
          : changes.locationId,
      simulationTier:
        changes.simulationTier ?? entity.simulationTier,
      status:
        changes.status ?? entity.status,
      updatedAt: currentTime
    };

    if (changes.npcProfile !== undefined) {
      if (entity.type !== EntityType.HUMAN) throw new Error("NPC profiles require a human entity.");
      updated.npcProfile = structuredClone(changes.npcProfile);
    }
    if (changes.habitatConditions !== undefined) {
      if (entity.type !== EntityType.HABITAT || !entity.habitatProfileId) {
        throw new Error("Habitat conditions require a profiled habitat.");
      }
      updated.habitatConditions = structuredClone(changes.habitatConditions);
    }
    this.entities.set(id, updated);
    if (updated.locationId !== entity.locationId || updated.status !== entity.status) this.observer?.(id, currentTime);

    return structuredClone(updated);
  }

  // Move an entity to another location
  
// Move an entity to another location
move(
  id: EntityId,
  locationId: LocationId,
  currentTime: SimulationTime
): BaseEntity {
  const location = this.entities.get(locationId);

  if (!location) {
    throw new Error(
      `Location ${locationId} does not exist.`
    );
  }

  if (
    location.type !== EntityType.LOCATION &&
    location.type !== EntityType.HABITAT
  ) {
    throw new Error(
      "Destination must be a location or habitat."
    );
  }

  if (location.status !== EntityStatus.ACTIVE) {
    throw new Error("Destination is not active.");
  }

  return this.update(
    id,
    { locationId },
    currentTime
  );
}


  // Change simulation detail
  setTier(
    id: EntityId,
    tier: SimulationTier,
    currentTime: SimulationTime
  ): BaseEntity {
    return this.update(
      id,
      { simulationTier: tier },
      currentTime
    );
  }

  /** Simulation bookkeeping only: how much detail the engine spends on an entity.
   * Not a change in the world, so the entity's update time is left alone. */
  retier(id: EntityId, tier: SimulationTier): BaseEntity {
    const entity = this.entities.get(id);
    if (!entity) throw new Error(`Entity ${id} does not exist.`);
    if (!Number.isInteger(tier) || tier < SimulationTier.ACTIVE || tier > SimulationTier.GLOBAL) throw new Error("Invalid simulation tier.");
    entity.simulationTier = tier;
    return structuredClone(entity);
  }

  // Change lifecycle status
  setStatus(
    id: EntityId,
    status: EntityStatus,
    currentTime: SimulationTime
  ): BaseEntity {
    return this.update(
      id,
      { status },
      currentTime
    );
  }

  // Count registered entities
  count(): number {
    return this.entities.size;
  }

  // Export entities for future save files
  export(): BaseEntity[] {
    return this.getAll();
  }
}