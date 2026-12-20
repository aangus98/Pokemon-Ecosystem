import {validateStartingReview} from "../engine/character-validation.js";
import type {StartingReview} from "../engine/character-validation.js";
import { validateCharacterProfile } from "../engine/character-creation.js";
import type { CharacterProfile } from "../engine/character-creation.js";
import { CausalEventSystem } from "../engine/causal-events.js";
import { PlayerRoutineBook } from "../engine/player-routines.js";
import { validateLegacyChronicle } from "../engine/legacy-chronicle.js";
import type { LegacyChronicle } from "../engine/legacy-chronicle.js";
import type { SavedRoutine } from "../engine/player-routines.js";

// ==========================================
// Pokemon Ecosystem
// Core Engine — World State
// ==========================================

import { randomUUID } from "node:crypto";

import { CompanionSystem } from "../systems/companions.js";
import type { Companion } from "../systems/companions.js";
import { EconomySystem } from "../systems/economy.js";
import { PsychologySystem } from "../systems/psychology.js";
import { TierSystem } from "../systems/tiers.js";
import type { TierSnapshot } from "../systems/tiers.js";
import { AgencySystem } from "../systems/agency.js";
import type { AgencySnapshot } from "../systems/agency.js";
import { SocialSystem } from "../systems/social.js";
import type { SocialSnapshot } from "../systems/social.js";
import { CognitionSystem } from "../systems/cognition.js";
import type { CognitionSnapshot } from "../systems/cognition.js";
import { ContinuitySystem } from "../systems/continuity.js";
import type { ContinuitySnapshot } from "../systems/continuity.js";
import { BiologySystem } from "../systems/biology.js";
import type { BiologySnapshot } from "../systems/biology.js";
import { PhysiologySystem } from "../systems/physiology.js";
import type { PhysiologySnapshot } from "../systems/physiology.js";
import { EvolutionSystem } from "../systems/evolution.js";
import type { EvolutionSnapshot } from "../systems/evolution.js";
import { PopulationsSystem } from "../systems/populations.js";
import type { PopulationsSnapshot } from "../systems/populations.js";
import { WelfareSystem } from "../systems/welfare.js";
import type { WelfareSnapshot } from "../systems/welfare.js";
import { TacticsSystem } from "../systems/tactics.js";
import type { TacticsSnapshot } from "../systems/tactics.js";
import { MedicineSystem } from "../systems/medicine.js";
import type { MedicineSnapshot } from "../systems/medicine.js";
import { CompetitionSystem } from "../systems/competition.js";
import type { CompetitionSnapshot } from "../systems/competition.js";
import { EducationSystem } from "../systems/education.js";
import type { EducationSnapshot } from "../systems/education.js";
import { CareersSystem } from "../systems/careers.js";
import type { CareersSnapshot } from "../systems/careers.js";
import { ScienceSystem } from "../systems/science.js";
import type { ScienceSnapshot } from "../systems/science.js";
import { InstitutionsSystem } from "../systems/institutions.js";
import type { InstitutionsSnapshot } from "../systems/institutions.js";
import { DisseminationSystem } from "../systems/dissemination.js";
import type { DisseminationSnapshot } from "../systems/dissemination.js";
import { OrganizationsSystem } from "../systems/organizations.js";
import type { OrganizationsSnapshot } from "../systems/organizations.js";
import { AccountingSystem } from "../systems/accounting.js";
import type { AccountingSnapshot } from "../systems/accounting.js";
import { MarketsSystem } from "../systems/markets.js";
import type { MarketsSnapshot } from "../systems/markets.js";
import { FinanceSystem } from "../systems/finance.js";
import type { FinanceSnapshot } from "../systems/finance.js";
import { GovernanceSystem } from "../systems/governance.js";
import type { GovernanceSnapshot } from "../systems/governance.js";
import { RegionsSystem } from "../systems/regions.js";
import type { RegionsSnapshot } from "../systems/regions.js";
import { FamiliesSystem } from "../systems/families.js";
import type { FamiliesSnapshot } from "../systems/families.js";
import { InheritanceSystem } from "../systems/inheritance.js";
import type { InheritanceSnapshot } from "../systems/inheritance.js";
import { DevelopmentSystem } from "../systems/development.js";
import type { DevelopmentSnapshot } from "../systems/development.js";
import { TimekeepingSystem } from "../systems/timekeeping.js";
import type { TimekeepingSnapshot } from "../systems/timekeeping.js";
import type { MindSnapshot } from "../systems/psychology.js";
import type { EconomySnapshot } from "../systems/economy.js";
import { EcologySystem } from "../systems/ecology.js";
import { HumanRoutines } from "../systems/human.js";
import { JobSystem } from "../systems/jobs.js";
import type { DeliveryJob, DeliveryOffer } from "../systems/jobs.js";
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
import { createModuleManifest,resolveModules } from "../engine/modules.js";
import type { ModuleManifest,ModulePlan,OptionalModuleId } from "../engine/modules.js";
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
  modules?: ModuleManifest;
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
  playerRoutines?: SavedRoutine[];
  characterProfile?: CharacterProfile;
  startingReview?: StartingReview;
  /** Fixed at legacy import; never changes afterwards. */
  legacyChronicle?: LegacyChronicle;
  random: RandomSnapshot;
  events: EventSnapshot;
  actions?: ActionSnapshot;
  relationships?: RelationshipSnapshot;
  routes?: TravelRoute[];
  economy?: EconomySnapshot;
  deliveries?: DeliveryJob[];
  deliveryOffers?: DeliveryOffer[];
  companions?: Companion[];
  researchReports?: SavedResearchReport[];
  minds?: MindSnapshot[];
  tiers?: TierSnapshot;
  agency?: AgencySnapshot;
  social?: SocialSnapshot;
  cognition?: CognitionSnapshot;
  continuity?: ContinuitySnapshot;
  biology?: BiologySnapshot;
  physiology?: PhysiologySnapshot;
  evolution?: EvolutionSnapshot;
  populations?: PopulationsSnapshot;
  welfare?: WelfareSnapshot;
  tactics?: TacticsSnapshot;
  medicine?: MedicineSnapshot;
  competition?: CompetitionSnapshot;
  education?: EducationSnapshot;
  careers?: CareersSnapshot;
  science?: ScienceSnapshot;
  institutions?: InstitutionsSnapshot;
  dissemination?: DisseminationSnapshot;
  organizations?: OrganizationsSnapshot;
  accounting?: AccountingSnapshot;
  markets?: MarketsSnapshot;
  finance?: FinanceSnapshot;
  governance?: GovernanceSnapshot;
  regions?: RegionsSnapshot;
  families?: FamiliesSnapshot;
  inheritance?: InheritanceSnapshot;
  development?: DevelopmentSnapshot;
  timekeeping?: TimekeepingSnapshot;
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

interface ModuleInstances {
  human:HumanRoutines;
  relationships:RelationshipSystem;
  ecology:EcologySystem;
  wildlife:WildlifeSystem;
  economy:EconomySystem;
  companions:CompanionSystem;
  jobs:JobSystem;
  research:ResearchSystem;
  psychology:PsychologySystem;
  tiers:TierSystem;
  agency:AgencySystem;
  social:SocialSystem;
  cognition:CognitionSystem;
  continuity:ContinuitySystem;
  biology:BiologySystem;
  physiology:PhysiologySystem;
  evolution:EvolutionSystem;
  populations:PopulationsSystem;
  welfare:WelfareSystem;
  tactics:TacticsSystem;
  medicine:MedicineSystem;
  competition:CompetitionSystem;
  education:EducationSystem;
  careers:CareersSystem;
  science:ScienceSystem;
  institutions:InstitutionsSystem;
  dissemination:DisseminationSystem;
  organizations:OrganizationsSystem;
  accounting:AccountingSystem;
  markets:MarketsSystem;
  finance:FinanceSystem;
  governance:GovernanceSystem;
  regions:RegionsSystem;
  families:FamiliesSystem;
  inheritance:InheritanceSystem;
  development:DevelopmentSystem;
  timekeeping:TimekeepingSystem;
}
export class WorldState {

  private metadata: WorldMetadata;

  private configuration: WorldConfiguration;

  private clock: WorldClockState;

  private playerId: EntityId | null = null;
  private canonRegistry?: CanonSnapshot;
  readonly playerRoutines=new PlayerRoutineBook();
  private characterProfile?:CharacterProfile;
  private startingReview?:StartingReview;
  private legacyChronicle?:LegacyChronicle;
  getLegacyChronicle():LegacyChronicle|undefined{return this.legacyChronicle===undefined?undefined:structuredClone(this.legacyChronicle);}
  /** Only use while building an imported world. The chronicle is history and never changes in play. */
  setLegacyChronicle(chronicle:LegacyChronicle):void{
    if(this.legacyChronicle!==undefined)throw new Error("The legacy chronicle is already established.");
    this.legacyChronicle=validateLegacyChronicle(chronicle,id=>this.entities.has(id));
  }
  getStartingReview():StartingReview|undefined{return this.startingReview===undefined?undefined:structuredClone(this.startingReview);}
  setStartingReview(review:StartingReview):void{
    if(this.startingReview!==undefined)throw new Error("Starting review already established.");
    this.startingReview=validateStartingReview(review,this);
  }
  getCharacterProfile():CharacterProfile|undefined{return this.characterProfile===undefined?undefined:structuredClone(this.characterProfile);}
  /** Only use while initializing a new world. A campaign cannot rewrite its origin through normal gameplay. */
  setCharacterProfile(profile:CharacterProfile):void{
    if(this.characterProfile!==undefined)throw new Error("Player character origin is already established.");
    this.characterProfile=validateCharacterProfile(profile,this);
  }

  public readonly entities: EntityRegistry;
  public readonly routes: RouteNetwork;

  public readonly random: RandomEngine;
  public readonly events: EventEngine;
  public readonly actions: ActionEngine;
  public readonly knowledge: KnowledgeSystem;
  public readonly causalEvents: CausalEventSystem;
  readonly #modulePlan:ModulePlan;
  readonly #instances:Partial<ModuleInstances>={};
  #live=true;
  getModuleManifest():ModuleManifest{return this.#modulePlan.manifest();}
  isModuleEnabled(id:string):boolean{return this.#modulePlan.enabled(id);}
  assertEventModule(type:string):void{this.#modulePlan.assertEvent(type);}
  optionalModule<K extends OptionalModuleId>(id:K):ModuleInstances[K]|undefined{return this.#instances[id];}
  private requireModule<K extends OptionalModuleId>(id:K):ModuleInstances[K]{
    this.#modulePlan.require(id);
    const instance=this.optionalModule(id);
    if(!instance)throw new Error("Module has not been initialized: "+id+".");
    return instance;
  }
  get humanRoutines():HumanRoutines{return this.requireModule("human");}
  get relationships():RelationshipSystem{return this.requireModule("relationships");}
  get ecology():EcologySystem{return this.requireModule("ecology");}
  get wildlife():WildlifeSystem{return this.requireModule("wildlife");}
  get economy():EconomySystem{return this.requireModule("economy");}
  get companions():CompanionSystem{return this.requireModule("companions");}
  get jobs():JobSystem{return this.requireModule("jobs");}
  get research():ResearchSystem{return this.requireModule("research");}
  get psychology():PsychologySystem{return this.requireModule("psychology");}
  get tiers():TierSystem{return this.requireModule("tiers");}
  get agency():AgencySystem{return this.requireModule("agency");}
  get social():SocialSystem{return this.requireModule("social");}
  get cognition():CognitionSystem{return this.requireModule("cognition");}
  get continuity():ContinuitySystem{return this.requireModule("continuity");}
  get biology():BiologySystem{return this.requireModule("biology");}
  get physiology():PhysiologySystem{return this.requireModule("physiology");}
  get evolution():EvolutionSystem{return this.requireModule("evolution");}
  get populations():PopulationsSystem{return this.requireModule("populations");}
  get welfare():WelfareSystem{return this.requireModule("welfare");}
  get tactics():TacticsSystem{return this.requireModule("tactics");}
  get medicine():MedicineSystem{return this.requireModule("medicine");}
  get competition():CompetitionSystem{return this.requireModule("competition");}
  get education():EducationSystem{return this.requireModule("education");}
  get careers():CareersSystem{return this.requireModule("careers");}
  get science():ScienceSystem{return this.requireModule("science");}
  get institutions():InstitutionsSystem{return this.requireModule("institutions");}
  get dissemination():DisseminationSystem{return this.requireModule("dissemination");}
  get organizations():OrganizationsSystem{return this.requireModule("organizations");}
  get accounting():AccountingSystem{return this.requireModule("accounting");}
  get markets():MarketsSystem{return this.requireModule("markets");}
  get finance():FinanceSystem{return this.requireModule("finance");}
  get governance():GovernanceSystem{return this.requireModule("governance");}
  get regions():RegionsSystem{return this.requireModule("regions");}
  get families():FamiliesSystem{return this.requireModule("families");}
  get inheritance():InheritanceSystem{return this.requireModule("inheritance");}
  get development():DevelopmentSystem{return this.requireModule("development");}
  get timekeeping():TimekeepingSystem{return this.requireModule("timekeeping");}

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

    this.#modulePlan=resolveModules(this.configuration.modules===undefined?createModuleManifest():this.configuration.modules);
    this.configuration.modules=this.#modulePlan.manifest();

    this.clock = {
      startDate: startDate.toISOString(),
      currentTime: 0
    };

    this.entities = new EntityRegistry(() => this.metadata.worldId);
    this.random = options.randomSnapshot
      ? RandomEngine.fromSnapshot(options.randomSnapshot)
      : new RandomEngine(options.seed);
    this.events = new EventEngine(this, options.eventSnapshot);
    this.routes = new RouteNetwork(this);
    this.knowledge = new KnowledgeSystem(this);
    this.causalEvents = new CausalEventSystem(this);
    // Core action infrastructure has optional hooks, installed below in
    // dependency order. Existing typed system accessors remain fail-closed.
    const factories:{[K in OptionalModuleId]:()=>ModuleInstances[K]}={
      human:()=>new HumanRoutines(this),
      relationships:()=>new RelationshipSystem(this,options.relationshipSnapshot),
      ecology:()=>new EcologySystem(this),
      wildlife:()=>new WildlifeSystem(this),
      economy:()=>new EconomySystem(this),
      companions:()=>new CompanionSystem(this),
      jobs:()=>new JobSystem(this),
      research:()=>new ResearchSystem(this),
      psychology:()=>new PsychologySystem(this),
      tiers:()=>new TierSystem(this),
      agency:()=>new AgencySystem(this),
      social:()=>new SocialSystem(this),
      cognition:()=>new CognitionSystem(this),
      continuity:()=>new ContinuitySystem(this),
      biology:()=>new BiologySystem(this),
      physiology:()=>new PhysiologySystem(this),
      evolution:()=>new EvolutionSystem(this),
      populations:()=>new PopulationsSystem(this),
      welfare:()=>new WelfareSystem(this),
      tactics:()=>new TacticsSystem(this),
      medicine:()=>new MedicineSystem(this),
      competition:()=>new CompetitionSystem(this),
      education:()=>new EducationSystem(this),
      careers:()=>new CareersSystem(this),
      science:()=>new ScienceSystem(this),
      institutions:()=>new InstitutionsSystem(this),
      dissemination:()=>new DisseminationSystem(this),
      organizations:()=>new OrganizationsSystem(this),
      accounting:()=>new AccountingSystem(this),
      markets:()=>new MarketsSystem(this),
      finance:()=>new FinanceSystem(this),
      governance:()=>new GovernanceSystem(this),
      regions:()=>new RegionsSystem(this),
      families:()=>new FamiliesSystem(this),
      inheritance:()=>new InheritanceSystem(this),
      development:()=>new DevelopmentSystem(this),
      timekeeping:()=>new TimekeepingSystem(this)
    };
    if(options.relationshipSnapshot!==undefined)this.#modulePlan.require("relationships");
    const install=<K extends OptionalModuleId>(id:K)=>{this.#instances[id]=factories[id]();};
    // All optional constructor hooks register handlers only; actions are
    // created first, since jobs/economy/research use this core service.
    this.actions=new ActionEngine(this,options.actionSnapshot);
    for(const id of this.#modulePlan.order())if(Object.hasOwn(factories,id))install(id as OptionalModuleId);
    // Detail is reassessed at the moment someone appears, moves or changes status, never while a save is being restored.
    this.entities.observe((id,time)=>{if(this.#live)this.#instances.tiers?.noteChange(id,time);});
    this.assertActionModules(options.actionSnapshot);

  }

  private assertActionModules(snapshot?:ActionSnapshot):void{
    if(!snapshot)return;
    for(const action of [...snapshot.history.map(r=>r.action),...(snapshot.pending?[snapshot.pending]:[])]){
      if(action.request.kind==="care")this.#modulePlan.require("companions");
      if(action.request.kind==="survey"){
        this.#modulePlan.require("wildlife");
        if(action.request.trackerId)this.#modulePlan.require("companions");
      }
    }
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
    if(this.#live)this.#instances.tiers?.reassess();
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
    const economy = this.optionalModule("economy")?.exportSnapshot();
    const deliveries = this.optionalModule("jobs")?.exportSnapshot();
    const deliveryOffers = this.optionalModule("jobs")?.exportOffers();
    const companions = this.optionalModule("companions")?.exportSnapshot();
    const researchReports = this.optionalModule("research")?.exportSnapshot();
    const minds = this.optionalModule("psychology")?.exportSnapshot();
    const tiers = this.optionalModule("tiers")?.exportSnapshot();
    const agencySystem = this.optionalModule("agency");
    const socialSystem = this.optionalModule("social");
    const cognitionSystem = this.optionalModule("cognition");
    const continuitySystem = this.optionalModule("continuity");
    const biologySystem = this.optionalModule("biology");
    const physiologySystem = this.optionalModule("physiology");
    const evolutionSystem = this.optionalModule("evolution");
    const populationsSystem = this.optionalModule("populations");
    const welfareSystem = this.optionalModule("welfare");
    const tacticsSystem = this.optionalModule("tactics");
    const medicineSystem = this.optionalModule("medicine");
    const competitionSystem = this.optionalModule("competition");
    const educationSystem = this.optionalModule("education");
    const careersSystem = this.optionalModule("careers");
    const scienceSystem = this.optionalModule("science");
    const institutionsSystem = this.optionalModule("institutions");
    const disseminationSystem = this.optionalModule("dissemination");
    const organizationsSystem = this.optionalModule("organizations");
    const accountingSystem = this.optionalModule("accounting");
    const marketsSystem = this.optionalModule("markets");
    const financeSystem = this.optionalModule("finance");
    const governanceSystem = this.optionalModule("governance");
    const regionsSystem = this.optionalModule("regions");
    const familiesSystem = this.optionalModule("families");
    const inheritanceSystem = this.optionalModule("inheritance");
    const developmentSystem = this.optionalModule("development");
    const timekeepingSystem = this.optionalModule("timekeeping");

    return {
      metadata: structuredClone(this.metadata),

      configuration:
        structuredClone(this.configuration),

      clock: structuredClone(this.clock),

      playerId: this.playerId,

      entities,
      ...(this.playerRoutines.list().length>0&&{playerRoutines:this.playerRoutines.list()}),
      ...(this.characterProfile!==undefined&&{characterProfile:structuredClone(this.characterProfile)}),
      ...(this.startingReview!==undefined&&{startingReview:structuredClone(this.startingReview)}),
      ...(this.legacyChronicle!==undefined&&{legacyChronicle:structuredClone(this.legacyChronicle)}),
      ...(this.canonRegistry!==undefined&&{canonRegistry:structuredClone(this.canonRegistry)}),
      ...(routes.length > 0 ? { routes } : {}),
      ...(economy&&(economy.wallets.length || economy.shops.length) ? { economy } : {}),
      ...(deliveries&&deliveries.length > 0 ? { deliveries } : {}),
      ...(deliveryOffers&&deliveryOffers.length > 0 ? { deliveryOffers } : {}),
      ...(companions&&companions.length > 0 ? { companions } : {}),
      ...(researchReports&&researchReports.length > 0 ? { researchReports } : {}),
      ...(minds&&minds.length > 0 ? { minds } : {}),
      ...(tiers&&(tiers.responsibilities.length||tiers.matters.length||tiers.pins.length||tiers.transitions.length) ? { tiers } : {}),
      ...(agencySystem&&!agencySystem.isEmpty() ? { agency: agencySystem.exportSnapshot() } : {}),
      ...(socialSystem&&!socialSystem.isEmpty() ? { social: socialSystem.exportSnapshot() } : {}),
      ...(cognitionSystem&&!cognitionSystem.isEmpty() ? { cognition: cognitionSystem.exportSnapshot() } : {}),
      ...(continuitySystem&&!continuitySystem.isEmpty() ? { continuity: continuitySystem.exportSnapshot() } : {}),
      ...(biologySystem&&!biologySystem.isEmpty() ? { biology: biologySystem.exportSnapshot() } : {}),
      ...(physiologySystem&&!physiologySystem.isEmpty() ? { physiology: physiologySystem.exportSnapshot() } : {}),
      ...(evolutionSystem&&!evolutionSystem.isEmpty() ? { evolution: evolutionSystem.exportSnapshot() } : {}),
      ...(populationsSystem&&!populationsSystem.isEmpty() ? { populations: populationsSystem.exportSnapshot() } : {}),
      ...(welfareSystem&&!welfareSystem.isEmpty() ? { welfare: welfareSystem.exportSnapshot() } : {}),
      ...(tacticsSystem&&!tacticsSystem.isEmpty() ? { tactics: tacticsSystem.exportSnapshot() } : {}),
      ...(medicineSystem&&!medicineSystem.isEmpty() ? { medicine: medicineSystem.exportSnapshot() } : {}),
      ...(competitionSystem&&!competitionSystem.isEmpty() ? { competition: competitionSystem.exportSnapshot() } : {}),
      ...(educationSystem&&!educationSystem.isEmpty() ? { education: educationSystem.exportSnapshot() } : {}),
      ...(careersSystem&&!careersSystem.isEmpty() ? { careers: careersSystem.exportSnapshot() } : {}),
      ...(scienceSystem&&!scienceSystem.isEmpty() ? { science: scienceSystem.exportSnapshot() } : {}),
      ...(institutionsSystem&&!institutionsSystem.isEmpty() ? { institutions: institutionsSystem.exportSnapshot() } : {}),
      ...(disseminationSystem&&!disseminationSystem.isEmpty() ? { dissemination: disseminationSystem.exportSnapshot() } : {}),
      ...(organizationsSystem&&!organizationsSystem.isEmpty() ? { organizations: organizationsSystem.exportSnapshot() } : {}),
      ...(accountingSystem&&!accountingSystem.isEmpty() ? { accounting: accountingSystem.exportSnapshot() } : {}),
      ...(marketsSystem&&!marketsSystem.isEmpty() ? { markets: marketsSystem.exportSnapshot() } : {}),
      ...(financeSystem&&!financeSystem.isEmpty() ? { finance: financeSystem.exportSnapshot() } : {}),
      ...(governanceSystem&&!governanceSystem.isEmpty() ? { governance: governanceSystem.exportSnapshot() } : {}),
      ...(regionsSystem&&!regionsSystem.isEmpty() ? { regions: regionsSystem.exportSnapshot() } : {}),
      ...(familiesSystem&&!familiesSystem.isEmpty() ? { families: familiesSystem.exportSnapshot() } : {}),
      ...(inheritanceSystem&&!inheritanceSystem.isEmpty() ? { inheritance: inheritanceSystem.exportSnapshot() } : {}),
      ...(developmentSystem&&!developmentSystem.isEmpty() ? { development: developmentSystem.exportSnapshot() } : {}),
      ...(timekeepingSystem&&!timekeepingSystem.isEmpty() ? { timekeeping: timekeepingSystem.exportSnapshot() } : {}),

      random: this.random.exportSnapshot(),
      events: this.events.exportSnapshot(),
      actions: this.actions.exportSnapshot(),
      ...(this.isModuleEnabled("relationships")&&{relationships:this.relationships.exportSnapshot()})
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

      configuration: {...snapshot.configuration,modules:resolveModules(snapshot.configuration?.modules).manifest()},

      randomSnapshot: snapshot.random,
      eventSnapshot: snapshot.events,
      actionSnapshot: snapshot.actions,
      relationshipSnapshot: snapshot.relationships
    });
    world.#live=false;

    world.metadata = structuredClone(
      snapshot.metadata
    );
    // The effective historical plan is pinned above; retain the exact legacy
    // schema representation instead of upgrading it during an ordinary load.
    if(snapshot.configuration?.modules===undefined)delete world.configuration.modules;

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
    if (snapshot.deliveryOffers !== undefined) world.jobs.restoreOffers(snapshot.deliveryOffers);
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

    if(snapshot.playerRoutines!==undefined)world.playerRoutines.restore(snapshot.playerRoutines,world);
    if(snapshot.characterProfile!==undefined)world.setCharacterProfile(snapshot.characterProfile);
    if(snapshot.startingReview!==undefined)world.setStartingReview(snapshot.startingReview);
    if(snapshot.legacyChronicle!==undefined)world.setLegacyChronicle(snapshot.legacyChronicle);
    if(snapshot.minds!==undefined)world.psychology.restore(snapshot.minds);
    if(snapshot.tiers!==undefined)world.tiers.restore(snapshot.tiers);
    if(snapshot.agency!==undefined)world.agency.restore(snapshot.agency);
    if(snapshot.social!==undefined)world.social.restore(snapshot.social);
    if(snapshot.cognition!==undefined)world.cognition.restore(snapshot.cognition);
    if(snapshot.continuity!==undefined)world.continuity.restore(snapshot.continuity);
    if(snapshot.biology!==undefined)world.biology.restore(snapshot.biology);
    if(snapshot.physiology!==undefined)world.physiology.restore(snapshot.physiology);
    if(snapshot.evolution!==undefined)world.evolution.restore(snapshot.evolution);
    if(snapshot.populations!==undefined)world.populations.restore(snapshot.populations);
    if(snapshot.welfare!==undefined)world.welfare.restore(snapshot.welfare);
    if(snapshot.tactics!==undefined)world.tactics.restore(snapshot.tactics);
    if(snapshot.medicine!==undefined)world.medicine.restore(snapshot.medicine);
    if(snapshot.competition!==undefined)world.competition.restore(snapshot.competition);
    if(snapshot.education!==undefined)world.education.restore(snapshot.education);
    if(snapshot.careers!==undefined)world.careers.restore(snapshot.careers);
    if(snapshot.science!==undefined)world.science.restore(snapshot.science);
    if(snapshot.institutions!==undefined)world.institutions.restore(snapshot.institutions);
    if(snapshot.dissemination!==undefined)world.dissemination.restore(snapshot.dissemination);
    if(snapshot.organizations!==undefined)world.organizations.restore(snapshot.organizations);
    if(snapshot.accounting!==undefined)world.accounting.restore(snapshot.accounting);
    if(snapshot.markets!==undefined)world.markets.restore(snapshot.markets);
    if(snapshot.finance!==undefined)world.finance.restore(snapshot.finance);
    if(snapshot.governance!==undefined)world.governance.restore(snapshot.governance);
    if(snapshot.regions!==undefined)world.regions.restore(snapshot.regions);
    if(snapshot.families!==undefined)world.families.restore(snapshot.families);
    if(snapshot.inheritance!==undefined)world.inheritance.restore(snapshot.inheritance);
    if(snapshot.development!==undefined)world.development.restore(snapshot.development);
    if(snapshot.timekeeping!==undefined)world.timekeeping.restore(snapshot.timekeeping);
    world.#live=true;
    return world;
  }
}

