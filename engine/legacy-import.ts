/** Phase II.5.5 — dry-run import of the legacy campaign.
 *
 * Builds a candidate world checkpoint from reconciled history (II.5.3) and the
 * approved mechanics plan (II.5.4), plus an import manifest in which a
 * reviewer states what the evidence alone cannot: the resume point, how legacy
 * places map onto the atlas, where people and Pokémon are at resume, and which
 * Pokémon travel as companions.
 *
 * Nothing is activated. The output is an inspectable candidate and a report.
 * Every consequential judgement the import makes is listed as a correction that
 * must be reviewed, pinned to its exact content, before the candidate may be
 * activated (II.5.6). Facts the sources do not give stay unknown. */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { canonNameKey } from "./canon.js";
import { diagnoseCheckpoint } from "./diagnostics.js";
import type { DiagnosticFinding } from "./diagnostics.js";
import { atlasEntityId, addOriginalPlace, seedAtlas, validateAtlas } from "./geography.js";
import type { AtlasDefinition } from "./geography.js";
import { SimulationCoordinator } from "./simulation.js";
import { EntityStatus, EntityType, SimulationTier } from "./types.js";
import type { Personality } from "./types.js";
import { extractionDigest, loadLegacyReconciliation } from "./legacy-reconciliation.js";
import type { LegacyReconciliationResult, ReconciledRecord } from "./legacy-reconciliation.js";
import { loadMechanicsConversion } from "./legacy-mechanics.js";
import type { DeferredValue, MechanicsConversionPlan } from "./legacy-mechanics.js";
import { readLegacyInventory, verifyLegacyArchive } from "./legacy-sources.js";
import type { LegacyChronicle, LegacyChronicleEntry, LegacyChronicleKind, LegacyChronicleSource } from "./legacy-chronicle.js";
import type { LegacyArchiveReport } from "./legacy-sources.js";
import { inspectSnapshot } from "../saves/persistence/contracts.js";
import { WorldState } from "../saves/worldstate.js";
import type { WorldSnapshot } from "../saves/worldstate.js";

const object = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
const identifier = (x: unknown): x is string => typeof x === "string" && /^[a-z][a-z0-9._-]{1,95}$/.test(x);
const words = (x: unknown, max = 2000): x is string =>
  typeof x === "string" && x.trim() === x && x.length > 0 && x.length <= max && !/[\0-\x08\x0b-\x1f]/.test(x);
const sha256 = (x: string | Uint8Array) => createHash("sha256").update(x).digest("hex");
const canonicalJson = (x: unknown): string => Array.isArray(x) ? `[${x.map(canonicalJson).join(",")}]`
  : object(x) ? `{${Object.keys(x).filter(k => x[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${canonicalJson(x[k])}`).join(",")}}` : JSON.stringify(x);
function exact(x: Record<string, unknown>, required: string[], optional: string[], what: string): void {
  const missing = required.find(k => !Object.hasOwn(x, k)), extra = Object.keys(x).find(k => ![...required, ...optional].includes(k));
  if (missing || extra) throw new Error(`Invalid ${what}: ${missing ? `missing ${missing}` : `unexpected ${extra}`}.`);
}
const ids = (x: unknown, min = 1): x is string[] =>
  Array.isArray(x) && x.length >= min && x.length <= 64 && new Set(x).size === x.length && x.every(identifier);

// ---------------------------------------------------------------- manifest

export type LocationBinding =
  | { readonly identityId: string; readonly atlasPlaceId: string }
  | { readonly identityId: string; readonly originalWithin: string; readonly slug: string; readonly kind: "settlement" | "landmark" | "habitat";
      /** Only for a habitat: the engine habitat profile it behaves as, so it can be surveyed. A reviewer's judgement. */
      readonly habitatProfileId?: string };
interface Justified { readonly basisRecordIds: readonly string[]; readonly rationale: string }
export interface ImportManifest {
  readonly version: 1;
  readonly campaign: string;
  /** SHA-256 of the mechanics conversion file this import uses. */
  readonly conversionSha256: string;
  readonly preparedBy: string;
  /** Campaign time at which play resumes; becomes the world's start date. */
  readonly resume: Justified & { readonly at: string };
  readonly player: Justified & { readonly identityId: string; readonly locationId: string };
  readonly locations: readonly LocationBinding[];
  /** Where other characters and Pokémon are at resume. Anyone not placed has no known location. */
  readonly placements: readonly (Justified & { readonly identityId: string; readonly locationId: string })[];
  /** Pokémon in the player's custody that travel and are cared for as companions. */
  readonly companions: readonly (Justified & { readonly pokemonId: string; readonly rationItem: string })[];
}

const RESUME_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?Z$/;
function justified(raw: Record<string, unknown>, what: string): Justified {
  if (!ids(raw.basisRecordIds)) throw new Error(`${what}: basisRecordIds must cite at least one record.`);
  if (!words(raw.rationale)) throw new Error(`${what}: a rationale is required.`);
  return { basisRecordIds: raw.basisRecordIds, rationale: raw.rationale };
}
export function parseImportManifest(input: unknown): ImportManifest {
  if (!object(input)) throw new Error("Invalid import manifest.");
  exact(input, ["version", "campaign", "conversionSha256", "preparedBy", "resume", "player", "locations", "placements", "companions"], [], "import manifest");
  if (input.version !== 1 || !identifier(input.campaign) || typeof input.conversionSha256 !== "string" || !/^[a-f0-9]{64}$/.test(input.conversionSha256) ||
    !words(input.preparedBy, 200) || !Array.isArray(input.locations) || !Array.isArray(input.placements) || !Array.isArray(input.companions))
    throw new Error("Unsupported import manifest.");
  const r = input.resume, p = input.player;
  if (!object(r)) throw new Error("Invalid resume point.");
  exact(r, ["at", "basisRecordIds", "rationale"], [], "resume point");
  if (typeof r.at !== "string" || !RESUME_AT.test(r.at) || Number.isNaN(Date.parse(r.at))) throw new Error("Resume time must be a UTC time such as 2026-05-30T08:00:00Z.");
  const at = new Date(r.at).toISOString();
  if (at.slice(0, 16) !== r.at.slice(0, 16)) throw new Error("Resume time is not a real calendar time.");
  if (!object(p)) throw new Error("Invalid player.");
  exact(p, ["identityId", "locationId", "basisRecordIds", "rationale"], [], "player");
  if (!identifier(p.identityId) || !identifier(p.locationId)) throw new Error("Invalid player identity or location.");
  const bound = new Set<string>();
  const locations = input.locations.map((l): LocationBinding => {
    if (!object(l) || !identifier(l.identityId) || bound.has(l.identityId)) throw new Error(`Invalid or duplicate location binding: ${String(object(l) ? l.identityId : l)}.`);
    bound.add(l.identityId);
    if (Object.hasOwn(l, "atlasPlaceId")) {
      exact(l, ["identityId", "atlasPlaceId"], [], `location binding ${l.identityId}`);
      if (typeof l.atlasPlaceId !== "string" || !words(l.atlasPlaceId, 200)) throw new Error(`Location binding ${l.identityId}: invalid atlasPlaceId.`);
      return { identityId: l.identityId, atlasPlaceId: l.atlasPlaceId };
    }
    exact(l, ["identityId", "originalWithin", "slug", "kind"], ["habitatProfileId"], `location binding ${l.identityId}`);
    if (!words(l.originalWithin, 200) || typeof l.slug !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(l.slug) ||
      !["settlement", "landmark", "habitat"].includes(l.kind as string) ||
      (l.habitatProfileId !== undefined && (l.kind !== "habitat" || typeof l.habitatProfileId !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(l.habitatProfileId))))
      throw new Error(`Location binding ${l.identityId}: invalid original place.`);
    return { identityId: l.identityId, originalWithin: l.originalWithin, slug: l.slug, kind: l.kind as "settlement" | "landmark" | "habitat",
      ...(l.habitatProfileId !== undefined && { habitatProfileId: l.habitatProfileId as string }) };
  });
  const placed = new Set<string>([p.identityId]);
  const placements = input.placements.map(x => {
    if (!object(x)) throw new Error("Invalid placement.");
    exact(x, ["identityId", "locationId", "basisRecordIds", "rationale"], [], `placement ${String(x.identityId)}`);
    if (!identifier(x.identityId) || !identifier(x.locationId) || placed.has(x.identityId)) throw new Error(`Invalid or duplicate placement: ${String(x.identityId)}.`);
    placed.add(x.identityId);
    return { identityId: x.identityId, locationId: x.locationId, ...justified(x, `Placement ${x.identityId}`) };
  });
  const companionIds = new Set<string>();
  const companions = input.companions.map(x => {
    if (!object(x)) throw new Error("Invalid companion.");
    exact(x, ["pokemonId", "rationItem", "basisRecordIds", "rationale"], [], `companion ${String(x.pokemonId)}`);
    if (!identifier(x.pokemonId) || companionIds.has(x.pokemonId) || !words(x.rationItem, 200)) throw new Error(`Invalid or duplicate companion: ${String(x.pokemonId)}.`);
    companionIds.add(x.pokemonId);
    return { pokemonId: x.pokemonId, rationItem: x.rationItem, ...justified(x, `Companion ${x.pokemonId}`) };
  });
  return structuredClone({
    version: 1, campaign: input.campaign, conversionSha256: input.conversionSha256, preparedBy: input.preparedBy,
    resume: { at: r.at, ...justified(r, "Resume point") },
    player: { identityId: p.identityId, locationId: p.locationId, ...justified(p, "Player") },
    locations, placements, companions,
  });
}

// ---------------------------------------------------------------- report

export type ImportCorrectionKind =
  | "resume_point" | "atlas_binding" | "original_place" | "placement" | "companion" | "not_representable" | "no_player_wallet" | "player_records";
/** A consequential judgement the import makes. It must be approved, as written, before activation. */
export interface ImportCorrection {
  readonly id: string;
  readonly kind: ImportCorrectionKind;
  readonly detail: string;
  readonly recordIds: readonly string[];
  readonly data: Readonly<Record<string, unknown>>;
  readonly sha256: string;
}
export interface ImportedEntity {
  readonly identityId: string;
  readonly kind: "character" | "pokemon" | "location";
  readonly entityId: string;
  readonly name: string;
  readonly locationEntityId: string | null;
  readonly recordIds: readonly string[];
}
export interface ContinuityAppointment {
  readonly recordId: string;
  readonly summary: string;
  readonly date: string | null;
  readonly time: string | null;
  /** upcoming: on or after the resume point. overdue: scheduled before it, outcome not recorded. */
  readonly timing: "upcoming" | "overdue" | "undated";
  readonly participantEntityIds: readonly string[];
  readonly locationEntityId: string | null;
}
export interface LegacyImportReport {
  readonly version: 1;
  readonly campaign: string;
  /** blocked: cannot be activated whatever is reviewed. needs_review: corrections await review. */
  readonly status: "blocked" | "needs_review";
  readonly blockers: readonly string[];
  readonly chain: {
    readonly archive: LegacyArchiveReport["status"];
    readonly reconciliation: LegacyReconciliationResult["status"];
    readonly conversion: MechanicsConversionPlan["status"];
    readonly conversionSha256: string;
    readonly manifestSha256: string;
  };
  readonly resume: { readonly at: string; readonly playerEntityId: string; readonly locationEntityId: string };
  readonly entities: readonly ImportedEntity[];
  readonly wallets: readonly { readonly entityId: string; readonly balance: number; readonly balanceRecordId: string;
    readonly inventory: readonly { readonly itemEntityId: string; readonly item: string; readonly quantity: number; readonly recordId: string }[] }[];
  readonly companions: readonly { readonly pokemonEntityId: string; readonly handlerEntityId: string; readonly energy: number; readonly nutrition: number;
    readonly rationEntityId: string; readonly proposalIds: readonly string[] }[];
  readonly appliedMechanics: readonly { readonly entityId: string; readonly target: string; readonly value: number; readonly proposalId: string }[];
  readonly deferredMechanics: readonly DeferredValue[];
  readonly continuity: {
    readonly appointments: readonly ContinuityAppointment[];
    readonly unresolved: readonly { readonly decisionId: string; readonly question: string; readonly recordIds: readonly string[]; readonly passageIds: readonly string[] }[];
    /** Records preserved as history but not represented as world state. */
    readonly historyOnly: Readonly<Record<string, number>>;
    /** What the player character remembers in play: the records they were party to, and gaps in them.
     * withheld records stay in the campaign ledger for operators only. */
    readonly chronicle: { readonly entryIds: readonly string[]; readonly gapIds: readonly string[]; readonly withheldIds: readonly string[] };
  };
  /** Location names that match the atlas exactly, offered for unbound places. Suggestions only. */
  readonly bindingSuggestions: readonly { readonly identityId: string; readonly atlasPlaceId: string }[];
  readonly notImported: readonly { readonly recordId: string; readonly reason: string }[];
  readonly corrections: readonly ImportCorrection[];
  readonly checkpointSha256: string;
  readonly diagnostics: readonly DiagnosticFinding[];
}
export interface LegacyImportCandidate {
  readonly snapshot: WorldSnapshot;
  readonly checkpointJson: string;
  readonly report: LegacyImportReport;
}

const ATLAS: AtlasDefinition = JSON.parse(readFileSync(new URL("../data/region-atlas.json", import.meta.url), "utf8"));
const PERSONALITY = new Set(["openness", "conscientiousness", "extraversion", "agreeableness", "emotionalStability",
  "ambition", "courage", "compassion", "integrity", "patience"]);
const entityIdFor = (campaign: string, kind: string, id: string) => `${kind}-legacy-${sha256(`${campaign}:${kind}:${id}`).slice(0, 32)}`;
const momentOf = (t: { date?: string; time?: string } | undefined) => t?.date ? Date.parse(`${t.date}T${t.time ?? "00:00"}:00Z`) : NaN;

/** Build the candidate world and report. Throws when the manifest contradicts
 * reconciled history; records anything that prevents activation as a blocker. */
export function buildLegacyImport(inputs: {
  readonly archive: LegacyArchiveReport;
  readonly history: LegacyReconciliationResult;
  readonly plan: MechanicsConversionPlan;
  readonly conversionSha256: string;
  readonly manifest: unknown;
  /** The archived sources' titles and digests, cited by the chronicle. */
  readonly sources: readonly LegacyChronicleSource[];
}): LegacyImportCandidate {
  const { archive, history, plan } = inputs;
  const manifest = parseImportManifest(inputs.manifest);
  const campaign = history.campaign;
  if (manifest.campaign !== campaign || plan.campaign !== campaign || archive.campaign !== campaign)
    throw new Error("The archive, history, conversion plan and manifest must belong to the same campaign.");
  if (manifest.conversionSha256 !== inputs.conversionSha256)
    throw new Error("The conversion plan has changed since this manifest was prepared. Review it and update conversionSha256.");

  const blockers: string[] = [];
  if (archive.status !== "complete") blockers.push(`The source archive is ${archive.status}: ${archive.archivedSources} of ${archive.expectedSources} sources, ${archive.findings.length} finding(s).`);
  if (history.status !== "reconciled") blockers.push(`Reconciliation has ${history.openIssues.length} open issue(s).`);
  if (plan.status !== "approved") blockers.push(`The mechanics conversion plan has ${plan.open.length} item(s) awaiting review.`);

  const records = new Map(history.records.map(r => [r.id, r]));
  const identities = new Map(history.identities.map(i => [i.id, i]));
  const cite = (list: readonly string[], what: string) => {
    for (const id of list) if (!records.has(id)) throw new Error(`${what} cites ${id}, which is not in reconciled history.`);
  };
  const identity = (id: string, kind: "character" | "pokemon" | "location", what: string) => {
    const i = identities.get(id);
    if (!i || i.kind !== kind) throw new Error(`${what}: ${id} is not a ${kind} identity in reconciled history.`);
    return i;
  };
  cite(manifest.resume.basisRecordIds, "The resume point");
  cite(manifest.player.basisRecordIds, "The player");
  const resumeAt = Date.parse(manifest.resume.at);

  const corrections: Omit<ImportCorrection, "sha256">[] = [];
  const correct = (c: Omit<ImportCorrection, "sha256">) => corrections.push(c);
  const notImported: { recordId: string; reason: string }[] = [];

  const world = new WorldState({ name: `Legacy campaign ${campaign}`, startDate: manifest.resume.at, seed: `legacy-import:${campaign}` });
  const atlasIndex = validateAtlas(ATLAS);
  seedAtlas(world, ATLAS);
  const entities: ImportedEntity[] = [];

  // Places.
  const placeEntity = new Map<string, string>();
  const bindings = new Map(manifest.locations.map(b => [b.identityId, b]));
  for (const b of manifest.locations) identity(b.identityId, "location", "Location binding");
  for (const b of manifest.locations) {
    const place = identities.get(b.identityId)!;
    const name = place.names[0]!;
    let entityId: string;
    if ("atlasPlaceId" in b) {
      const atlasPlace = atlasIndex.place(b.atlasPlaceId);
      if (!atlasPlace) throw new Error(`Location binding ${b.identityId}: ${b.atlasPlaceId} is not in the atlas.`);
      entityId = atlasEntityId(b.atlasPlaceId);
      if (!place.names.some(n => canonNameKey(n) === canonNameKey(atlasPlace.name)))
        correct({ id: `atlas_binding:${b.identityId}`, kind: "atlas_binding", recordIds: place.recordIds,
          detail: `Legacy place "${place.names.join(" / ")}" is identified with atlas place "${atlasPlace.name}".`,
          data: { identityId: b.identityId, atlasPlaceId: b.atlasPlaceId } });
    } else {
      const parent = atlasIndex.place(b.originalWithin) ? atlasEntityId(b.originalWithin) : placeEntity.get(b.originalWithin);
      if (!parent) throw new Error(`Location binding ${b.identityId}: ${b.originalWithin} is neither an atlas place nor an earlier binding.`);
      if (b.habitatProfileId !== undefined && !world.ecology.getHabitatProfile(b.habitatProfileId))
        throw new Error(`Location binding ${b.identityId}: ${b.habitatProfileId} is not an engine habitat profile.`);
      entityId = addOriginalPlace(world, { parentId: parent, slug: b.slug, name, kind: b.kind,
        ...(b.habitatProfileId !== undefined && { habitatProfileId: b.habitatProfileId }) }).id;
      correct({ id: `original_place:${b.identityId}`, kind: "original_place", recordIds: place.recordIds,
        detail: `"${name}" is created as an original ${b.kind} within ${b.originalWithin}; it is not official geography.` +
          (b.habitatProfileId ? ` It behaves as the engine's ${b.habitatProfileId} habitat for wildlife and surveys.` : ""),
        data: { identityId: b.identityId, within: b.originalWithin, slug: b.slug, kind: b.kind,
          ...(b.habitatProfileId !== undefined && { habitatProfileId: b.habitatProfileId }) } });
    }
    placeEntity.set(b.identityId, entityId);
    entities.push({ identityId: b.identityId, kind: "location", entityId, name, locationEntityId: null, recordIds: place.recordIds });
  }
  const bindingSuggestions: { identityId: string; atlasPlaceId: string }[] = [];
  for (const place of history.identities.filter(i => i.kind === "location" && !bindings.has(i.id))) {
    for (const p of ATLAS.places) if (place.names.some(n => canonNameKey(n) === canonNameKey(p.name)))
      bindingSuggestions.push({ identityId: place.id, atlasPlaceId: p.id });
    for (const r of place.recordIds) notImported.push({ recordId: r, reason: "Place has no atlas binding or original place in the manifest." });
  }
  const placeOf = (identityId: string, what: string) => {
    identity(identityId, "location", what);
    const e = placeEntity.get(identityId);
    if (!e) throw new Error(`${what}: location ${identityId} is not bound to the atlas or an original place.`);
    return e;
  };

  // Characters and Pokémon.
  const player = identity(manifest.player.identityId, "character", "Player");
  const playerLocation = placeOf(manifest.player.locationId, "Player");
  const where = new Map<string, string>([[player.id, playerLocation]]);
  for (const p of manifest.placements) {
    const i = identities.get(p.identityId);
    if (!i || (i.kind !== "character" && i.kind !== "pokemon")) throw new Error(`Placement: ${p.identityId} is not a character or Pokémon identity.`);
    cite(p.basisRecordIds, `Placement of ${p.identityId}`);
    where.set(p.identityId, placeOf(p.locationId, `Placement of ${p.identityId}`));
    correct({ id: `placement:${p.identityId}`, kind: "placement", recordIds: p.basisRecordIds,
      detail: `${i.names[0] ?? p.identityId} is at ${identities.get(p.locationId)!.names[0]} at resume. ${p.rationale}`,
      data: { identityId: p.identityId, locationId: p.locationId } });
  }
  correct({ id: "resume_point", kind: "resume_point", recordIds: [...new Set([...manifest.resume.basisRecordIds, ...manifest.player.basisRecordIds])],
    detail: `Play resumes at ${manifest.resume.at} with ${player.names[0]} at ${identities.get(manifest.player.locationId)!.names[0]}. ${manifest.resume.rationale} ${manifest.player.rationale}`,
    data: { at: manifest.resume.at, playerId: player.id, locationId: manifest.player.locationId } });
  const beingEntity = new Map<string, string>();
  for (const i of history.identities.filter(x => x.kind === "character" || x.kind === "pokemon")) {
    const kind = i.kind === "character" ? EntityType.HUMAN : EntityType.POKEMON;
    const entityId = entityIdFor(campaign, kind, i.id);
    const name = i.names[0] ?? (i.species ? i.species[i.species.length - 1]! : i.id);
    const locationEntityId = where.get(i.id) ?? null;
    world.entities.register({ id: entityId, name, type: kind, status: EntityStatus.ACTIVE, locationId: locationEntityId,
      createdAt: 0, updatedAt: 0, simulationTier: i.id === player.id ? SimulationTier.ACTIVE : SimulationTier.LOCAL });
    beingEntity.set(i.id, entityId);
    entities.push({ identityId: i.id, kind: i.kind as "character" | "pokemon", entityId, name, locationEntityId, recordIds: i.recordIds });
  }
  const playerEntity = beingEntity.get(player.id)!;
  world.setPlayer(playerEntity);

  // Money and belongings: the latest reliable dated value at or before resume.
  const overruled = new Set(history.overruledRecordIds);
  const latest = new Map<string, ReconciledRecord>();
  for (const r of history.records) {
    if ((r.kind !== "balance" && r.kind !== "inventory") || overruled.has(r.id)) continue;
    const at = momentOf(r.storyTime);
    if (Number.isNaN(at)) { notImported.push({ recordId: r.id, reason: `Undated ${r.kind}; date it in reconciliation to import it.` }); continue; }
    if (at > resumeAt) { notImported.push({ recordId: r.id, reason: `Dated after the resume point.` }); continue; }
    const what = r.kind === "balance" ? `balance|${canonNameKey(r.fields.currency as string)}` : `item|${canonNameKey(r.fields.item as string)}`;
    const key = JSON.stringify([r.fields.holderRef, what]);
    const prev = latest.get(key);
    const newer = !prev || momentOf(prev.storyTime) <= at;
    const superseded = newer ? prev : r;
    if (superseded) notImported.push({ recordId: superseded.id, reason: "Superseded by a later record." });
    if (newer) latest.set(key, r);
  }
  const itemEntity = new Map<string, string>();
  const holdings = new Map<string, { balance?: ReconciledRecord; items: ReconciledRecord[] }>();
  for (const r of latest.values()) {
    const holder = r.fields.holderRef as string;
    const holderIdentity = identities.get(holder)!;
    if (holderIdentity.kind !== "character") {
      notImported.push({ recordId: r.id, reason: "Only people hold wallets and inventories in the engine." });
      correct({ id: `not_representable:${r.id}`, kind: "not_representable", recordIds: [r.id],
        detail: `${r.kind === "balance" ? "Money" : `${r.fields.quantity} × ${r.fields.item}`} held by the place "${holderIdentity.names[0]}" is kept as history only.`,
        data: { recordId: r.id } });
      continue;
    }
    if (r.kind === "balance") {
      if (canonNameKey(r.fields.currency as string) !== "coins" || (r.fields.amount as number) < 0) {
        notImported.push({ recordId: r.id, reason: "The engine holds non-negative balances in coins only." });
        correct({ id: `not_representable:${r.id}`, kind: "not_representable", recordIds: [r.id],
          detail: `${holderIdentity.names[0]}'s balance of ${r.fields.amount} ${r.fields.currency} cannot be held as an engine wallet and is kept as history only.`,
          data: { recordId: r.id, amount: r.fields.amount, currency: r.fields.currency } });
        continue;
      }
      (holdings.get(holder) ?? holdings.set(holder, { items: [] }).get(holder)!).balance = r;
    } else if ((r.fields.quantity as number) > 0) (holdings.get(holder) ?? holdings.set(holder, { items: [] }).get(holder)!).items.push(r);
  }
  const wallets: LegacyImportReport["wallets"][number][] = [];
  for (const [holder, h] of holdings) {
    const name = identities.get(holder)!.names[0];
    if (!h.balance) {
      for (const r of h.items) notImported.push({ recordId: r.id, reason: "An engine inventory needs a known balance." });
      correct({ id: `not_representable:inventory:${holder}`, kind: "not_representable", recordIds: h.items.map(r => r.id),
        detail: `${name} has recorded belongings but no recorded coin balance. An engine wallet is not opened with an invented balance, so the belongings are kept as history only.`,
        data: { holder, items: h.items.map(r => r.id) } });
      continue;
    }
    const inventory = h.items.map(r => {
      const key = canonNameKey(r.fields.item as string);
      let id = itemEntity.get(key);
      if (!id) {
        id = entityIdFor(campaign, EntityType.ITEM, key);
        world.entities.register({ id, name: r.fields.item as string, type: EntityType.ITEM, status: EntityStatus.ACTIVE, locationId: null,
          createdAt: 0, updatedAt: 0, simulationTier: SimulationTier.LOCAL });
        itemEntity.set(key, id);
      }
      return { itemEntityId: id, item: r.fields.item as string, quantity: r.fields.quantity as number, recordId: r.id };
    });
    const entityId = beingEntity.get(holder)!;
    world.economy.openWallet(entityId, h.balance.fields.amount as number, inventory.map(i => ({ itemId: i.itemEntityId, quantity: i.quantity })));
    wallets.push({ entityId, balance: h.balance.fields.amount as number, balanceRecordId: h.balance.id, inventory });
  }
  if (!holdings.get(player.id)?.balance)
    correct({ id: "no_player_wallet", kind: "no_player_wallet", recordIds: [],
      detail: `No dated coin balance for ${player.names[0]} is recorded at or before the resume point. The player starts without a wallet rather than with an invented amount.`,
      data: { playerId: player.id } });

  // Mechanics approved for state the engine supports today.
  const appliedMechanics: LegacyImportReport["appliedMechanics"][number][] = [];
  const condition = new Map<string, { energy?: { value: number; proposalId: string }; nutrition?: { value: number; proposalId: string } }>();
  const traits = new Map<string, { values: Partial<Personality>; proposalIds: string[] }>();
  for (const v of plan.applicable) {
    const [scope, family, key] = v.target.split(".") as [string, string, string];
    if (scope === "pokemon" && family === "condition") {
      const c = condition.get(v.subjectId) ?? condition.set(v.subjectId, {}).get(v.subjectId)!;
      c[key as "energy" | "nutrition"] = { value: v.value, proposalId: v.proposalId };
    } else if (scope === "character" && family === "personality" && PERSONALITY.has(key)) {
      if (v.subjectId === player.id) { notImported.push({ recordId: v.proposalId, reason: "The engine models personality for NPCs, not the player." }); continue; }
      const t = traits.get(v.subjectId) ?? traits.set(v.subjectId, { values: {}, proposalIds: [] }).get(v.subjectId)!;
      t.values[key as keyof Personality] = v.value; t.proposalIds.push(v.proposalId);
    }
  }
  for (const [subjectId, t] of traits) {
    const entityId = beingEntity.get(subjectId)!;
    const role = records.get(identities.get(subjectId)!.recordIds.find(id => typeof records.get(id)?.fields.role === "string") ?? "")?.fields.role as string | undefined;
    world.humanRoutines.setProfile(entityId, role ?? "unassigned", t.values);
    for (const [target, value] of Object.entries(t.values))
      appliedMechanics.push({ entityId, target: `character.personality.${target}`, value: value as number, proposalId: plan.applicable.find(a => a.subjectId === subjectId && a.target === `character.personality.${target}`)!.proposalId });
  }

  // Companions.
  const companions: LegacyImportReport["companions"][number][] = [];
  const custodyAt = (pokemonId: string) => {
    const periods = history.custody[pokemonId] ?? [];
    return [...periods].filter(p => p.since === null || momentOf(p.since) <= resumeAt).pop()?.keeperId;
  };
  const listed = new Set<string>();
  for (const c of manifest.companions) {
    const pokemon = identity(c.pokemonId, "pokemon", "Companion");
    cite(c.basisRecordIds, `Companion ${c.pokemonId}`);
    listed.add(c.pokemonId);
    const name = pokemon.names[0] ?? c.pokemonId;
    if (custodyAt(c.pokemonId) !== player.id) throw new Error(`Companion ${c.pokemonId} is not in ${player.names[0]}'s custody at the resume point.`);
    const cond = condition.get(c.pokemonId);
    const playerWallet = wallets.find(w => w.entityId === playerEntity);
    const ration = playerWallet?.inventory.find(i => canonNameKey(i.item) === canonNameKey(c.rationItem));
    const problems = [
      ...(!cond?.energy || !cond.nutrition ? [`${name}'s energy and nutrition need approved conversions; they are not assumed`] : []),
      ...(!ration ? [`"${c.rationItem}" is not in the player's imported inventory`] : []),
      ...(where.get(c.pokemonId) !== playerLocation ? [`${name} must be placed with the player at resume`] : []),
    ];
    if (problems.length) { blockers.push(`Companion ${c.pokemonId}: ${problems.join("; ")}.`); continue; }
    const pokemonEntityId = beingEntity.get(c.pokemonId)!;
    world.companions.register({ companionId: pokemonEntityId, handlerId: playerEntity, rationId: ration!.itemEntityId,
      energy: cond!.energy!.value, nutrition: cond!.nutrition!.value, travelsWithHandler: true });
    companions.push({ pokemonEntityId, handlerEntityId: playerEntity, energy: cond!.energy!.value, nutrition: cond!.nutrition!.value,
      rationEntityId: ration!.itemEntityId, proposalIds: [cond!.energy!.proposalId, cond!.nutrition!.proposalId] });
    for (const k of ["energy", "nutrition"] as const)
      appliedMechanics.push({ entityId: pokemonEntityId, target: `pokemon.condition.${k}`, value: cond![k]!.value, proposalId: cond![k]!.proposalId });
    correct({ id: `companion:${c.pokemonId}`, kind: "companion", recordIds: c.basisRecordIds,
      detail: `${name} travels with ${player.names[0]} as a companion fed with ${ration!.item}, at energy ${cond!.energy!.value} and nutrition ${cond!.nutrition!.value}. ${c.rationale}`,
      data: { pokemonId: c.pokemonId, rationItem: ration!.item, energy: cond!.energy!.value, nutrition: cond!.nutrition!.value } });
  }
  for (const v of plan.applicable) if (v.target.startsWith("pokemon.condition.") && !listed.has(v.subjectId))
    notImported.push({ recordId: v.proposalId, reason: "Condition applies only to a registered companion." });

  // Continuity carried alongside the checkpoint.
  const historyOnly: Record<string, number> = {};
  const appointments: ContinuityAppointment[] = [];
  for (const r of history.records) {
    if (r.kind === "appointment" && r.fields.status === "scheduled") {
      const date = r.storyTime?.date, time = r.storyTime?.time;
      // A date without a time is upcoming for the whole of that day.
      const timing = !date ? "undated" : (time ? momentOf(r.storyTime) >= resumeAt : date >= manifest.resume.at.slice(0, 10)) ? "upcoming" : "overdue";
      appointments.push({ recordId: r.id, summary: r.fields.summary as string, date: date ?? null, time: time ?? null, timing,
        participantEntityIds: ((r.fields.participantRefs as string[] | undefined) ?? []).map(p => beingEntity.get(p)!),
        locationEntityId: typeof r.fields.locationRef === "string" ? placeEntity.get(r.fields.locationRef) ?? null : null });
    } else if (["event", "dialogue", "relationship", "study", "appointment"].includes(r.kind)) historyOnly[r.kind] = (historyOnly[r.kind] ?? 0) + 1;
  }

  // The player's own records: what they were party to before play resumed.
  const nameOf = (identityId: string) => { const i = identities.get(identityId); return i?.names[0] ?? i?.species?.at(-1) ?? identityId; };
  const refs = (x: unknown) => (Array.isArray(x) ? x : typeof x === "string" ? [x] : []) as string[];
  const excluded = new Set([...history.rejectedRecordIds, ...history.overruledRecordIds]);
  const entries: LegacyChronicleEntry[] = [], withheldIds: string[] = [];
  for (const r of history.records) {
    if (!["event", "dialogue", "relationship", "study", "appointment"].includes(r.kind) || excluded.has(r.id)) continue;
    const f = r.fields;
    const parties = r.kind === "dialogue" ? [...refs(f.speakerRef), ...refs(f.listenerRefs)]
      : r.kind === "relationship" ? [...refs(f.fromRef), ...refs(f.toRef)]
      : r.kind === "study" ? refs(f.investigatorRefs) : refs(f.participantRefs);
    if (!parties.includes(player.id)) { withheldIds.push(r.id); continue; }
    const text = r.kind === "dialogue" ? `${nameOf(f.speakerRef as string)}: "${f.utterance as string}"`
      : r.kind === "relationship" ? `${nameOf(f.fromRef as string)} → ${nameOf(f.toRef as string)}: ${f.nature as string}${f.description ? `. ${f.description as string}` : ""}`
      : r.kind === "study" ? `Study "${f.title as string}" (${f.status as string})${f.summary ? `: ${f.summary as string}` : ""}${Array.isArray(f.findings) && f.findings.length ? ` Findings: ${(f.findings as string[]).join("; ")}` : ""}`
      : r.kind === "appointment" ? `${f.summary as string}` : f.summary as string;
    entries.push({ id: r.id, kind: r.kind as LegacyChronicleKind, text, when: r.storyTime?.label ?? null, date: r.storyTime?.date ?? null, time: r.storyTime?.time ?? null,
      certainty: r.certainty, entityIds: [...new Set(parties.map(p => beingEntity.get(p)!))],
      locationId: typeof f.locationRef === "string" ? placeEntity.get(f.locationRef) ?? null : null,
      ...(r.kind === "appointment" && { status: f.status as string }), passageIds: r.passageIds });
  }
  const remembered = new Set(entries.map(e => e.id));
  const gaps = history.unresolved.filter(u => u.recordIds.some(id => remembered.has(id)))
    .map(u => ({ id: u.id, question: u.rationale, recordIds: u.recordIds, passageIds: u.passageIds }));
  const cited = new Set([...entries.flatMap(e => e.passageIds), ...gaps.flatMap(g => g.passageIds)].map(p => p.slice(0, p.lastIndexOf(":"))));
  const chronicle: LegacyChronicle = { version: 1, campaign, resumeAt: manifest.resume.at,
    sources: inputs.sources.filter(s => cited.has(s.sourceId)), entries, gaps };
  world.setLegacyChronicle(chronicle);
  if (entries.length || withheldIds.length)
    correct({ id: "player_records", kind: "player_records", recordIds: [...entries.map(e => e.id), ...withheldIds],
      detail: `${player.names[0]} remembers ${entries.length} record(s) they were party to` +
        (gaps.length ? `, with ${gaps.length} unresolved gap(s)` : "") +
        `. ${withheldIds.length} record(s) they were not party to stay in the campaign ledger, visible to operators only.`,
      data: { entries: entries.map(e => e.id), gaps: gaps.map(g => g.id), withheld: withheldIds } });

  // Candidate checkpoint, audited like any stored campaign checkpoint.
  const snapshot = new SimulationCoordinator(world).checkpoint();
  const checkpointJson = JSON.stringify(snapshot);
  const diagnostics = diagnoseCheckpoint({ campaignId: "legacy-import", timelineId: "dry-run", revision: 0, snapshot: inspectSnapshot(checkpointJson) });
  for (const d of diagnostics) if (d.severity === "blocker") blockers.push(`Checkpoint audit: ${d.code} at ${d.location}.`);

  const finished = corrections.map(c => ({ ...c, sha256: sha256(canonicalJson({ id: c.id, kind: c.kind, detail: c.detail, recordIds: c.recordIds, data: c.data })) }));
  const report: LegacyImportReport = {
    version: 1, campaign, status: blockers.length ? "blocked" : "needs_review", blockers,
    chain: { archive: archive.status, reconciliation: history.status, conversion: plan.status, conversionSha256: inputs.conversionSha256,
      manifestSha256: sha256(canonicalJson(manifest)) },
    resume: { at: manifest.resume.at, playerEntityId: playerEntity, locationEntityId: playerLocation },
    entities, wallets, companions, appliedMechanics, deferredMechanics: plan.deferred,
    continuity: { appointments, historyOnly, chronicle: { entryIds: entries.map(e => e.id), gapIds: gaps.map(g => g.id), withheldIds },
      unresolved: history.unresolved.map(u => ({ decisionId: u.id, question: u.rationale, recordIds: u.recordIds, passageIds: u.passageIds })) },
    bindingSuggestions, notImported, corrections: finished, checkpointSha256: sha256(checkpointJson), diagnostics,
  };
  return { snapshot, checkpointJson, report };
}

// ---------------------------------------------------------------- review

export interface ImportReviewDecision {
  readonly correctionId: string;
  readonly correctionSha256: string;
  readonly decision: "approved" | "rejected";
  readonly decidedBy: string;
  readonly note?: string;
}
export interface ImportReview {
  readonly version: 1;
  readonly campaign: string;
  readonly decisions: readonly ImportReviewDecision[];
}
export function parseImportReview(input: unknown): ImportReview {
  if (!object(input)) throw new Error("Invalid import review.");
  exact(input, ["version", "campaign", "decisions"], [], "import review");
  if (input.version !== 1 || !identifier(input.campaign) || !Array.isArray(input.decisions)) throw new Error("Unsupported import review.");
  const seen = new Set<string>();
  const decisions = input.decisions.map((d): ImportReviewDecision => {
    if (!object(d)) throw new Error("Invalid review decision.");
    exact(d, ["correctionId", "correctionSha256", "decision", "decidedBy"], ["note"], `review of ${String(d.correctionId)}`);
    if (typeof d.correctionId !== "string" || !words(d.correctionId, 200) || seen.has(d.correctionId)) throw new Error(`Invalid or duplicate review of ${String(d.correctionId)}.`);
    seen.add(d.correctionId);
    if (typeof d.correctionSha256 !== "string" || !/^[a-f0-9]{64}$/.test(d.correctionSha256) || (d.decision !== "approved" && d.decision !== "rejected") ||
      !words(d.decidedBy, 200) || (d.note !== undefined && !words(d.note))) throw new Error(`Invalid review of ${d.correctionId}.`);
    return { correctionId: d.correctionId, correctionSha256: d.correctionSha256, decision: d.decision, decidedBy: d.decidedBy,
      ...(d.note !== undefined && { note: d.note as string }) };
  });
  return { version: 1, campaign: input.campaign, decisions };
}

export interface ImportGate {
  /** ready_for_activation: no blockers and every correction approved as written. */
  readonly status: "blocked" | "rejected" | "needs_review" | "ready_for_activation";
  readonly blockers: readonly string[];
  readonly pending: readonly string[];
  readonly stale: readonly string[];
  readonly rejected: readonly string[];
  /** Decisions about corrections this report no longer contains. */
  readonly obsolete: readonly string[];
}
/** Whether a candidate may be activated, given the reviewer's decisions. */
export function evaluateImportReview(report: LegacyImportReport, reviewInput: unknown): ImportGate {
  const review = parseImportReview(reviewInput);
  if (review.campaign !== report.campaign) throw new Error("The review belongs to a different campaign.");
  const byId = new Map(review.decisions.map(d => [d.correctionId, d]));
  const pending: string[] = [], stale: string[] = [], rejected: string[] = [];
  for (const c of report.corrections) {
    const d = byId.get(c.id);
    if (!d) pending.push(c.id);
    else if (d.correctionSha256 !== c.sha256) stale.push(c.id);
    else if (d.decision === "rejected") rejected.push(c.id);
  }
  const current = new Set(report.corrections.map(c => c.id));
  return {
    status: report.blockers.length ? "blocked" : rejected.length ? "rejected" : pending.length || stale.length ? "needs_review" : "ready_for_activation",
    blockers: report.blockers, pending, stale, rejected, obsolete: review.decisions.map(d => d.correctionId).filter(id => !current.has(id)),
  };
}

/** Run the whole chain from files: archive → extraction → reconciliation → conversion → manifest. */
export function buildLegacyImportFromFiles(paths: {
  readonly archiveDir: string; readonly extraction: string; readonly reconciliation: string; readonly conversion: string; readonly manifest: string;
}): LegacyImportCandidate {
  const history = loadLegacyReconciliation(paths.archiveDir, paths.extraction, paths.reconciliation);
  const plan = loadMechanicsConversion(paths.archiveDir, paths.extraction, paths.reconciliation, paths.conversion);
  const sources = readLegacyInventory(paths.archiveDir).sources.map(s => ({ sourceId: s.id, title: s.title, sha256: s.sha256 }));
  return buildLegacyImport({ archive: verifyLegacyArchive(paths.archiveDir), history, plan, sources,
    conversionSha256: extractionDigest(readFileSync(paths.conversion)), manifest: JSON.parse(readFileSync(paths.manifest, "utf8")) });
}
