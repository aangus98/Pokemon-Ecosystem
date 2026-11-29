import { isDeepStrictEqual } from "node:util";
import { TIME } from "../engine/clock.js";
import type { SimulationActionResult } from "../engine/simulation.js";
import { EntityStatus } from "../engine/types.js";
import type { PromiseRecord } from "../systems/relationships.js";
import type { Expedition } from "./expedition.js";
import { collectSamples, compareSamples, DEFAULT_PLAN } from "./field-study.js";
import type { StudyFinding, StudyPlan } from "./field-study.js";

const SCOPE = "saltmarsh fieldwork";
const ASSIGNMENT = "Post-storm estuary follow-up";
const CHECK_IN = "Post-storm fieldwork check-in";
const OPENS_AT = 4 * TIME.HOUR;
export const STUDY_PAYOUT = 32;

type Permit = { kind: "independent" } | { kind: "supervised"; opensAt: number; closesAt: number };

export interface FieldCampaignSnapshot {
  assignment?: { promiseId: string; originalDeadline: number; plan: StudyPlan; finding?: StudyFinding };
  permit?: Permit;
  checkIn?: { promiseId: string; opensAt: number };
}

function validPlan(plan: StudyPlan): boolean {
  return typeof plan?.interaction === "string" && plan.interaction.trim().length > 0 &&
    typeof plan.sharedTide === "string" && plan.sharedTide.trim().length > 0 &&
    plan.interaction.trim().toLowerCase() !== plan.sharedTide.trim().toLowerCase();
}

export class FieldCampaign {
  private readonly state: FieldCampaignSnapshot;

  constructor(private readonly expedition: Expedition, saved: FieldCampaignSnapshot = {}) {
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) throw new Error("Invalid field campaign save.");
    this.state = structuredClone(saved);
    const { assignment, permit, checkIn } = this.state;
    if (assignment !== undefined) {
      const promise = this.savedPromise(assignment?.promiseId, ASSIGNMENT);
      if (!validPlan(assignment.plan) || !Number.isSafeInteger(assignment.originalDeadline) ||
        assignment.originalDeadline <= promise.agreedAt ||
        ![assignment.originalDeadline, assignment.originalDeadline + TIME.DAY].includes(promise.deadline) ||
        (promise.status === "kept") !== (assignment.finding !== undefined) ||
        (assignment.finding !== undefined && (
          !["pattern_observed", "inconclusive"].includes(assignment.finding.outcome) ||
          typeof assignment.finding.feedback !== "string" ||
          assignment.finding.samples?.length !== 2
        ))
      ) throw new Error("Invalid saved field assignment.");
      if (assignment.finding && promise.status === "kept") {
        const { world, playerId, stops } = expedition;
        const original = collectSamples(world, playerId, stops.estuary, promise.agreedAt)
          .filter(sample => sample.endedAt <= promise.resolvedAt);
        if (!isDeepStrictEqual(assignment.finding, compareSamples(original))) {
          throw new Error("The saved finding does not match its survey records.");
        }
      }
    }
    if (permit !== undefined && (permit?.kind !== "independent" && (
      permit?.kind !== "supervised" || !Number.isSafeInteger(permit.opensAt) ||
      permit.opensAt < OPENS_AT || permit.closesAt !== permit.opensAt + TIME.HOUR
    ))) throw new Error("Invalid saved blind permit.");
    if (checkIn !== undefined) {
      const promise = this.savedPromise(checkIn?.promiseId, CHECK_IN);
      if (checkIn.opensAt <= promise.agreedAt || checkIn.opensAt !== promise.deadline - 4 * TIME.HOUR) {
        throw new Error("Invalid saved fieldwork check-in.");
      }
    }
  }

  get assignment() {
    const assignment = this.state.assignment;
    if (!assignment) return undefined;
    return structuredClone({
      ...assignment,
      promise: this.savedPromise(assignment.promiseId, ASSIGNMENT)
    });
  }

  get checkIn() {
    const checkIn = this.state.checkIn;
    if (!checkIn) return undefined;
    return { ...checkIn, promise: this.savedPromise(checkIn.promiseId, CHECK_IN) };
  }

  get permit(): Permit | undefined {
    return structuredClone(this.state.permit);
  }

  get reliability() {
    const { world, playerId, reviewerId } = this.expedition;
    return world.relationships.getRelationship(reviewerId, playerId, SCOPE).reliability;
  }

  get offerReady(): boolean {
    return this.expedition.world.getTime() >= OPENS_AT;
  }

  get offeredDeadline(): number {
    return this.futureSlot(3, 16);
  }

  checkpoint(): FieldCampaignSnapshot {
    return structuredClone(this.state);
  }

  accept(): PromiseRecord {
    this.requireOfficeMeeting();
    if (!this.offerReady) throw new Error("The follow-up assignment goes on the board at noon after the storm.");
    if (this.state.assignment) throw new Error("You already accepted this assignment.");
    const deadline = this.offeredDeadline;
    const promise = this.makePromise(ASSIGNMENT, deadline);
    this.state.assignment = { promiseId: promise.id, originalDeadline: deadline, plan: { ...DEFAULT_PLAN } };
    return promise;
  }

  changePlan(interaction: string, sharedTide: string): void {
    const assignment = this.requireActiveAssignment();
    this.requireIdle();
    const plan = { interaction: interaction.trim(), sharedTide: sharedTide.trim() };
    if (!validPlan(plan)) throw new Error("Write two distinct hypotheses for the study.");
    assignment.plan = plan;
  }

  extend(): PromiseRecord {
    this.requireOfficeMeeting();
    const assignment = this.requireActiveAssignment();
    const { world } = this.expedition;
    const promise = this.savedPromise(assignment.promiseId, ASSIGNMENT);
    if (promise.deadline !== assignment.originalDeadline) throw new Error("Mara has already granted the one-day extension.");
    return world.relationships.extendPromise(promise.id, promise.deadline + TIME.DAY);
  }

  get samples() {
    const { world, playerId, stops } = this.expedition;
    const assignment = this.assignment;
    return assignment ? collectSamples(world, playerId, stops.estuary, assignment.promise.agreedAt) : [];
  }

  submit(): StudyFinding {
    if (this.state.assignment?.finding) return structuredClone(this.state.assignment.finding);
    this.requireOfficeMeeting();
    const assignment = this.requireActiveAssignment();
    const finding = compareSamples(this.samples);
    if (!finding) {
      throw new Error("Mara needs two complete 15-minute estuary observations on different days, from the same station and at the same UTC time, tide and light.");
    }
    const { world, playerId } = this.expedition;
    if (!Number.isSafeInteger(world.economy.getWallet(playerId).balance + STUDY_PAYOUT)) {
      throw new Error("The wallet cannot receive this payment.");
    }
    world.relationships.fulfillPromise(assignment.promiseId);
    world.economy.credit(playerId, STUDY_PAYOUT);
    assignment.finding = finding;
    return structuredClone(finding);
  }

  requestPermit(): Permit {
    this.requireOfficeMeeting();
    if (!this.offerReady) throw new Error("Mara will discuss blind access after the storm.");
    const reliability = this.reliability;
    if (reliability === "unreliable" || reliability === "uncertain") {
      throw new Error("Mara wants a kept check-in before offering blind access. Use `check-in` to arrange one.");
    }
    if (reliability === "reliable" || reliability === "trusted") {
      this.state.permit = { kind: "independent" };
    } else {
      const current = this.state.permit;
      if (current?.kind === "supervised" && this.expedition.world.getTime() < current.closesAt) return { ...current };
      const opensAt = this.futureSlot(1, 9, 30);
      this.state.permit = { kind: "supervised", opensAt, closesAt: opensAt + TIME.HOUR };
    }
    return { ...this.state.permit };
  }

  bookCheckIn(): PromiseRecord {
    this.requireOfficeMeeting();
    if (!["uncertain", "unreliable"].includes(this.reliability)) {
      throw new Error("Mara has no missed fieldwork commitment to discuss.");
    }
    if (this.checkIn?.promise.status === "pending") throw new Error("You already have a check-in scheduled.");
    const opensAt = this.futureSlot(1, 12);
    const promise = this.makePromise(CHECK_IN, opensAt + 4 * TIME.HOUR);
    this.state.checkIn = { promiseId: promise.id, opensAt };
    return promise;
  }

  attendCheckIn(): PromiseRecord {
    this.requireOfficeMeeting();
    const checkIn = this.checkIn;
    if (!checkIn) throw new Error("Arrange a check-in with Mara first.");
    if (this.expedition.world.getTime() < checkIn.opensAt) throw new Error("Return during the scheduled check-in window.");
    return this.expedition.world.relationships.fulfillPromise(checkIn.promise.id);
  }

  surveyBlind(): SimulationActionResult {
    const { world, stops, playerId, reviewerId, simulation } = this.expedition;
    if (world.getPlayer()?.locationId !== stops.estuary) throw new Error("The observation blind is at the estuary.");
    const permit = this.state.permit;
    const reliability = this.reliability;
    const now = world.getTime();
    if (!permit || reliability === "uncertain" || reliability === "unreliable") {
      throw new Error("Ask Mara at the survey office for permission to use the blind.");
    }
    if (permit.kind === "independent" && reliability === "neutral") throw new Error("Ask Mara about supervised access.");
    if (permit.kind === "supervised" && (now < permit.opensAt || now + TIME.QUARTER_HOUR > permit.closesAt)) {
      throw new Error("A full survey must fit inside your supervised appointment. Ask Mara to reschedule if it passed.");
    }
    return simulation.submitAction({
      kind: "survey", actorId: playerId, durationSeconds: TIME.QUARTER_HOUR, station: "blind",
      ...(permit.kind === "supervised" && { supervisorId: reviewerId })
    });
  }

  private requireActiveAssignment() {
    const assignment = this.state.assignment;
    if (!assignment) throw new Error("Accept the follow-up assignment at the survey office first.");
    const promise = this.savedPromise(assignment.promiseId, ASSIGNMENT);
    if (promise.status !== "pending" || this.expedition.world.getTime() > promise.deadline) {
      throw new Error("The follow-up assignment is already completed or its deadline has passed.");
    }
    return assignment;
  }

  private requireIdle(): void {
    if (this.expedition.world.actions.getPending()) throw new Error("Finish or cancel your current action first.");
  }

  private requireOfficeMeeting(): void {
    this.requireIdle();
    const { world, reviewerId, stops } = this.expedition;
    const office = world.entities.get(stops.office);
    const reviewer = world.entities.get(reviewerId);
    if (office?.status !== EntityStatus.ACTIVE || reviewer?.status !== EntityStatus.ACTIVE ||
      world.getPlayer()?.locationId !== office.id || reviewer.locationId !== office.id) {
      throw new Error("Meet Mara at the open survey office.");
    }
  }

  private makePromise(description: string, deadline: number): PromiseRecord {
    const { world, playerId, reviewerId, stops } = this.expedition;
    return world.relationships.makePromise(playerId, reviewerId, {
      scope: SCOPE, description, locationId: stops.office, deadline
    });
  }

  private savedPromise(id: string | undefined, description: string): PromiseRecord {
    const { world, playerId, reviewerId, stops } = this.expedition;
    const promise = id ? world.relationships.getPromise(id) : undefined;
    if (!promise || promise.scope !== SCOPE || promise.description !== description ||
      promise.makerId !== playerId || promise.recipientId !== reviewerId || promise.locationId !== stops.office) {
      throw new Error("The field campaign save is missing its commitment.");
    }
    return promise;
  }

  private futureSlot(days: number, hour: number, minute = 0): number {
    const { world } = this.expedition;
    const now = world.getCurrentDate();
    const target = new Date(now);
    target.setUTCDate(now.getUTCDate() + days);
    target.setUTCHours(hour, minute, 0, 0);
    return world.getTime() + (target.getTime() - now.getTime()) / 1000;
  }
}
