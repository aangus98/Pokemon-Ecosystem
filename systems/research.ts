import { TIME } from "../engine/clock.js";
import type { SurveyInterval } from "../engine/actions.js";
import { EntityStatus, EntityType } from "../engine/types.js";
import type { EntityId, LocationId, SimulationTime, Skill } from "../engine/types.js";
import type { WorldState } from "../saves/worldstate.js";

export interface SurveyCitation {
  actionId: string;
  startedAt: SimulationTime;
}

export interface ReportSubmission {
  id: string;
  question: string;
  hypothesis: string;
  citations: readonly SurveyCitation[];
}

type Observation = SurveyCitation & { habitatId: LocationId } & Extract<SurveyInterval, { status: "completed" }>;

export interface ResearchReview {
  reviewerId: EntityId;
  reviewedAt: SimulationTime;
  outcome: "approved" | "needs_revision";
  feedback: string;
  comparisons: string[];
  earnedMark: boolean;
}

export interface SavedResearchReport extends ReportSubmission {
  researcherId: EntityId;
  submittedAt: SimulationTime;
  review: ResearchReview | null;
}

export interface ResearchReport extends SavedResearchReport {
  observations: Observation[];
}

const TIME_OF_DAY = ["night", "morning", "afternoon", "evening"] as const;

type ResearchWorld = Pick<WorldState, "actions" | "ecology" | "entities" | "getTime" | "getCurrentDate">;

export class ResearchSystem {
  private reports = new Map<string, ResearchReport>();

  constructor(private readonly world: ResearchWorld) {}

  submitReport(researcherId: EntityId, submission: ReportSubmission): ResearchReport {
    if (!this.isActiveHuman(researcherId)) throw new Error("A report requires an active human researcher.");
    if (this.world.actions.getPending()?.request.actorId === researcherId) {
      throw new Error("Finish the current action before submitting a report.");
    }
    const report = this.readReport({
      ...submission, researcherId, submittedAt: this.world.getTime(), review: null
    });
    if (this.reports.has(report.id)) throw new Error("This report ID is already in use.");
    this.reports.set(report.id, report);
    return structuredClone(report);
  }

  reviewReport(reportId: string, reviewerId: EntityId): ResearchReview {
    const report = this.reports.get(reportId);
    if (!report) throw new Error("Unknown research report.");
    if (report.review) {
      if (report.review.reviewerId !== reviewerId) throw new Error("This report already has a review.");
      return structuredClone(report.review);
    }
    const reviewer = this.world.entities.get(reviewerId);
    if (
      !this.isActiveHuman(reviewerId) || reviewerId === report.researcherId ||
      reviewer?.npcProfile?.role !== "reviewer"
    ) throw new Error("Review requires a different active human with the reviewer role.");

    const comparisons = this.getComparisons(report.observations);
    const priorComparisons = new Set<string>();
    for (const previous of this.reports.values()) {
      if (previous.researcherId !== report.researcherId || !previous.review) continue;
      for (const comparison of previous.review.comparisons) priorComparisons.add(comparison);
    }
    const approved = comparisons.length > 0;
    const earnedMark = comparisons.some(comparison => !priorComparisons.has(comparison));
    let feedback = approved
      ? "The notes support a comparison. Retain the explanation as a hypothesis and record confounding factors on the next visit."
      : "Compare at least 15 minutes of completed observations in each of two conditions at the same site. Try another tide, or another time of day at a non-tidal site.";
    if (approved && !earnedMark) feedback += " Field Research already has credit for this comparison.";
    const review: ResearchReview = {
      reviewerId, reviewedAt: this.world.getTime(), outcome: approved ? "approved" : "needs_revision",
      feedback, comparisons, earnedMark
    };
    report.review = review;
    return structuredClone(review);
  }

  getReport(id: string): ResearchReport | undefined {
    return structuredClone(this.reports.get(id));
  }

  getFieldResearchSkill(researcherId: EntityId): Skill {
    let experience = 0;
    for (const report of this.reports.values()) {
      if (report.researcherId === researcherId && report.review?.earnedMark) experience++;
    }
    return { id: "field-research", name: "Field Research", experience, proficiency: Math.min(2, Math.floor(experience / 3)) };
  }

  exportSnapshot(): SavedResearchReport[] {
    return structuredClone(Array.from(this.reports.values(), ({ observations, ...report }) => report));
  }

  restore(snapshot: SavedResearchReport[]): void {
    if (!Array.isArray(snapshot)) throw new Error("Invalid saved research reports.");
    const restored = new Map<string, ResearchReport>();
    for (const saved of snapshot) {
      const report = this.readReport(saved);
      if (restored.has(report.id)) throw new Error("Duplicate saved research report.");
      restored.set(report.id, report);
    }
    this.reports = restored;
  }

  private readReport(saved: SavedResearchReport): ResearchReport {
    if (
      !saved || typeof saved.id !== "string" || !saved.id || saved.id.trim() !== saved.id ||
      this.world.entities.get(saved.researcherId)?.type !== EntityType.HUMAN ||
      typeof saved.question !== "string" || !saved.question.trim() ||
      typeof saved.hypothesis !== "string" || !saved.hypothesis.trim() ||
      !Number.isSafeInteger(saved.submittedAt) || saved.submittedAt < 0 ||
      saved.submittedAt > this.world.getTime() ||
      !Array.isArray(saved.citations) || saved.citations.length === 0
    ) throw new Error("A report needs an ID, question, hypothesis, and completed survey citations.");

    const notes = new Map(this.world.actions.getSurveyNotes(saved.researcherId).map(note => [note.actionId, note]));
    const cited = new Set<string>();
    const observations = saved.citations.map(citation => {
      if (!citation || typeof citation.actionId !== "string" || !Number.isSafeInteger(citation.startedAt)) {
        throw new Error("Invalid survey citation.");
      }
      const note = notes.get(citation.actionId);
      const interval = note?.intervals.find(entry => entry.startedAt === citation.startedAt && entry.status === "completed");
      const key = JSON.stringify([citation.actionId, citation.startedAt]);
      if (
        !note || note.status === "pending" || interval?.status !== "completed" ||
        interval.endedAt > saved.submittedAt || cited.has(key)
      ) throw new Error("Cite each completed interval from your own finished surveys once.");
      cited.add(key);
      return { actionId: note.actionId, habitatId: note.habitatId, ...interval };
    });

    const review = saved.review;
    if (review !== null && (
      !review || this.world.entities.get(review.reviewerId)?.type !== EntityType.HUMAN ||
      review.reviewerId === saved.researcherId ||
      !Number.isSafeInteger(review.reviewedAt) || review.reviewedAt < saved.submittedAt ||
      review.reviewedAt > this.world.getTime() ||
      (review.outcome !== "approved" && review.outcome !== "needs_revision") ||
      typeof review.feedback !== "string" || typeof review.earnedMark !== "boolean" ||
      !Array.isArray(review.comparisons) || review.comparisons.some(key => typeof key !== "string") ||
      (review.outcome === "approved") !== (review.comparisons.length > 0) ||
      (review.earnedMark && review.outcome !== "approved")
    )) throw new Error("Invalid saved research review.");

    return {
      id: saved.id, researcherId: saved.researcherId, submittedAt: saved.submittedAt,
      question: saved.question.trim(), hypothesis: saved.hypothesis.trim(),
      citations: observations.map(({ actionId, startedAt }) => ({ actionId, startedAt })),
      observations, review: structuredClone(review)
    };
  }

  private getComparisons(observations: readonly Observation[]): string[] {
    const sites = new Map<LocationId, Map<string, number>>();
    const epoch = this.world.getCurrentDate().getTime() - this.world.getTime() * 1000;
    for (const observation of observations) {
      const { habitatId, tide, endedAt, startedAt } = observation;
      const start = new Date(epoch + startedAt * 1000);
      const end = new Date(epoch + endedAt * 1000);
      const endBand = TIME_OF_DAY[Math.floor(end.getUTCHours() / 6)]!;
      const condition = tide ?? endBand;
      // An interval spanning a change stays in the report without counting as matched effort.
      const startCondition = tide === null
        ? TIME_OF_DAY[Math.floor(start.getUTCHours() / 6)]
        : this.world.ecology.getFieldGuide(habitatId, start)?.tide;
      if (startCondition !== condition) continue;
      const effort = sites.get(habitatId) ?? new Map<string, number>();
      effort.set(condition, (effort.get(condition) ?? 0) + endedAt - startedAt);
      sites.set(habitatId, effort);
    }
    const comparisons: string[] = [];
    for (const [site, effort] of sites) {
      const conditions = [...effort]
        .filter(([, duration]) => duration >= TIME.QUARTER_HOUR)
        .map(([condition]) => condition)
        .sort();
      for (const [index, first] of conditions.entries()) {
        for (const second of conditions.slice(index + 1)) comparisons.push(JSON.stringify([site, first, second]));
      }
    }
    return comparisons;
  }

  private isActiveHuman(id: EntityId): boolean {
    const human = this.world.entities.get(id);
    return human?.type === EntityType.HUMAN && human.status === EntityStatus.ACTIVE &&
      human.updatedAt <= this.world.getTime();
  }
}
