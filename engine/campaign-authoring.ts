/** Phase II.5.6 — operator authoring for a running campaign.
 *
 * A reconstructed campaign holds only what its sources establish. Playing on
 * needs some world the sources never described: how two places connect, and
 * what work is on offer. An operator adds those here, explicitly. Each batch is
 * one committed revision with its own source record, so authored world is never
 * confused with legacy history. Nothing here changes the past, the player, or
 * the legacy chronicle. */
import { createHash } from "node:crypto";
import type { CampaignRepository, TimelineRef } from "../saves/persistence/contracts.js";
import { inspectSnapshot } from "../saves/persistence/contracts.js";
import type { WorldSnapshot } from "../saves/worldstate.js";
import { SimulationCoordinator } from "./simulation.js";
import { addTransportConnection } from "./transport.js";
import type { AuthoredConnection } from "./transport.js";

const object = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
const words = (x: unknown, max = 2000): x is string =>
  typeof x === "string" && x.trim() === x && x.length > 0 && x.length <= max && !/[\0-\x08\x0b-\x1f]/.test(x);

export interface AuthoredWorkOffer {
  readonly id: string;
  readonly description: string;
  readonly pickupId: string;
  readonly destinationId: string;
  readonly recipientId: string;
  /** UTC campaign time by which the delivery must be made. */
  readonly deadline: string;
  readonly payout: number;
}
export interface CampaignAuthoring {
  readonly version: 1;
  readonly authoredBy: string;
  readonly rationale: string;
  readonly routes: readonly AuthoredConnection[];
  readonly workOffers: readonly AuthoredWorkOffer[];
}

export function parseCampaignAuthoring(input: unknown): CampaignAuthoring {
  if (!object(input)) throw new Error("Invalid authoring file.");
  const keys = ["version", "authoredBy", "rationale", "routes", "workOffers"];
  if (Object.keys(input).some(k => !keys.includes(k)) || keys.some(k => !Object.hasOwn(input, k))) throw new Error(`An authoring file has exactly: ${keys.join(", ")}.`);
  if (input.version !== 1 || !words(input.authoredBy, 200) || !words(input.rationale) || !Array.isArray(input.routes) || !Array.isArray(input.workOffers) ||
    input.routes.length + input.workOffers.length === 0 || input.routes.length > 256 || input.workOffers.length > 256) throw new Error("Unsupported or empty authoring file.");
  for (const o of input.workOffers) {
    if (!object(o) || Object.keys(o).sort().join() !== "deadline,description,destinationId,id,payout,pickupId,recipientId" ||
      typeof o.deadline !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?Z$/.test(o.deadline) || Number.isNaN(Date.parse(o.deadline)) || !words(o.description, 400))
      throw new Error(`Invalid work offer ${String(object(o) ? o.id : o)}.`);
  }
  return structuredClone(input as unknown as CampaignAuthoring);
}

/** Apply one authoring batch as the next revision of the timeline. */
export async function applyCampaignAuthoring(repository: Pick<CampaignRepository, "load" | "commit">, scope: TimelineRef, input: unknown, fileBytes?: Uint8Array) {
  const authoring = parseCampaignAuthoring(input);
  const latest = await repository.load(scope);
  if (!latest) throw new Error("No such campaign timeline.");
  const raw = JSON.parse(latest.snapshot.json) as WorldSnapshot & Record<string, unknown>;
  if (raw.metadata.name === "Saltmarsh Expedition" || raw.fieldCampaign !== undefined) throw new Error("Scenario campaigns are authored in their scenario.");
  const simulation = SimulationCoordinator.fromSnapshot(raw), world = simulation.world;
  if (world.actions.getPending()) throw new Error("Finish or cancel the pending action before authoring.");
  for (const r of authoring.routes) addTransportConnection(world, r);
  const now = world.getCurrentDate().getTime();
  const offers = authoring.workOffers.map(o => {
    const seconds = (Date.parse(o.deadline) - now) / 1000;
    if (!Number.isSafeInteger(seconds) || seconds <= 0) throw new Error(`Work offer ${o.id}: the deadline must be a whole second after the current campaign time.`);
    return world.jobs.postOffer({ id: o.id, description: o.description, pickupId: o.pickupId, destinationId: o.destinationId,
      recipientId: o.recipientId, payout: o.payout, deadline: world.getTime() + seconds });
  });
  const result = simulation.checkpoint();
  const known = new Set(Object.keys(result));
  const snapshot = { ...Object.fromEntries(Object.entries(raw).filter(([k]) => !known.has(k) && !["deliveryOffers", "routes"].includes(k))), ...result };
  const json = JSON.stringify(authoring);
  const digest = createHash("sha256").update(fileBytes ?? json).digest("hex");
  const sourceId = `operator-authoring:${digest}`;
  const committed = await repository.commit({ ...scope, expectedRevision: latest.revision, commandId: sourceId,
    snapshot: inspectSnapshot(JSON.stringify(snapshot)),
    sources: [{ sourceId, locator: `operator-authoring:${authoring.authoredBy}`, contentDigest: digest, sourceJson: json }],
    history: [{ kind: "state_change", topic: "authoring", simulationTime: world.getTime(), sourceId, correlationId: sourceId,
      entityIds: [...new Set([...authoring.routes.flatMap(r => [r.originId, r.destinationId]), ...offers.flatMap(o => [o.pickupId, o.destinationId, o.recipientId])])],
      payloadJson: JSON.stringify({ authoredBy: authoring.authoredBy, rationale: authoring.rationale, routes: authoring.routes, workOffers: offers }) }] });
  if (committed.status !== "committed") throw new Error(`Authoring was not committed (${committed.status}).`);
  return { revision: committed.checkpoint.revision, routes: authoring.routes.length, workOffers: offers.length, sourceId };
}
