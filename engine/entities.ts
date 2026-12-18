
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

// Create a foundational entity
export function createEntity(
  options: CreateEntityOptions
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
    id: generateEntityId(options.type),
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
    const entity = createEntity(options);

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