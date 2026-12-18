
// ==========================================
// Pokemon Ecosystem
// Core Engine — World State
// ==========================================

import { randomUUID } from "node:crypto";

import { CompanionSystem } from "../systems/companions.js";
import type { Companion } from "../systems/companions.js";
import { EconomySystem } from "../systems/economy.js";
import type { EconomySnapshot } from "../systems/economy.js";
import { EcologySystem } from "../systems/ecology.js";
import { HumanRoutines } from "../systems/human.js";
import { JobSystem } from "../systems/jobs.js";
import type { DeliveryJob } from "../systems/jobs.js";
import { KnowledgeSystem } from "../systems/knowledge.js";
import { WildlifeSystem } from "../systems/pokemon.js";
import { ResearchSystem } from "../systems/research.js";
import type { SavedResearchReport } from "../systems/research.js";
import { RelationshipSystem } from "../systems/relationships.js";
import type { RelationshipSnapshot } from "../systems/relationships.js";

import { ActionEngine } from "../engine/actions.js";
import type { ActionSnapshot } from "../engine/actions.js";

import { EventEngine } from "../engine/events.js";
import type { EventSnapshot } from "../engine/events.js";

import { extendCanon,validateCanon } from "../engine/canon.js";
import type { CanonSnapshot } from "../engine/canon.js";
import { EntityRegistry } from "../engine/entities.js";
import { RouteNetwork } from "../engine/routes.js";
import type { TravelRoute } from "../engine/routes.js";
import { RandomEngine } from "../engine/random.js";
import type { RandomSnapshot } from "../engine/random.js";

import {
  EntityType,
  EntityStatus
} from "../engine/types.js";

import type {
  BaseEntity,
  EntityId,
  SimulationTime
} from "../engine/types.js";

// ==========================================
// World Configuration
// ==========================================

export interface WorldConfiguration {
  simulationDepth: "light" | "moderate" | "deep";

  difficulty:
    | "forgiving"
    | "realistic_fair"
    | "hardcore";

  canon:
    | "strict"
    | "expanded"
    | "original";

  availableRegions: "all" | string[];
}

// ==========================================
// World Metadata
// ==========================================

export interface WorldMetadata {
  worldId: string;
  name: string;
  engineVersion: string;
  schemaVersion: number;
  createdAt: string;
  turn: number;
}

// ==========================================
// World Clock State
// ==========================================

export interface WorldClockState {
  startDate: string;
  currentTime: SimulationTime;
}

// ==========================================
// Serializable World Snapshot
// ==========================================

export interface WorldSnapshot {
  metadata: WorldMetadata;
  configuration: WorldConfiguration;
  clock: WorldClockState;
  playerId: EntityId | null;
  entities: BaseEntity[];
  canonRegistry?: CanonSnapshot;
  random: RandomSnapshot;
  events: EventSnapshot;
  actions?: ActionSnapshot;
  relationships?: RelationshipSnapshot;
  routes?: TravelRoute[];
  economy?: EconomySnapshot;
  deliveries?: DeliveryJob[];
  companions?: Companion[];
  researchReports?: SavedResearchReport[];
}

// ==========================================
// World Creation Options
// ==========================================

export interface CreateWorldOptions {
  name: string;
  startDate: string;
  configuration?: Partial<WorldConfiguration>;
  seed?: number | string;
  randomSnapshot?: RandomSnapshot;
  eventSnapshot?: EventSnapshot;
  actionSnapshot?: ActionSnapshot;
  relationshipSnapshot?: RelationshipSnapshot;
}

// ==========================================
// Default Configuration
// ==========================================

export const DEFAULT_CONFIGURATION:
  WorldConfiguration = {
    simulationDepth: "deep",
    difficulty: "realistic_fair",
    canon: "expanded",
    availableRegions: "all"
};

// ==========================================
// World State Manager
// ==========================================

export class WorldState {

  private metadata: WorldMetadata;

  private configuration: WorldConfiguration;

  private clock: WorldClockState;

  private playerId: EntityId | null = null;
  private canonRegistry?: CanonSnapshot;

  public readonly entities: EntityRegistry;
  public readonly routes: RouteNetwork;

  public readonly random: RandomEngine;
  public readonly events: EventEngine;
  public readonly actions: ActionEngine;
  public readonly humanRoutines: HumanRoutines;
  public readonly knowledge: KnowledgeSystem;
  public readonly relationships: RelationshipSystem;
  public readonly ecology: EcologySystem;
  public readonly economy: EconomySystem;
  public readonly companions: CompanionSystem;
  public readonly research: ResearchSystem;
  public readonly jobs: JobSystem;
  public readonly wildlife: WildlifeSystem;

  constructor(options: CreateWorldOptions) {

    const name = options.name.trim();

    if (name.length === 0) {
      throw new Error("World name cannot be empty.");
    }

    const startDate = new Date(options.startDate);

    if (Number.isNaN(startDate.getTime())) {
      throw new Error("Invalid world start date.");
    }

    this.metadata = {
      worldId: randomUUID(),
      name,
      engineVersion: "0.1.0",
      schemaVersion: 3,
      createdAt: new Date().toISOString(),
      turn: 0
    };

    this.configuration = structuredClone({
      ...DEFAULT_CONFIGURATION,
      ...options.configuration
    });

    this.clock = {
      startDate: startDate.toISOString(),
      currentTime: 0
    };

    this.entities = new EntityRegistry();
    this.random = options.randomSnapshot
      ? RandomEngine.fromSnapshot(options.randomSnapshot)
      : new RandomEngine(options.seed);
    this.events = new EventEngine(this, options.eventSnapshot);
    this.routes = new RouteNetwork(this);
    this.humanRoutines = new HumanRoutines(this);
    this.knowledge = new KnowledgeSystem(this);
    this.relationships = new RelationshipSystem(this, options.relationshipSnapshot);
    this.ecology = new EcologySystem(this);
    this.wildlife = new WildlifeSystem(this);
    this.economy = new EconomySystem(this);
    this.companions = new CompanionSystem(this);
    this.actions = new ActionEngine(this, options.actionSnapshot);
    this.jobs = new JobSystem(this);
    this.research = new ResearchSystem(this);
  }

  // ========================================
  // Metadata
  // ========================================

  getMetadata(): WorldMetadata {
    return structuredClone(this.metadata);
  }

  getConfiguration(): WorldConfiguration {
    return structuredClone(this.configuration);
  }

  getTurn(): number {
    return this.metadata.turn;
  }

  incrementTurn(): void {
    this.metadata.turn += 1;
  }

  // ========================================
  // Time
  // ========================================

  getTime(): SimulationTime {
    return this.clock.currentTime;
  }

  getCurrentDate(): Date {

    const start = new Date(
      this.clock.startDate
    ).getTime();

    return new Date(
      start + this.clock.currentTime * 1000
    );
  }

  setTime(time: SimulationTime): void {

    if (!Number.isSafeInteger(time) || time < 0) {
      throw new Error("Invalid simulation time.");
    }

    if (time < this.clock.currentTime) {
      throw new Error(
        "Simulation time cannot move backward."
      );
    }

    this.clock.currentTime = time;
  }

  // ========================================
  // Player Management
  // ========================================

  setPlayer(id: EntityId): void {

    const entity = this.entities.get(id);

    if (!entity) {
      throw new Error("Player entity does not exist.");
    }

    if (entity.type !== EntityType.HUMAN) {
      throw new Error("Player must be a human entity.");
    }

    if (entity.status !== EntityStatus.ACTIVE) {
      throw new Error("Player must be an active entity.");
    }

    this.playerId = id;
  }

  getPlayerId(): EntityId | null {
    return this.playerId;
  }

  getPlayer(): BaseEntity | undefined {

    if (this.playerId === null) {
      return undefined;
    }

    return this.entities.get(this.playerId);
  }

  // ========================================
  // Save State
  // ========================================

  exportSnapshot(): WorldSnapshot {
    const entities = this.entities.export();
    if(this.canonRegistry!==undefined)this.canonRegistry=extendCanon(this.canonRegistry,entities,this.getTime());
    const routes = this.routes.exportSnapshot();
    const economy = this.economy.exportSnapshot();
    const deliveries = this.jobs.exportSnapshot();
    const companions = this.companions.exportSnapshot();
    const researchReports = this.research.exportSnapshot();

    return {
      metadata: structuredClone(this.metadata),

      configuration:
        structuredClone(this.configuration),

      clock: structuredClone(this.clock),

      playerId: this.playerId,

      entities,
      ...(this.canonRegistry!==undefined&&{canonRegistry:structuredClone(this.canonRegistry)}),
      ...(routes.length > 0 ? { routes } : {}),
      ...(economy.wallets.length || economy.shops.length ? { economy } : {}),
      ...(deliveries.length > 0 ? { deliveries } : {}),
      ...(companions.length > 0 ? { companions } : {}),
      ...(researchReports.length > 0 ? { researchReports } : {}),

      random: this.random.exportSnapshot(),
      events: this.events.exportSnapshot(),
      actions: this.actions.exportSnapshot(),
      relationships: this.relationships.exportSnapshot()
    };
  }

  toJSON(): string {

    return JSON.stringify(
      this.exportSnapshot(),
      null,
      2
    );
  }

  // ========================================
  // Restore World
  // ========================================

  static fromSnapshot(
    snapshot: WorldSnapshot
  ): WorldState {

    if (snapshot.metadata.schemaVersion !== 3) {
      throw new Error("Unsupported save schema.");
    }

    const world = new WorldState({
      name: snapshot.metadata.name,

      startDate: snapshot.clock.startDate,

      configuration: snapshot.configuration,

      randomSnapshot: snapshot.random,
      eventSnapshot: snapshot.events,
      actionSnapshot: snapshot.actions,
      relationshipSnapshot: snapshot.relationships
    });

    world.metadata = structuredClone(
      snapshot.metadata
    );

    world.setTime(snapshot.clock.currentTime);

    for (const entity of snapshot.entities) {
      world.entities.register(entity);
    }

    if(snapshot.canonRegistry!==undefined){
      validateCanon(snapshot.canonRegistry,snapshot.entities,snapshot.clock.currentTime);
      world.canonRegistry=structuredClone(snapshot.canonRegistry);
    }

    if (snapshot.economy !== undefined) world.economy.restore(snapshot.economy);
    if (snapshot.deliveries !== undefined) world.jobs.restore(snapshot.deliveries);
    if (snapshot.companions !== undefined) world.companions.restore(snapshot.companions);
    if (snapshot.researchReports !== undefined) world.research.restore(snapshot.researchReports);

    if (snapshot.routes !== undefined) {
      if (!Array.isArray(snapshot.routes)) throw new Error("Invalid saved routes.");
      for (const route of snapshot.routes) world.routes.add(route);
    }

    if (snapshot.playerId !== null) {

      const player = world.entities.get(
        snapshot.playerId
      );

      if (!player || player.type !== EntityType.HUMAN) {
        throw new Error("Invalid saved player entity.");
      }

      world.playerId = snapshot.playerId;
    }

    return world;
  }
}

