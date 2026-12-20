import { TIME } from "../engine/clock.js";
import { EntityStatus, EntityType } from "../engine/types.js";
import type { EntityId, LocationId, PhysicalCondition } from "../engine/types.js";
import type { WorldState } from "../saves/worldstate.js";

export const CARE_DURATION = { feed: 10 * TIME.MINUTE, rest: 30 * TIME.MINUTE } as const;
export type CareTask = keyof typeof CARE_DURATION;

export interface Companion extends Pick<PhysicalCondition, "nutrition" | "energy"> {
  companionId: EntityId;
  handlerId: EntityId;
  rationId: EntityId;
  travelsWithHandler?: true;
  trackPractice?: string[];
}

type CareWorld = Pick<WorldState, "entities" | "economy" | "getTime">;

function conditionInRange(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= 100;
}

export class CompanionSystem {
  private companions = new Map<EntityId, Companion>();

  constructor(private readonly world: CareWorld) {}

  register(companion: Companion): void {
    this.validate(companion);
    if (this.companions.has(companion.companionId)) throw new Error("This companion already has a handler.");
    this.companions.set(companion.companionId, structuredClone(companion));
  }

  /** A companion passes to a new handler, as by inheritance (II.10.2). */
  reassign(companionId: EntityId, handlerId: EntityId): Companion {
    const c = this.companions.get(companionId);
    if (!c) throw new Error("Unknown companion.");
    const next = { ...c, handlerId };
    this.validate(next);
    this.companions.set(companionId, next);
    return structuredClone(next);
  }
  handledBy(handlerId: EntityId): EntityId[] { return [...this.companions.values()].filter(c => c.handlerId === handlerId).map(c => c.companionId).sort(); }

  getCondition(companionId: EntityId): Companion | undefined {
    return structuredClone(this.companions.get(companionId));
  }

  getBlocker(handlerId: EntityId, companionId: EntityId, task: CareTask): string | null {
    const problem = this.getMeetingBlocker(handlerId, companionId);
    if (problem) return problem;
    const companion = this.companions.get(companionId)!;
    if (task === "rest") return companion.energy === 100 ? "The companion is already rested." : null;
    if (companion.nutrition === 100) return "The companion is already full.";
    if (this.world.economy.getItemQuantity(handlerId, companion.rationId) < 1) return "Feeding requires a ration.";
    return null;
  }

  getTrackingBlocker(handlerId: EntityId, companionId: EntityId): string | null {
    const problem = this.getMeetingBlocker(handlerId, companionId);
    if (problem) return problem;
    const companion = this.companions.get(companionId)!;
    if (companion.nutrition < 50) return "The companion declines to search while hungry.";
    if (companion.energy < 45) return "The companion needs to rest before searching for tracks.";
    return null;
  }

  getTrackDetectionWindow(companionId: EntityId): number {
    return (this.companions.get(companionId)?.trackPractice?.length ?? 0) >= 3 ? 3 * TIME.HOUR : 2 * TIME.HOUR;
  }

  finishTrackInterval(companionId: EntityId, date: Date): void {
    const companion = this.companions.get(companionId)!;
    companion.energy -= 15;
    const practice = companion.trackPractice ??= [];
    const day = date.toISOString().slice(0, 10);
    if (practice.length < 3 && !practice.includes(day)) practice.push(day);
  }

  finishCare(handlerId: EntityId, companionId: EntityId, task: CareTask): void {
    const blocker = this.getBlocker(handlerId, companionId, task);
    if (blocker) throw new Error(blocker);
    const companion = this.companions.get(companionId)!;
    if (task === "feed") {
      this.world.economy.consumeItem(handlerId, companion.rationId, 1);
      companion.nutrition = Math.min(100, companion.nutrition + 25);
    } else {
      companion.energy = Math.min(100, companion.energy + 35);
    }
  }

  followMovement(handlerId: EntityId, originId: LocationId | null, destinationId: LocationId): void {
    if (originId === null) return;
    const now = this.world.getTime();
    for (const companion of this.companions.values()) {
      if (!companion.travelsWithHandler || companion.handlerId !== handlerId) continue;
      const pokemon = this.world.entities.get(companion.companionId);
      if (pokemon?.status === EntityStatus.ACTIVE && pokemon.locationId === originId && pokemon.updatedAt <= now) {
        this.world.entities.move(pokemon.id, destinationId, now);
      }
    }
  }

  exportSnapshot(): Companion[] {
    return structuredClone([...this.companions.values()]);
  }

  restore(snapshot: Companion[]): void {
    if (!Array.isArray(snapshot)) throw new Error("Invalid saved companions.");
    const restored = new CompanionSystem(this.world);
    for (const companion of snapshot) restored.register(companion);
    this.companions = restored.companions;
  }

  private getMeetingBlocker(handlerId: EntityId, companionId: EntityId): string | null {
    const companion = this.companions.get(companionId);
    if (!companion || companion.handlerId !== handlerId) return "This Pokémon is not your companion.";

    const handler = this.world.entities.get(handlerId);
    const pokemon = this.world.entities.get(companionId);
    const site = handler?.locationId ? this.world.entities.get(handler.locationId) : undefined;
    const now = this.world.getTime();
    if (
      handler?.status !== EntityStatus.ACTIVE || handler.updatedAt > now ||
      pokemon?.status !== EntityStatus.ACTIVE || pokemon.updatedAt > now ||
      site?.status !== EntityStatus.ACTIVE || site.updatedAt > now || pokemon.locationId !== site.id ||
      (site.type !== EntityType.LOCATION && site.type !== EntityType.HABITAT)
    ) return "The handler and companion must be together at an open site.";

    return null;
  }

  private validate(companion: Companion): void {
    const { entities } = this.world;
    if (
      !companion || entities.get(companion.companionId)?.type !== EntityType.POKEMON ||
      entities.get(companion.handlerId)?.type !== EntityType.HUMAN ||
      entities.get(companion.rationId)?.type !== EntityType.ITEM ||
      (companion.travelsWithHandler !== undefined && companion.travelsWithHandler !== true) ||
      (companion.trackPractice !== undefined && (
        !Array.isArray(companion.trackPractice) || companion.trackPractice.length > 3 ||
        new Set(companion.trackPractice).size !== companion.trackPractice.length ||
        companion.trackPractice.some(day => typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day))
      )) ||
      !conditionInRange(companion.nutrition) || !conditionInRange(companion.energy)
    ) throw new Error("Invalid companion handler, ration, or condition.");
  }
}
