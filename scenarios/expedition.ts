import { TIME } from "../engine/clock.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityStatus, EntityType } from "../engine/types.js";
import type { BaseEntity, LocationId } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";
import type { WorldSnapshot } from "../saves/worldstate.js";
import type { ResearchReview } from "../systems/research.js";

import { FieldCampaign } from "./field-campaign.js";
import type { FieldCampaignSnapshot } from "./field-campaign.js";

export type ExpeditionSnapshot = WorldSnapshot & { fieldCampaign?: FieldCampaignSnapshot };

const WORLD_NAME = "Saltmarsh Expedition";
const START_DATE = "2027-05-30T08:00:00Z";
export const EXPEDITION_DELIVERY_JOB_ID = "survey-office-parcel";
const JOB_ID = EXPEDITION_DELIVERY_JOB_ID;
export const TRAIL_NOTICE_TOPIC = "estuary-trail";

export const EXPEDITION_STOPS = {
  store: "General Store",
  office: "Survey Office",
  estuary: "Estuary",
  pond: "Freshwater Pond"
} as const;
const STOPS = EXPEDITION_STOPS;
const SHOP = "General Store Counter";
const REVIEWER = "Mara, field coordinator";
const COMPANION = "Turtwig";
const RATION = "Companion ration";
export const EXPEDITION_DELIVERY_DEADLINE = TIME.HOUR;
export const EXPEDITION_DELIVERY_PAYOUT = 24;
const DELIVERY_DEADLINE = EXPEDITION_DELIVERY_DEADLINE;
const DELIVERY_PAYOUT = EXPEDITION_DELIVERY_PAYOUT;

export type ExpeditionStop = keyof typeof STOPS;

export class Expedition {
  readonly playerId: string;
  readonly stops: Record<ExpeditionStop, LocationId>;
  readonly companionId: string;
  readonly rationId: string;
  readonly shopId: string;
  readonly reviewerId: string;
  readonly campaign: FieldCampaign;

  private constructor(readonly simulation: SimulationCoordinator, campaign?: FieldCampaignSnapshot) {
    const world = this.world;
    for(const module of ["human","relationships","ecology","wildlife","economy","companions","jobs","research"])
      if(!world.isModuleEnabled(module))throw new Error("Saltmarsh Expedition requires module: "+module+".");
    const player = world.getPlayer();
    if (world.getMetadata().name !== WORLD_NAME || !player) throw new Error("This save is not a Saltmarsh Expedition.");
    this.playerId = player.id;
    const entities = world.entities.getAll();
    function find(name: string, type: EntityType): string {
      const matches = entities.filter(entity => entity.name === name && entity.type === type);
      if (matches.length !== 1) throw new Error(`The expedition save needs one ${name}.`);
      return matches[0]!.id;
    }
    this.stops = {
      store: find(STOPS.store, EntityType.LOCATION),
      office: find(STOPS.office, EntityType.LOCATION),
      estuary: find(STOPS.estuary, EntityType.HABITAT),
      pond: find(STOPS.pond, EntityType.HABITAT)
    };
    this.shopId = find(SHOP, EntityType.BUSINESS);
    this.reviewerId = find(REVIEWER, EntityType.HUMAN);
    this.rationId = find(RATION, EntityType.ITEM);
    this.companionId = find(COMPANION, EntityType.POKEMON);
    this.campaign = new FieldCampaign(this, campaign);
    if (!entities.some(entity => entity.name === "Wild Wingull" && entity.type === EntityType.POKEMON)) {
      const wingull = world.entities.create({
        name: "Wild Wingull", type: EntityType.POKEMON, currentTime: world.getTime(), locationId: this.stops.estuary
      });
      world.wildlife.track(wingull.id, "wingull", [this.stops.estuary]);
    }
  }

  static start(): Expedition {
    const world = new WorldState({ name: WORLD_NAME, startDate: START_DATE, seed: "saltmarsh" });
    const create = (name: string, type: EntityType, locationId?: LocationId) =>
      world.entities.create({ name, type, locationId, currentTime: world.getTime() });
    const store = create(STOPS.store, EntityType.LOCATION);
    const office = create(STOPS.office, EntityType.LOCATION);
    const habitat = (name: string, habitatProfileId: string) =>
      world.entities.create({ name, type: EntityType.HABITAT, habitatProfileId, currentTime: world.getTime() });
    const estuary = habitat(STOPS.estuary, "estuary");
    const pond = habitat(STOPS.pond, "freshwater-pond");

    function connect(a: BaseEntity, b: BaseEntity, minutes: number): void {
      for (const [origin, destination] of [[a, b], [b, a]] as const) {
        world.routes.add({ originId: origin.id, destinationId: destination.id, durationSeconds: minutes * TIME.MINUTE });
      }
    }

    connect(store, office, 35);
    connect(store, pond, 25);
    connect(office, estuary, 55);
    connect(office, pond, 50);
    connect(pond, estuary, 45);

    const player = create("Field researcher", EntityType.HUMAN, store.id);
    world.setPlayer(player.id);
    const companion = create(COMPANION, EntityType.POKEMON, store.id);
    const shop = create(SHOP, EntityType.BUSINESS, store.id);
    const ration = create(RATION, EntityType.ITEM);
    world.economy.openWallet(player.id, 12, [{ itemId: ration.id, quantity: 1 }]);
    world.economy.registerShop(shop.id, [{ itemId: ration.id, quantity: 5, unitPrice: 8 }]);
    world.companions.register({
      handlerId: player.id, companionId: companion.id, rationId: ration.id,
      nutrition: 35, energy: 30, travelsWithHandler: true
    });

    const reviewer = create(REVIEWER, EntityType.HUMAN, office.id);
    world.humanRoutines.setProfile(reviewer.id, "reviewer");
    world.humanRoutines.scheduleDaily(reviewer.id, [
      { timeOfDay: 8 * TIME.HOUR, activity: "Open the survey office", locationId: office.id },
      { timeOfDay: 9 * TIME.HOUR + 30 * TIME.MINUTE, activity: "Check the estuary survey station", locationId: estuary.id },
      { timeOfDay: 12 * TIME.HOUR, activity: "Return to the survey office", locationId: office.id }
    ]);
    world.knowledge.scheduleObservation(reviewer.id, office.id, 65 * TIME.MINUTE, {
      topic: TRAIL_NOTICE_TOPIC,
      text: "Storm runoff is washing out the office–estuary trail. It closes at 09:25. Use the pond trail. Mara is helping displaced wildlife at the pond and expects to return to the office at noon."
    }, { recipientId: player.id, travelSeconds: 15 * TIME.MINUTE, interruptPlayer: true });
    world.humanRoutines.scheduleUrgentCare(reviewer.id, {
      dueAt: 70 * TIME.MINUTE, durationSeconds: 110 * TIME.MINUTE,
      activity: "Help displaced wildlife after the storm", locationId: pond.id
    });
    world.routes.scheduleAccessChange(office.id, estuary.id, 85 * TIME.MINUTE, false, true);
    world.routes.scheduleAccessChange(office.id, estuary.id, TIME.DAY, true, true);

    for (let count = 0; count < 3; count++) {
      const wooper = create("Wild Wooper", EntityType.POKEMON, pond.id);
      world.wildlife.track(wooper.id, "wooper", [pond.id, estuary.id]);
    }
    const krabby = create("Wild Krabby", EntityType.POKEMON, estuary.id);
    world.wildlife.track(krabby.id, "krabby", [estuary.id]);
    world.wildlife.scheduleMonthlyPopulationReview("wooper");

    return new Expedition(new SimulationCoordinator(world));
  }

  static fromSnapshot(snapshot: ExpeditionSnapshot): Expedition {
    return new Expedition(SimulationCoordinator.fromSnapshot(snapshot), snapshot.fieldCampaign);
  }

  checkpoint(): ExpeditionSnapshot {
    const fieldCampaign = this.campaign.checkpoint();
    return {
      ...this.simulation.checkpoint(),
      ...(Object.keys(fieldCampaign).length > 0 && { fieldCampaign })
    };
  }

  get world(): WorldState {
    return this.simulation.world;
  }

  get delivery() {
    return this.world.jobs.getDelivery(JOB_ID);
  }

  get deliveryOffer(): string {
    if (this.world.getTime() >= DELIVERY_DEADLINE) return "The parcel offer has closed.";
    return `Collect the parcel at the store and hand it to Mara at the office by 09:00 on May 30. Pays ${DELIVERY_PAYOUT} coins.`;
  }

  acceptDelivery() {
    return this.world.jobs.acceptDelivery(this.playerId, {
      id: JOB_ID, pickupId: this.stops.store, destinationId: this.stops.office,
      recipientId: this.reviewerId, deadline: DELIVERY_DEADLINE, payout: DELIVERY_PAYOUT
    });
  }

  deliver() {
    return this.world.jobs.completeDelivery(this.playerId, JOB_ID);
  }

  buyRations(quantity: number) {
    return this.world.economy.purchase(this.playerId, this.shopId, this.rationId, quantity);
  }

  travel(stop: ExpeditionStop) {
    return this.simulation.travelTo(this.playerId, this.stops[stop]);
  }

  survey(minutes: number, withCompanion = false) {
    return this.simulation.submitAction({
      kind: "survey", actorId: this.playerId, durationSeconds: minutes * TIME.MINUTE,
      ...(withCompanion && { trackerId: this.companionId })
    });
  }

  submitReport(question: string, hypothesis: string): ResearchReview {
    const reviewer = this.world.entities.get(this.reviewerId);
    const office = this.world.entities.get(this.stops.office);
    if (
      office?.status !== EntityStatus.ACTIVE || reviewer?.status !== EntityStatus.ACTIVE ||
      this.world.getPlayer()?.locationId !== office.id || reviewer.locationId !== office.id
    ) throw new Error("Meet Mara at the open survey office to submit your notes.");
    const citations = this.world.actions.getSurveyNotes(this.playerId).flatMap(({ actionId, intervals }) =>
      intervals.flatMap(interval => interval.status === "completed" ? [{ actionId, startedAt: interval.startedAt }] : [])
    );
    const id = `expedition-report-${this.world.research.exportSnapshot().length + 1}`;
    this.world.research.submitReport(this.playerId, { id, question, hypothesis, citations });
    return this.world.research.reviewReport(id, reviewer.id);
  }
}
