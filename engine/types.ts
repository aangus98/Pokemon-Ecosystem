
// ==========================================
// Pokemon Ecosystem
// Core Engine — Universal Types
// ==========================================

// Universal identifiers
export type EntityId = string;
export type LocationId = string;
export type SimulationTime = number;

// Entity classifications
export enum EntityType {
  HUMAN = "human",
  POKEMON = "pokemon",
  LOCATION = "location",
  HABITAT = "habitat",
  BUSINESS = "business",
  INSTITUTION = "institution",
  ITEM = "item",
  GROUP = "group",
  RESOURCE = "resource",
  KNOWLEDGE = "knowledge"
}

// Entity lifecycle
export enum EntityStatus {
  ACTIVE = "active",
  INACTIVE = "inactive",
  DECEASED = "deceased",
  DESTROYED = "destroyed"
}

// Simulation detail
export enum SimulationTier {
  ACTIVE = 1,
  LOCAL = 2,
  REGIONAL = 3,
  GLOBAL = 4
}

// Foundational entity properties
export interface BaseEntity {
  id: EntityId;
  name: string;
  type: EntityType;
  status: EntityStatus;

  locationId: LocationId | null;

  createdAt: SimulationTime;
  updatedAt: SimulationTime;

  simulationTier: SimulationTier;
  npcProfile?: NpcProfile;
  habitatProfileId?: string;
  habitatConditions?: HabitatConditions;
  /** II.4 closure: district, property, building or site below a settlement. */
  placeKind?: "district" | "property" | "building" | "site";
}

export interface HabitatConditions {
  unavailableFood: string[];
  cover: string[] | null;
}

// Shared biological condition
export interface PhysicalCondition {
  health: number;
  energy: number;
  nutrition: number;
  hydration: number;
  stress: number;
}

// Human attributes
export interface HumanAttributes {
  strength: number;
  dexterity: number;
  constitution: number;
  intelligence: number;
  wisdom: number;
  charisma: number;
}

// Shared personality traits
export interface Personality {
  openness: number;
  conscientiousness: number;
  extraversion: number;
  agreeableness: number;
  emotionalStability: number;

  ambition: number;
  courage: number;
  compassion: number;
  integrity: number;
  patience: number;
}

export interface NpcProfile {
  role: string;
  personality: Personality;
}

// Learned abilities
export interface Skill {
  id: string;
  name: string;
  proficiency: number;
  experience: number;
}

// Inventory
export interface InventoryEntry {
  itemId: EntityId;
  quantity: number;
}

// Personal objectives
export interface Goal {
  id: string;
  description: string;
  priority: number;
  progress: number;
  deadline: SimulationTime | null;
  completed: boolean;
}
