import { createHash } from "node:crypto";
import type { Checkpoint, CommitCheckpoint, TimelineRef } from "../saves/persistence/contracts.js";
import { inspectSnapshot } from "../saves/persistence/contracts.js";
import type { WorldSnapshot } from "../saves/worldstate.js";
import { ModuleConfigurationError, moduleCatalog, resolveModules } from "./modules.js";
import type { ModuleManifest } from "./modules.js";
import { SimulationCoordinator } from "./simulation.js";

/** An operator's request to enable optional modules in a running campaign (II.11.4). */
export interface ModuleUpgradeRequest extends TimelineRef {
  readonly expectedRevision: number;
  readonly enable: readonly string[];
  readonly reason: string;
  readonly operatorId: string;
}
export interface ModuleUpgradePlan {
  readonly before: ModuleManifest;
  readonly after: ModuleManifest;
  readonly added: readonly string[];
  readonly commandId: string;
}
const text = (x: unknown, max: number): x is string => typeof x === "string" && x.trim().length > 0 && x.length <= max && !x.includes("\0");
const SOURCE = { sourceId: "module-upgrade-v1", locator: "engine:module-upgrade-v1" } as const;

/** Plan an upgrade that only *adds* optional modules at the catalog's version.
 * A module starts with empty state, as it would in a new campaign; nothing
 * existing is rewritten. Disabling a module would discard its history and a
 * version change needs a migration no module ships yet, so neither is offered.
 * The upgraded checkpoint must load before anything is committed. */
export function planModuleUpgrade(base: Checkpoint, request: ModuleUpgradeRequest): { plan: ModuleUpgradePlan; commit: CommitCheckpoint } {
  if (base.campaignId !== request.campaignId || base.timelineId !== request.timelineId || base.revision !== request.expectedRevision)
    throw new ModuleConfigurationError("Upgrade does not match the campaign checkpoint.");
  if (!text(request.reason, 500) || !text(request.operatorId, 256)) throw new ModuleConfigurationError("An upgrade needs a reason and an operator.");
  const enable = request.enable;
  if (!Array.isArray(enable) || enable.length < 1 || enable.length > 64 || new Set(enable).size !== enable.length || !enable.every(x => typeof x === "string"))
    throw new ModuleConfigurationError("List each module to enable once.");
  const raw = JSON.parse(base.snapshot.json) as WorldSnapshot;
  const before = resolveModules(raw.configuration?.modules).manifest();
  const definitions = new Map(moduleCatalog.definitions().map(d => [d.id, d]));
  for (const id of enable) {
    const d = definitions.get(id);
    if (!d) throw new ModuleConfigurationError("Unknown module: " + id + ".");
    if (d.required) throw new ModuleConfigurationError("Module is always enabled: " + id + ".");
    if (Object.hasOwn(before.enabled, id)) throw new ModuleConfigurationError("Module is already enabled: " + id + ".");
  }
  const after = resolveModules({ version: 1, enabled: { ...before.enabled, ...Object.fromEntries(enable.map(id => [id, definitions.get(id)!.version])) } }).manifest();
  const added = Object.keys(after.enabled).filter(id => !Object.hasOwn(before.enabled, id));
  const snapshot = structuredClone(raw);
  snapshot.configuration = { ...snapshot.configuration, modules: after };
  try { SimulationCoordinator.fromSnapshot(snapshot); }
  catch { throw new ModuleConfigurationError("The upgraded campaign could not be loaded; nothing was changed."); }
  const commandId = "module-upgrade:" + createHash("sha256").update(JSON.stringify([request.campaignId, request.timelineId, request.expectedRevision, added])).digest("hex").slice(0, 32);
  const plan = { before, after, added, commandId };
  return {
    plan,
    commit: {
      campaignId: request.campaignId, timelineId: request.timelineId, expectedRevision: request.expectedRevision, commandId,
      snapshot: inspectSnapshot(JSON.stringify(snapshot)), sources: [SOURCE],
      history: [{ kind: "state_change", simulationTime: raw.clock.currentTime, sourceId: SOURCE.sourceId, correlationId: commandId, topic: "module-upgrade",
        payloadJson: JSON.stringify({ type: "module-upgrade-v1", before: before.enabled, after: after.enabled, added, reason: request.reason, operatorId: request.operatorId }) }]
    }
  };
}
