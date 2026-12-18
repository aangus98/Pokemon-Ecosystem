/** Phase II.5.6 — activate a reviewed legacy import as a live campaign.
 *
 * Activation turns the dry-run candidate into a private campaign the AI gateway
 * can serve, so play continues in a new conversation. It refuses anything the
 * reviewer did not approve as written:
 *
 *   - the import review must make the gate ready_for_activation;
 *   - the candidate checkpoint must match the digest the report pins;
 *   - the whole evidence chain, rebuilt from the archive now, must still produce
 *     the same report and the same world (apart from the fresh world ID).
 *
 * The checkpoint becomes revision 0 unchanged. Revision 1 adds no game state:
 * it registers every archived source document in the campaign's provenance and
 * writes the reconciled history, unresolved gaps, deferred mechanics and the
 * import's own record to the campaign ledger, each linked to its source. */
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { diagnoseTimeline } from "./diagnostics.js";
import { buildLegacyImportFromFiles, evaluateImportReview, parseImportReview } from "./legacy-import.js";
import type { LegacyImportReport } from "./legacy-import.js";
import { loadMechanicsConversion } from "./legacy-mechanics.js";
import { extractionDigest, loadLegacyReconciliation } from "./legacy-reconciliation.js";
import { readLegacyInventory } from "./legacy-sources.js";
import { inspectSnapshot } from "../saves/persistence/contracts.js";
import type { HistoryDraft, SourceDraft, TimelineRef } from "../saves/persistence/contracts.js";
import { newCampaignRef } from "../saves/persistence/identity.js";
import { SqliteCampaignRepository } from "../saves/persistence/sqlite-repository.js";
import type { WorldSnapshot } from "../saves/worldstate.js";
import { writeLocalCredentials } from "./service/local-setup.js";

const sha256 = (x: string | Uint8Array) => createHash("sha256").update(x).digest("hex");
const object = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
const canonicalJson = (x: unknown): string => Array.isArray(x) ? `[${x.map(canonicalJson).join(",")}]`
  : object(x) ? `{${Object.keys(x).filter(k => x[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${canonicalJson(x[k])}`).join(",")}}` : JSON.stringify(x);

export interface LegacyChainPaths {
  readonly archiveDir: string;
  readonly extraction: string;
  readonly reconciliation: string;
  readonly conversion: string;
  readonly manifest: string;
}
export interface LegacyActivationInput {
  readonly chain: LegacyChainPaths;
  /** The dry-run output: candidate-checkpoint.json and import-report.json. */
  readonly candidateDir: string;
  readonly review: string;
  /** A new directory for the live campaign. Never an existing one. */
  readonly outDir: string;
}
export interface LegacyActivationResult {
  readonly campaignId: string;
  readonly timelineId: string;
  readonly playerId: string;
  readonly revision: number;
  readonly dbPath: string;
  readonly authPath: string;
  readonly tokensPath: string;
  readonly sources: number;
  readonly ledgerRecords: number;
}

/** Everything activation checks before it writes anything. Throws with the reason it refuses. */
export function verifyLegacyCandidate(chain: LegacyChainPaths, candidateDir: string, reviewPath: string) {
  const checkpointJson = readFileSync(join(candidateDir, "candidate-checkpoint.json"), "utf8");
  const report = JSON.parse(readFileSync(join(candidateDir, "import-report.json"), "utf8")) as LegacyImportReport;
  const reviewBytes = readFileSync(reviewPath);
  const review = parseImportReview(JSON.parse(reviewBytes.toString("utf8")));
  if (review.campaign !== report.campaign) throw new Error("The review belongs to a different campaign.");
  const gate = evaluateImportReview(report, review);
  if (gate.status !== "ready_for_activation")
    throw new Error(`The import is ${gate.status}: ${gate.blockers.length} blocker(s), ${gate.pending.length} pending, ${gate.stale.length} stale, ${gate.rejected.length} rejected correction(s).`);
  if (sha256(checkpointJson) !== report.checkpointSha256) throw new Error("The candidate checkpoint is not the one the report describes.");

  const rebuilt = buildLegacyImportFromFiles(chain);
  const { checkpointSha256: _a, ...reported } = report, { checkpointSha256: _b, ...current } = rebuilt.report;
  if (canonicalJson(reported) !== canonicalJson(current))
    throw new Error("The archive, extraction, reconciliation, conversion or manifest has changed since the dry run. Run the dry run again and review it.");
  const candidate = JSON.parse(checkpointJson) as WorldSnapshot;
  const expected = structuredClone(rebuilt.snapshot);
  // A dry run mints a fresh world identity and records when it ran; everything else must be identical.
  expected.metadata.worldId = candidate.metadata.worldId;
  expected.metadata.createdAt = candidate.metadata.createdAt;
  if (!isDeepStrictEqual(candidate, JSON.parse(JSON.stringify(expected)))) throw new Error("The candidate checkpoint does not match what the evidence chain produces.");
  return { checkpointJson, report, review, reviewSha256: sha256(reviewBytes) };
}

/** The campaign ledger entries and source registrations that retain the evidence. */
export function legacyActivationRecords(chain: LegacyChainPaths, report: LegacyImportReport, reviewSha256: string, reviewers: readonly string[]) {
  const inventory = readLegacyInventory(chain.archiveDir);
  const history = loadLegacyReconciliation(chain.archiveDir, chain.extraction, chain.reconciliation);
  const plan = loadMechanicsConversion(chain.archiveDir, chain.extraction, chain.reconciliation, chain.conversion);
  const campaign = report.campaign;
  const sourceOf = (passageId: string) => `legacy-source:${passageId.slice(0, passageId.lastIndexOf(":"))}`;
  const importSource = `legacy-import:${campaign}`;
  const sources: SourceDraft[] = [
    ...inventory.sources.map(s => ({
      sourceId: `legacy-source:${s.id}`, locator: `legacy-archive:${campaign}/${s.file}`, contentDigest: s.sha256,
      sourceJson: JSON.stringify({ title: s.title, kind: s.kind, mediaType: s.mediaType, byteLength: s.byteLength, archivedAt: s.archivedAt,
        text: { origin: s.text.origin, sha256: s.text.sha256, passages: s.text.passages.length } }),
    })),
    { sourceId: importSource, locator: `legacy-import:${campaign}`, contentDigest: report.checkpointSha256,
      sourceJson: JSON.stringify({ chain: report.chain, extractionSha256: extractionDigest(readFileSync(chain.extraction)),
        reconciliationSha256: extractionDigest(readFileSync(chain.reconciliation)), reviewSha256, reviewers }) },
  ];
  const entity = new Map(report.entities.map(e => [e.identityId, e.entityId]));
  const subjects = (ids: readonly string[]) => [...new Set(ids.map(id => entity.get(id)).filter((x): x is string => x !== undefined))];
  const refs = (f: Readonly<Record<string, unknown>>) => Object.entries(f).filter(([k]) => k.endsWith("Ref") || k.endsWith("Refs"))
    .flatMap(([, v]) => Array.isArray(v) ? v as string[] : typeof v === "string" ? [v] : []);
  const visible = new Set(report.continuity.chronicle.entryIds);
  const excluded = new Set([...history.rejectedRecordIds, ...history.overruledRecordIds]);
  const common = { simulationTime: 0, correlationId: `legacy-activation:${report.checkpointSha256}` };
  const ledger: HistoryDraft[] = [{ ...common, kind: "knowledge", topic: "legacy.activation", sourceId: importSource,
    payloadJson: JSON.stringify({ campaign, resume: report.resume, chain: report.chain, corrections: report.corrections.map(c => ({ id: c.id, sha256: c.sha256 })),
      notImported: report.notImported }) }];
  for (const r of history.records) {
    if (excluded.has(r.id)) continue;
    ledger.push({ ...common, kind: r.kind === "dialogue" ? "dialogue" : "knowledge", topic: `legacy.${r.kind}`, sourceId: sourceOf(r.passageIds[0]!),
      entityIds: subjects([...refs(r.fields), ...(entity.has(r.id) ? [r.id] : [])]),
      payloadJson: JSON.stringify({ recordId: r.id, kind: r.kind, fields: r.fields, storyTime: r.storyTime ?? null, certainty: r.certainty,
        passageIds: r.passageIds, decisionIds: r.decisionIds, rememberedByPlayer: visible.has(r.id) }) });
  }
  for (const i of history.identities) {
    const e = entity.get(i.id);
    if (e) ledger.push({ ...common, kind: "knowledge", topic: "legacy.identity", sourceId: importSource, entityIds: [e],
      payloadJson: JSON.stringify({ identityId: i.id, kind: i.kind, names: i.names, recordIds: i.recordIds, ...(i.species && { species: i.species }) }) });
  }
  for (const u of history.unresolved)
    ledger.push({ ...common, kind: "knowledge", topic: "legacy.gap", sourceId: u.passageIds[0] ? sourceOf(u.passageIds[0]) : importSource,
      entityIds: subjects(u.recordIds), payloadJson: JSON.stringify({ decisionId: u.id, question: u.rationale, recordIds: u.recordIds, passageIds: u.passageIds }) });
  for (const d of plan.deferred)
    ledger.push({ ...common, kind: "knowledge", topic: "legacy.deferred-mechanic", sourceId: importSource,
      entityIds: subjects([d.subjectId]), payloadJson: JSON.stringify(d) });
  return { sources, ledger };
}

/** Create the live campaign. Writes nothing unless every check passes, and never into an existing directory. */
export async function activateLegacyCampaign(input: LegacyActivationInput): Promise<LegacyActivationResult> {
  const { checkpointJson, report, review, reviewSha256 } = verifyLegacyCandidate(input.chain, input.candidateDir, input.review);
  const { sources, ledger } = legacyActivationRecords(input.chain, report, reviewSha256, [...new Set(review.decisions.map(d => d.decidedBy))]);
  mkdirSync(input.outDir, { mode: 0o700 });
  const dbPath = join(input.outDir, "campaign.sqlite"), authPath = join(input.outDir, "auth.json"), tokensPath = join(input.outDir, "tokens.json");
  const scope: TimelineRef = newCampaignRef();
  let db: DatabaseSync | undefined, done = false;
  try {
    db = new DatabaseSync(dbPath);
    chmodSync(dbPath, 0o600);
    const repository = new SqliteCampaignRepository(db);
    const snapshot = inspectSnapshot(checkpointJson);
    await repository.initialize({ ...scope, name: `Legacy campaign ${report.campaign}`, snapshot });
    const committed = await repository.commit({ ...scope, expectedRevision: 0, commandId: `legacy-activation:${report.checkpointSha256}`,
      snapshot, history: ledger, sources });
    if (committed.status !== "committed") throw new Error(`Activation could not record its evidence (${committed.status}).`);
    const audit = await diagnoseTimeline(repository, scope);
    if (!audit.ready) throw new Error("The activated campaign failed its integrity audit.");
    writeLocalCredentials(authPath, tokensPath, scope, report.resume.playerEntityId, `legacy-${report.campaign}`);
    done = true;
    return { ...scope, playerId: report.resume.playerEntityId, revision: committed.checkpoint.revision, dbPath, authPath, tokensPath,
      sources: sources.length, ledgerRecords: ledger.length };
  } finally {
    db?.close();
    if (!done) rmSync(input.outDir, { recursive: true, force: true });
  }
}
