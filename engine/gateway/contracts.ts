import type { RoutineDefinition } from "../player-routines.js";
import type { Checkpoint, HistoryDraft, SnapshotEnvelope, SourceDraft, TimelineRef } from "../../saves/persistence/contracts.js";

export const GATEWAY_VERSION = 1 as const;
export type GatewayVersion = typeof GATEWAY_VERSION;

/** Intent only. Travel/care duration, feasibility, checks and effects are engine-owned.
 * Wait and survey duration are requested player choices, not an assertion of elapsed time.
 */
import type {TransportMode} from "../routes.js";
export type PlayerIntent =
  | { readonly kind:"set_routine"; readonly routine:RoutineDefinition }
  | { readonly kind:"remove_routine"; readonly routineId:string }
  | { readonly kind:"advance_routine"; readonly routineId:string; readonly requestedSeconds:number }
  | { readonly kind:"travel"; readonly destinationId:string }
  | { readonly kind:"travel_transport"; readonly destinationId:string; readonly mode:TransportMode }
  | { readonly kind:"wait"; readonly requestedSeconds:number }
  /** Wait by the calendar (II.10.4): a month from 31 January ends on the last day of February. */
  | { readonly kind:"advance_time"; readonly unit:"minute"|"hour"|"day"|"week"|"month"|"year"; readonly count:number }
  | { readonly kind:"survey"; readonly requestedMinutes:number; readonly trackerId?:string; readonly station?:"blind" }
  | { readonly kind:"care"; readonly companionId:string; readonly task:"feed"|"rest" }
  | { readonly kind:"accept_job"; readonly jobId:string }
  | { readonly kind:"complete_job"; readonly jobId:string }
  | { readonly kind:"submit_research"; readonly question:string; readonly hypothesis:string }
  /** Spend time studying or practising a skill (III.2.1). Time passes as a wait;
   * the engine credits only the time actually spent. */
  | { readonly kind:"learn"; readonly skillId:string; readonly method:"study"|"practice"; readonly requestedMinutes:number }
  /** Buy from a shop the player is standing in, at its posted price (III.2.2). */
  | { readonly kind:"buy"; readonly shopId:string; readonly itemId:string; readonly quantity:number }
  | { readonly kind:"resume_action"; readonly actionId:string }
  | { readonly kind:"cancel_action"; readonly actionId:string }
  | { readonly kind:"acknowledge_event"; readonly eventId:string }
  /** Verbatim player declaration and proposed NPC utterance, not a state patch. */
  | { readonly kind:"dialogue"; readonly npcId:string; readonly playerWords:string; readonly npcWords:string }
  /** A bounded new local identity; not a correction, route, shop or character build. */
  | { readonly kind:"create_entity"; readonly entityType:"human"|"location"|"business"; readonly name:string; readonly locationId:string };

interface GatewayScope extends TimelineRef {
  readonly version: GatewayVersion;
}
export type ContextQuery =
  | { readonly kind:"status" }
  | { readonly kind:"choices" }
  | { readonly kind:"known_entity"; readonly entityId:string }
  | { readonly kind:"knowledge"; readonly topic?:string; readonly limit?:number; readonly after?:string }
  | { readonly kind:"known_history"; readonly topic?:string; readonly limit?:number; readonly after?:string }
  /** A personal dashboard (II.11.2), projected from what the player knows. */
  | { readonly kind:"dashboard"; readonly section:DashboardSection };

export const DASHBOARD_SECTIONS=["map","character","companions","journal","family","finance","timeline"] as const;
export type DashboardSection=typeof DASHBOARD_SECTIONS[number];
/** A labelled value; subjectId links to a known entity. */
export interface DashboardEntry { readonly label:string; readonly value:string; readonly subjectId?:string }
export interface DashboardTable {
  readonly title:string;
  readonly columns:readonly string[];
  readonly rows:readonly { readonly cells:readonly string[]; readonly subjectId?:string }[];
}
/** A place the player knows: visited, present, signposted or named in their records. */
export interface MapPlace {
  readonly id:string; readonly name:string; readonly kind:string;
  /** Containing place, only when the player knows it too. */
  readonly parentId:string|null;
  readonly here:boolean; readonly visited:boolean;
}
/** A route the player has seen signposted from a place they have been. */
export interface MapLink { readonly from:string; readonly to:string; readonly minutes:number; readonly mode?:string; readonly fare?:number; readonly closed?:boolean }
export interface FamilyMember {
  readonly id:string; readonly name:string;
  /** What this person is to the player: "parent", "half-sibling", "partner", … */
  readonly relation:string;
  /** Generations from the player: -1 parents, 0 the player's own, +1 children. */
  readonly generation:number;
  readonly born:string|null; readonly died:string|null;
  readonly parentIds:readonly string[];
}
export interface TimelineItem { readonly at:number; readonly date:string; readonly kind:string; readonly text:string; readonly subjectId?:string }
export interface Dashboard {
  readonly section:DashboardSection;
  readonly title:string;
  readonly summary:readonly DashboardEntry[];
  readonly tables:readonly DashboardTable[];
  readonly map?:{ readonly places:readonly MapPlace[]; readonly links:readonly MapLink[] };
  readonly family?:readonly FamilyMember[];
  readonly timeline?:readonly TimelineItem[];
}

export interface GatewayQuery extends GatewayScope {
  readonly kind:"query";
  readonly requestId:string;
  readonly query:ContextQuery;
}
export interface GatewayProposal extends GatewayScope {
  readonly kind:"propose";
  readonly proposalId:string;
  readonly expectedRevision:number;
  readonly intent:PlayerIntent;
}
export interface GatewayExecute extends GatewayScope {
  readonly kind:"execute";
  readonly commandId:string;
  readonly proposalId:string;
  readonly expectedRevision:number;
}
/** Bounded focus hints only. The model cannot choose an actor or reasoning budget. */
export interface ContextAssemblyRequest extends GatewayScope {
  readonly kind:"assemble";
  readonly requestId:string;
  readonly expectedRevision:number;
  readonly intent?:PlayerIntent;
  readonly entityIds?:readonly string[];
  readonly topics?:readonly string[];
}
export type GatewayRequest = GatewayQuery|GatewayProposal|GatewayExecute|ContextAssemblyRequest;

export interface GatewayFailure {
  readonly status:"rejected";
  readonly code:"malformed"|"scope_mismatch"|"revision_conflict"|"approval_required"|"approval_mismatch"|
    "proposal_mismatch"|"player_unavailable"|"infeasible"|"unsupported"|"not_found"|"command_conflict"|"storage_failure";
  /** Safe, player-visible text. Never a raw exception, snapshot or SQL payload. */
  readonly message:string;
}

/** Server-side record of an actual player choice. Never accepted from an AI request. */
export interface PlayerApproval extends TimelineRef {
  readonly proposalId:string;
  readonly expectedRevision:number;
  readonly playerId:string;
  readonly intent:PlayerIntent;
}
export interface TrustedPlayerContext extends TimelineRef {
  readonly currentRevision:number;
  readonly playerId:string;
  readonly playerAvailable:boolean;
  readonly approval?:PlayerApproval;
}

/** An approved intention is not yet a feasible or executed action. */
export interface AuthorizedIntent extends TimelineRef {
  readonly commandId:string;
  readonly proposalId:string;
  readonly expectedRevision:number;
  readonly playerId:string;
  readonly intent:PlayerIntent;
}
export type GatewayValidation = GatewayFailure | {
  readonly status:"approved_for_engine_validation";
  readonly authorized:AuthorizedIntent;
};

export interface VisibleFact {
  readonly text:string;
  readonly factId?:string;
  readonly topic?:string;
  readonly subjectId?:string;
  readonly learnedAt?:number;
  /** Player-visible provenance label; never raw database/source content. */
  readonly provenance?:string;
}
export interface ReasoningPlan {
  readonly policyVersion:1;
  readonly mode:"engine_only"|"creative"|"interpretive";
  readonly reason:string;
  readonly maxModelCalls:number;
  readonly maxFacts:number;
  readonly maxContextBytes:number;
}
/** Trusted provenance of the bounded context used to prepare a proposal. */
export interface ProposalOrigin {
  readonly contextDigest:string;
  readonly plan:ReasoningPlan;
}
export interface AssembledPlayerContext extends TimelineRef {
  readonly status:"available";
  readonly revision:number;
  readonly playerId:string;
  readonly inWorldTime:number;
  readonly plan:ReasoningPlan;
  readonly facts:readonly VisibleFact[];
  /** Omitted player-visible facts only; never count hidden records. */
  readonly omitted:number;
  readonly contextDigest:string;
}
export type ContextAssemblyResult=GatewayFailure|AssembledPlayerContext;
/** Visible candidate, not feasibility, approval or a promised outcome. */
export interface PlayerChoice {
  readonly label:string;
  readonly intent:PlayerIntent;
}
export interface PlayerView {
  readonly playerId:string;
  readonly inWorldTime:number;
  readonly facts:readonly VisibleFact[];
  readonly continuation?:string;
  readonly choices?:readonly PlayerChoice[];
  readonly dashboard?:Dashboard;
}
export type GatewayQueryResult = GatewayFailure | {
  readonly status:"available";
  readonly revision:number;
  readonly view:PlayerView;
};

/**
 * Public result projection. It intentionally omits raw checkpoints, RNG state,
 * hidden checks, NPC schedules, and unfiltered event/history objects.
 * This result is generated by trusted adapters, never accepted from the model.
 */
export interface PublicOutcome {
  readonly status:"succeeded"|"failed"|"blocked"|"interrupted"|"cancelled";
  readonly elapsedSeconds:number;
  readonly facts:readonly VisibleFact[];
  readonly pendingDecision?: {readonly id:string;readonly description:string};
}
export type GatewayExecutionResult = GatewayFailure | {
  readonly status:"committed"|"already_committed";
  readonly commandId:string;
  readonly revision:number;
  readonly outcome:PublicOutcome;
};

/** Interface for the trusted service. Implementations belong to subsequent milestones. */
export interface GatewayService {
  assemble(request:ContextAssemblyRequest,context:TrustedPlayerContext):Promise<ContextAssemblyResult>;
  query(request:GatewayQuery, context:TrustedPlayerContext):Promise<GatewayQueryResult>;
  validate(request:GatewayExecute, proposal:GatewayProposal, context:TrustedPlayerContext):GatewayValidation;
  execute(request:GatewayExecute, context:TrustedPlayerContext):Promise<GatewayExecutionResult>;
}

/** Internal engine adapter boundary; never serialize this result to the AI.
 * Feasibility is evaluated against the same revision, then resolved on detached
 * simulation state. Only successful database commits may publish a public outcome.
 */
export type EngineFeasibility = GatewayFailure | { readonly status:"feasible" };
export type EngineResolution = GatewayFailure | {
  readonly status:"resolved";
  readonly snapshot:SnapshotEnvelope;
  readonly history:readonly HistoryDraft[];
  readonly sources:readonly SourceDraft[];
  readonly outcome:PublicOutcome;
};
export interface TrustedEngineAdapter {
  validate(intent:AuthorizedIntent, checkpoint:Checkpoint):EngineFeasibility;
  resolve(intent:AuthorizedIntent, checkpoint:Checkpoint):EngineResolution;
}
