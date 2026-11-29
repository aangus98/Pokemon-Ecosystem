import type { EventRecord } from "../engine/events.js";
import { EntityStatus, EntityType } from "../engine/types.js";
import type { EntityId, LocationId, SimulationTime } from "../engine/types.js";
import { canReachTime } from "../engine/validation.js";
import type { WorldState } from "../saves/worldstate.js";

const OBSERVATION = "knowledge.observation";
const DELIVERY = "knowledge.notice-delivery";

type KnowledgeWorld = Pick<WorldState, "entities" | "events" | "getTime" | "getCurrentDate">;

interface Claim {
  topic: string;
  text: string;
}

interface Report extends Claim {
  id: string;
  learnedAt: SimulationTime;
}

export type KnowledgeReport = Report & (
  | { kind: "observed"; locationId: LocationId }
  | { kind: "reported"; senderId: EntityId; sourceReportId: string }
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
      execute: () => {}
    });
    world.events.registerHandler(DELIVERY, {
      condition: event => {
        const recipientId = event.entityIds[0];
        return recipientId && this.activeHuman(recipientId) ? true : "The recipient is unavailable.";
      },
      execute: () => {}
    });
  }

  scheduleObservation(
    observerId: EntityId,
    locationId: LocationId,
    dueAt: SimulationTime,
    claim: Claim
  ): string {
    if (!this.activeHuman(observerId)) throw new Error("Observation requires an active human.");
    if (!this.isOpenLocation(locationId)) throw new Error("Observation site is unavailable.");
    if (!canReachTime(this.world, dueAt)) throw new Error("Invalid observation time.");
    const topic = claim.topic.trim();
    const text = claim.text.trim();
    if (!topic || !text) throw new Error("An observation needs a topic and text.");

    return this.world.events.schedule({
      type: OBSERVATION,
      kind: "scheduled",
      dueAt,
      priority: 0,
      entityIds: [observerId, locationId],
      payload: { topic, text }
    }).id;
  }

  sendNotice(senderId: EntityId, recipientId: EntityId, reportId: string, travelSeconds: number): string {
    if (!this.activeHuman(senderId)) throw new Error("The sender is unavailable.");
    if (!this.activeHuman(recipientId) || recipientId === senderId) {
      throw new Error("A notice needs a different active recipient.");
    }
    const dueAt = this.world.getTime() + travelSeconds;
    if (!Number.isSafeInteger(travelSeconds) || travelSeconds <= 0 || !canReachTime(this.world, dueAt)) {
      throw new Error("Invalid notice travel time.");
    }
    const report = this.getReports(senderId).find(entry => entry.id === reportId);
    if (!report) throw new Error("The sender has not learned that report.");

    return this.world.events.schedule({
      type: DELIVERY,
      kind: "scheduled",
      dueAt,
      entityIds: [recipientId, senderId],
      payload: { topic: report.topic, text: report.text, sourceReportId: report.id }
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

    const report = { id: event.id, topic: payload.topic, text: payload.text, learnedAt: record.processedAt };
    if (event.type === OBSERVATION) {
      return { ...report, kind: "observed", locationId: source };
    }
    if (typeof payload.sourceReportId !== "string") throw new Error("A delivered notice is missing its source report.");
    return { ...report, kind: "reported", senderId: source, sourceReportId: payload.sourceReportId };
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
