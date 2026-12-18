import { parseRouteCause, routeNoticePolicy } from "../engine/interruption-policy.js";
import type { RouteCause } from "../engine/interruption-policy.js";
import type { EventRecord } from "../engine/events.js";
import { EntityStatus, EntityType } from "../engine/types.js";
import type { EntityId, LocationId, SimulationTime } from "../engine/types.js";
import { canReachTime } from "../engine/validation.js";
import type { WorldState } from "../saves/worldstate.js";

const OBSERVATION = "knowledge.observation";
const DELIVERY = "knowledge.notice-delivery";
const ALERT = "knowledge.player-alert";

type KnowledgeWorld = WorldState;

/** A deed a claim reports: who did it, and the value it upheld or violated. */
export interface Deed {
  agentId: EntityId;
  value: string;
  effect: "upholds" | "violates";
}

interface Claim {
  topic: string;
  text: string;
  deed?: Deed;
}

interface NoticeOptions {
  interruptPlayer?: boolean;
  routeCause?: RouteCause;
}

interface ForwardedNotice extends NoticeOptions {
  recipientId: EntityId;
  travelSeconds: number;
}

interface Report extends Claim {
  id: string;
  learnedAt: SimulationTime;
}

export type KnowledgeReport = Report & { deed?: Deed } & (
  | { kind: "observed"; locationId: LocationId }
  /** `hops`: how many tellings from the first account; absent means one. */
  | { kind: "reported"; senderId: EntityId; sourceReportId: string; hops?: number }
);

export class KnowledgeSystem {
  constructor(private readonly world: KnowledgeWorld) {
    world.events.registerHandler(OBSERVATION, {
      condition: event => {
        const [observerId, locationId] = event.entityIds;
        const observer = observerId ? this.activeHuman(observerId) : undefined;
        if (!observer) return "The observer is unavailable.";
        if (!locationId || observer.locationId !== locationId || !this.isOpenLocation(locationId)) {
          return "The observer was not present at the site.";
        }
        return true;
      },
      execute: event => {
        const payload = event.payload;
        if (!payload || typeof payload !== "object" || Array.isArray(payload) || payload.recipientId === undefined) return;
        const [senderId] = event.entityIds;
        const { recipientId, travelSeconds, topic, text, interruptPlayer } = payload;
        const deed = this.readDeed(payload.deed);
        if (
          !senderId || typeof recipientId !== "string" || typeof travelSeconds !== "number" ||
          typeof topic !== "string" || typeof text !== "string"
        ) throw new Error("Invalid forwarded observation.");
        if (this.activeHuman(recipientId) && canReachTime(world, world.getTime() + travelSeconds)) {
          this.scheduleDelivery(senderId, recipientId, { topic, text, ...(deed && { deed }) }, event.id, world.getTime() + travelSeconds, {
            interruptPlayer: interruptPlayer === true,
            routeCause: parseRouteCause(payload.routeCause)
          });
        }
      }
    });
    world.events.registerHandler(DELIVERY, {
      condition: event => {
        const recipientId = event.entityIds[0];
        return recipientId && this.activeHuman(recipientId) ? true : "The recipient is unavailable.";
      },
      execute: event => {
        const recipient = event.entityIds[0];
        const payload = event.payload;
        if (
          recipient && recipient === world.getPlayerId() &&
          payload && typeof payload === "object" && !Array.isArray(payload) && (payload.interruptPlayer === true || (()=>{const cause=parseRouteCause(payload.routeCause);return !!cause&&routeNoticePolicy(world,recipient,cause)==="decision";})())
        ) {
          // Record delivery before the separate acknowledgment can pause advancement.
          world.events.schedule({
            type: ALERT, kind: "scheduled", dueAt: world.getTime(), priority: 3, requiresPlayer: true,
            entityIds: [recipient], payload: { noticeId: event.id }
          });
        }
      }
    });
    world.events.registerHandler(ALERT, { execute: () => {} });
  }

  scheduleObservation(
    observerId: EntityId,
    locationId: LocationId,
    dueAt: SimulationTime,
    claim: Claim,
    forward?: ForwardedNotice
  ): string {
    if (!this.activeHuman(observerId)) throw new Error("Observation requires an active human.");
    if (!this.isOpenLocation(locationId)) throw new Error("Observation site is unavailable.");
    if (!canReachTime(this.world, dueAt)) throw new Error("Invalid observation time.");
    const topic = claim.topic.trim();
    const text = claim.text.trim();
    if (!topic || !text) throw new Error("An observation needs a topic and text.");
    if (claim.deed !== undefined && !this.validDeed(claim.deed)) throw new Error("Invalid deed.");

    if (forward) this.validateDelivery(observerId, forward.recipientId, dueAt, forward.travelSeconds);
    return this.world.events.schedule({
      type: OBSERVATION,
      kind: "scheduled",
      dueAt,
      priority: 0,
      entityIds: [observerId, locationId],
      payload: {
        topic, text, ...(claim.deed && { deed: { ...claim.deed } }), ...(forward && {
          recipientId: forward.recipientId, travelSeconds: forward.travelSeconds,
          ...(forward.interruptPlayer && { interruptPlayer: true }),
          ...(forward.routeCause && {routeCause:{...forward.routeCause}})
        })
      }
    }).id;
  }

  sendNotice(
    senderId: EntityId, recipientId: EntityId, reportId: string, travelSeconds: number, options: NoticeOptions = {}
  ): string {
    if (!this.activeHuman(senderId)) throw new Error("The sender is unavailable.");
    const dueAt = this.validateDelivery(senderId, recipientId, this.world.getTime(), travelSeconds);
    const report = this.getReports(senderId).find(entry => entry.id === reportId);
    if (!report) throw new Error("The sender has not learned that report.");
    return this.scheduleDelivery(senderId, recipientId, report, report.id, dueAt, options);
  }

  /** Pass on a claim in conversation: both people are together, and it arrives a minute later.
   * `sourceReportId` names the teller's own source; `hops` counts tellings from the first account. */
  relay(senderId: EntityId, recipientId: EntityId, claim: Claim, sourceReportId: string, hops: number): string {
    const sender = this.activeHuman(senderId);
    if (!sender) throw new Error("The sender is unavailable.");
    const dueAt = this.validateDelivery(senderId, recipientId, this.world.getTime(), 60);
    if (!sender.locationId || this.world.entities.get(recipientId)?.locationId !== sender.locationId) throw new Error("Passing something on happens face to face.");
    if (!claim.topic.trim() || !claim.text.trim() || !sourceReportId || !Number.isSafeInteger(hops) || hops < 1 || hops > 64 ||
      (claim.deed !== undefined && !this.validDeed(claim.deed))) throw new Error("Invalid relayed claim.");
    return this.world.events.schedule({
      type: DELIVERY, kind: "scheduled", dueAt, entityIds: [recipientId, senderId],
      payload: { topic: claim.topic, text: claim.text, sourceReportId, hops, ...(claim.deed && { deed: { ...claim.deed } }) }
    }).id;
  }

  private validDeed(d: unknown): d is Deed {
    return !!d && typeof d === "object" && !Array.isArray(d) && typeof (d as Deed).agentId === "string" && this.world.entities.has((d as Deed).agentId) &&
      typeof (d as Deed).value === "string" && ((d as Deed).effect === "upholds" || (d as Deed).effect === "violates");
  }

  private readDeed(d: unknown): Deed | undefined {
    if (d === undefined) return undefined;
    if (!d || typeof d !== "object" || Array.isArray(d) || typeof (d as Deed).agentId !== "string" || typeof (d as Deed).value !== "string" ||
      ((d as Deed).effect !== "upholds" && (d as Deed).effect !== "violates")) throw new Error("Invalid saved deed.");
    const { agentId, value, effect } = d as Deed;
    return { agentId, value, effect };
  }

  private validateDelivery(senderId: EntityId, recipientId: EntityId, sentAt: SimulationTime, travelSeconds: number): number {
    if (!this.activeHuman(recipientId) || recipientId === senderId) {
      throw new Error("A notice needs a different active recipient.");
    }
    const dueAt = sentAt + travelSeconds;
    if (!Number.isSafeInteger(travelSeconds) || travelSeconds <= 0 || !canReachTime(this.world, dueAt)) {
      throw new Error("Invalid notice travel time.");
    }
    return dueAt;
  }

  private scheduleDelivery(
    senderId: EntityId, recipientId: EntityId, claim: Claim, sourceReportId: string,
    dueAt: SimulationTime, options: NoticeOptions
  ): string {
    return this.world.events.schedule({
      type: DELIVERY,
      kind: "scheduled",
      dueAt,
      entityIds: [recipientId, senderId],
      payload: {
        topic: claim.topic, text: claim.text, sourceReportId, ...(claim.deed && { deed: { ...claim.deed } }), ...(options.interruptPlayer && { interruptPlayer: true }), ...(options.routeCause&&{routeCause:{...options.routeCause}})
      }
    }).id;
  }

  /** Reports are kept in the order the character learned them, including disagreements. */
  getReports(characterId: EntityId, topic?: string): KnowledgeReport[] {
    const reports: KnowledgeReport[] = [];
    for (const record of this.world.events.getHistory()) {
      if (
        record.outcome !== "completed" || record.event.entityIds[0] !== characterId ||
        (record.event.type !== OBSERVATION && record.event.type !== DELIVERY)
      ) continue;

      const report = this.readReport(record);
      if (topic === undefined || report.topic === topic) reports.push(report);
    }
    return reports;
  }

  private readReport(record: EventRecord): KnowledgeReport {
    const event = record.event;
    const payload = event.payload;
    const source = event.entityIds[1];
    if (
      !source || !payload || typeof payload !== "object" || Array.isArray(payload) ||
      typeof payload.topic !== "string" || typeof payload.text !== "string"
    ) {
      throw new Error("Invalid saved knowledge report.");
    }

    const deed = this.readDeed(payload.deed);
    const report = { id: event.id, topic: payload.topic, text: payload.text, learnedAt: record.processedAt, ...(deed && { deed }) };
    if (event.type === OBSERVATION) {
      return { ...report, kind: "observed", locationId: source };
    }
    if (typeof payload.sourceReportId !== "string") throw new Error("A delivered notice is missing its source report.");
    if (payload.hops !== undefined && (!Number.isSafeInteger(payload.hops) || (payload.hops as number) < 1)) throw new Error("Invalid saved report hops.");
    return { ...report, kind: "reported", senderId: source, sourceReportId: payload.sourceReportId,
      ...(payload.hops !== undefined && { hops: payload.hops as number }) };
  }

  private activeHuman(id: EntityId) {
    const entity = this.world.entities.get(id);
    return entity?.type === EntityType.HUMAN && entity.status === EntityStatus.ACTIVE &&
      entity.updatedAt <= this.world.getTime() ? entity : undefined;
  }

  private isOpenLocation(id: LocationId): boolean {
    const entity = this.world.entities.get(id);
    return entity?.status === EntityStatus.ACTIVE &&
      (entity.type === EntityType.LOCATION || entity.type === EntityType.HABITAT);
  }
}
