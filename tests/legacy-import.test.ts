import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { atlasEntityId } from "../engine/geography.js";
import { buildLegacyImportFromFiles, evaluateImportReview } from "../engine/legacy-import.js";
import type { LegacyImportReport } from "../engine/legacy-import.js";
import { proposalDigest } from "../engine/legacy-mechanics.js";
import type { ConversionProposal } from "../engine/legacy-mechanics.js";
import { extractionDigest } from "../engine/legacy-reconciliation.js";
import { archiveLegacySource, createLegacyArchive } from "../engine/legacy-sources.js";
import { WorldState } from "../saves/worldstate.js";

// Synthetic campaign stand-ins only; the real documents are never committed as fixtures.
const session = [
  "May 29. Rowan arrived in Sandgem Town with his Turtwig, Bramble.",  // p0001
  "Professor Elm said, \"Meet me at my lab at nine tomorrow.\"",       // p0002
  "Rowan had 120 coins and three Oran Berries.",                         // p0003
  "Bramble is tired (HP 30/45) and hungry.",                             // p0004
  "Elm's Lab sits at the edge of Sandgem.",                              // p0005
].join("\n\n") + "\n";
const ledger = "Wallet on May 29: 150 coins.\n\nWallet on May 30 at 07:00: 95 coins.\n\nWallet on June 4: 60 coins.\n";
const ev = (passageId: string, quote: string) => [{ passageId, quote }];
type Rec = Record<string, unknown>;
const baseRecords = (): Rec[] => [
  { id: "rowan", kind: "character", certainty: "stated", fields: { name: "Rowan" }, evidence: ev("session:p0001", "Rowan arrived") },
  { id: "elm", kind: "character", certainty: "stated", fields: { name: "Professor Elm", role: "professor" }, evidence: ev("session:p0002", "Professor Elm said") },
  { id: "sandgem", kind: "location", certainty: "stated", fields: { name: "Sandgem Town", region: "Sinnoh" }, evidence: ev("session:p0001", "Sandgem Town") },
  { id: "lab", kind: "location", certainty: "stated", fields: { name: "Elm's Lab", withinRef: "sandgem" }, evidence: ev("session:p0005", "Elm's Lab sits at the edge of Sandgem.") },
  { id: "bramble", kind: "pokemon", certainty: "stated", fields: { species: "Turtwig", nickname: "Bramble", keeperRef: "rowan", recordedMechanics: ["HP 30/45", "hungry"] },
    evidence: [...ev("session:p0001", "his Turtwig, Bramble"), ...ev("session:p0004", "Bramble is tired (HP 30/45) and hungry.")] },
  { id: "arrival", kind: "event", certainty: "stated", storyTime: { label: "May 29", date: "2026-05-29" },
    fields: { summary: "Rowan arrives in Sandgem.", participantRefs: ["rowan", "bramble"], locationRef: "sandgem" }, evidence: ev("session:p0001", "May 29. Rowan arrived") },
  { id: "lab-meeting", kind: "appointment", certainty: "inferred", rationale: "\"Tomorrow\" is spoken on May 29.",
    storyTime: { label: "nine tomorrow", date: "2026-05-30", time: "09:00" },
    fields: { summary: "Meet Elm at his lab.", status: "scheduled", participantRefs: ["rowan", "elm"], locationRef: "lab" }, evidence: ev("session:p0002", "Meet me at my lab at nine tomorrow.") },
  { id: "wallet-session", kind: "balance", certainty: "stated", storyTime: { label: "May 29", date: "2026-05-29" },
    fields: { holderRef: "rowan", amount: 120, currency: "coins" }, evidence: ev("session:p0003", "Rowan had 120 coins") },
  { id: "wallet-ledger", kind: "balance", certainty: "stated", storyTime: { label: "May 29", date: "2026-05-29" },
    fields: { holderRef: "rowan", amount: 150, currency: "coins" }, evidence: ev("ledger:p0001", "Wallet on May 29: 150 coins.") },
  { id: "wallet-morning", kind: "balance", certainty: "stated", storyTime: { label: "May 30 at 07:00", date: "2026-05-30", time: "07:00" },
    fields: { holderRef: "rowan", amount: 95, currency: "coins" }, evidence: ev("ledger:p0002", "Wallet on May 30 at 07:00: 95 coins.") },
  { id: "wallet-june", kind: "balance", certainty: "stated", storyTime: { label: "June 4", date: "2026-06-04" },
    fields: { holderRef: "rowan", amount: 60, currency: "coins" }, evidence: ev("ledger:p0003", "Wallet on June 4: 60 coins.") },
  { id: "berries", kind: "inventory", certainty: "stated", storyTime: { label: "May 29", date: "2026-05-29" },
    fields: { holderRef: "rowan", item: "Oran Berry", quantity: 3 }, evidence: ev("session:p0003", "three Oran Berries") },
];
const baseDecisions = () => [
  { id: "tomorrow", type: "accept_inference", recordId: "lab-meeting", rationale: "Spoken on May 29." },
  { id: "ledger-wins", type: "prefer_value", recordIds: ["wallet-session", "wallet-ledger"], chosenId: "wallet-ledger", rationale: "The ledger was kept at the time." },
];
const baseProposals = (): ConversionProposal[] => [
  { id: "energy", kind: "convert", subjectId: "bramble", mechanicIds: ["bramble:m1"], target: "pokemon.condition.energy", value: 67,
    method: "HP 30 of 45 → 67", rationale: "Tiredness is energy." },
  { id: "nutrition", kind: "convert", subjectId: "bramble", mechanicIds: ["bramble:m2"], target: "pokemon.condition.nutrition", value: 40,
    method: "\"hungry\" → 40", rationale: "Hungry but not starving." },
];
const baseManifest = () => ({
  version: 1, campaign: "campaign", conversionSha256: "", preparedBy: "Preparer",
  resume: { at: "2026-05-30T08:00:00Z", basisRecordIds: ["wallet-morning", "lab-meeting"], rationale: "The last ledger entry is 07:00; the lab meeting is at nine." },
  player: { identityId: "rowan", locationId: "lab", basisRecordIds: ["lab-meeting"], rationale: "He waits at the lab." },
  locations: [
    { identityId: "sandgem", atlasPlaceId: "settlement:sinnoh:sandgem-town" },
    { identityId: "lab", originalWithin: "sandgem", slug: "elms-lab", kind: "landmark" },
  ],
  placements: [
    { identityId: "bramble", locationId: "lab", basisRecordIds: ["arrival"], rationale: "Travels with Rowan." },
    { identityId: "elm", locationId: "lab", basisRecordIds: ["lab-meeting"], rationale: "Host of the meeting." },
  ],
  companions: [{ pokemonId: "bramble", rationItem: "Oran Berry", basisRecordIds: ["arrival"], rationale: "His only Pokémon." }],
});
type Manifest = ReturnType<typeof baseManifest>;

function build(edit: { records?: (r: Rec[]) => void; decisions?: (d: Rec[]) => void; proposals?: (p: ConversionProposal[]) => void;
  manifest?: (m: Manifest) => void; expectedSources?: number } = {}) {
  const root = mkdtempSync(join(tmpdir(), "legacy-import-"));
  try {
    const dir = join(root, "archive");
    createLegacyArchive(dir, "campaign", edit.expectedSources ?? 2);
    for (const [name, content, id] of [["session.md", session, "session"], ["ledger.txt", ledger, "ledger"]] as const) {
      const path = join(root, name); writeFileSync(path, content);
      archiveLegacySource(dir, { path, id, title: id, kind: "notes", archivedAt: "2026-12-18T12:00:00.000Z" });
    }
    const write = (name: string, value: unknown) => { const path = join(root, name); const bytes = Buffer.from(JSON.stringify(value)); writeFileSync(path, bytes); return { path, sha: extractionDigest(bytes) }; };
    const records = baseRecords(); edit.records?.(records);
    const extraction = write("extraction.json", { version: 1, campaign: "campaign", extractedBy: "Extractor", nonHistoricalPassages: [], records });
    const decisions = baseDecisions() as Rec[]; edit.decisions?.(decisions);
    const reconciliation = write("reconciliation.json", { version: 1, campaign: "campaign", extractionSha256: extraction.sha, reconciledBy: "Reviewer", decisions });
    const proposals = baseProposals(); edit.proposals?.(proposals);
    const conversion = write("conversion.json", { version: 1, campaign: "campaign", reconciliationSha256: reconciliation.sha, proposedBy: "Proposer", proposals,
      approvals: proposals.map(p => ({ proposalId: p.id, decision: "approved", decidedBy: "Owner", proposalSha256: proposalDigest(p) })) });
    const m = baseManifest(); m.conversionSha256 = conversion.sha; edit.manifest?.(m);
    const manifest = write("manifest.json", m);
    return buildLegacyImportFromFiles({ archiveDir: dir, extraction: extraction.path, reconciliation: reconciliation.path, conversion: conversion.path, manifest: manifest.path });
  } finally { rmSync(root, { recursive: true, force: true }); }
}
const approveAll = (r: LegacyImportReport) => ({ version: 1, campaign: "campaign",
  decisions: r.corrections.map(c => ({ correctionId: c.id, correctionSha256: c.sha256, decision: "approved", decidedBy: "Owner" })) });
const entity = (r: LegacyImportReport, identityId: string) => r.entities.find(e => e.identityId === identityId)!;

test("the dry run builds an audited, restorable candidate at the resume point", () => {
  const { report, snapshot, checkpointJson } = build();
  assert.deepEqual(report.blockers, []);
  assert.equal(report.status, "needs_review");
  assert.deepEqual(report.diagnostics.filter(d => d.severity === "blocker"), []);
  const world = WorldState.fromSnapshot(JSON.parse(checkpointJson));
  assert.equal(world.getCurrentDate().toISOString(), "2026-05-30T08:00:00.000Z");
  const rowan = entity(report, "rowan"), lab = entity(report, "lab");
  assert.equal(world.getPlayerId(), rowan.entityId);
  assert.equal(world.getPlayer()!.locationId, lab.entityId);
  assert.equal(world.entities.get(lab.entityId)!.locationId, atlasEntityId("settlement:sinnoh:sandgem-town"));
  assert.equal(entity(report, "sandgem").entityId, atlasEntityId("settlement:sinnoh:sandgem-town"));
  // The latest preferred balance at or before resume: 07:00 that morning, not the June entry or overruled values.
  assert.equal(world.economy.getWallet(rowan.entityId).balance, 95);
  assert.deepEqual(report.wallets[0]!.inventory.map(i => [i.item, i.quantity]), [["Oran Berry", 3]]);
  assert.deepEqual(report.notImported.filter(n => n.recordId.startsWith("wallet")).map(n => [n.recordId, n.reason]).sort(),
    [["wallet-june", "Dated after the resume point."], ["wallet-ledger", "Superseded by a later record."]]);
  const companion = world.companions.getCondition(entity(report, "bramble").entityId)!;
  assert.deepEqual([companion.handlerId, companion.energy, companion.nutrition, companion.travelsWithHandler], [rowan.entityId, 67, 40, true]);
  assert.deepEqual(report.continuity.appointments.map(a => [a.recordId, a.timing, a.time]), [["lab-meeting", "upcoming", "09:00"]]);
  assert.deepEqual(report.continuity.historyOnly, { event: 1 });
  assert.equal(world.entities.get(entity(report, "elm").entityId)!.locationId, lab.entityId);
  assert.equal(snapshot.metadata.name, "Legacy campaign campaign");
});

test("every consequential judgement is a correction that must be approved as written", () => {
  const { report } = build();
  assert.deepEqual(report.corrections.map(c => c.id).sort(),
    ["companion:bramble", "original_place:lab", "placement:bramble", "placement:elm", "player_records", "resume_point"]);
  assert.equal(evaluateImportReview(report, { version: 1, campaign: "campaign", decisions: [] }).status, "needs_review");
  assert.equal(evaluateImportReview(report, approveAll(report)).status, "ready_for_activation");
  // Same inputs, same corrections and entity identities.
  const again = build().report;
  assert.deepEqual(again.corrections.map(c => c.sha256), report.corrections.map(c => c.sha256));
  assert.deepEqual(again.entities, report.entities);
  // Changing a judgement makes its earlier approval stale.
  const moved = build({ manifest: m => { m.placements[1]!.rationale = "Elm is waiting early."; } }).report;
  const gate = evaluateImportReview(moved, approveAll(report));
  assert.deepEqual([gate.status, gate.stale], ["needs_review", ["placement:elm"]]);
  const rejected = approveAll(report);
  rejected.decisions[0]!.decision = "rejected";
  assert.equal(evaluateImportReview(report, rejected).status, "rejected");
  const fewer = build({ manifest: m => { m.placements = m.placements.slice(0, 1); } }).report;
  assert.deepEqual(evaluateImportReview(fewer, approveAll(report)).obsolete, ["placement:elm"]);
});

test("missing facts stay unknown instead of being invented", () => {
  const { report } = build({
    manifest: m => { m.companions = []; m.placements = []; m.resume.basisRecordIds = ["lab-meeting"]; },
    records: r => {
      r.splice(r.findIndex(x => x.id === "wallet-morning"), 1);
      r.push({ id: "camp", kind: "location", certainty: "stated", fields: { name: "Jubilife City" }, evidence: ev("session:p0005", "edge of Sandgem") });
      r.push({ id: "tents", kind: "inventory", certainty: "stated", storyTime: { label: "May 29", date: "2026-05-29" },
        fields: { holderRef: "camp", item: "Tent", quantity: 2 }, evidence: ev("session:p0005", "edge of Sandgem") });
      r.push({ id: "elm-purse", kind: "balance", certainty: "stated", fields: { holderRef: "elm", amount: 500, currency: "coins" }, evidence: ev("session:p0002", "Professor Elm") });
    },
    decisions: d => { d.push({ id: "camp-location", type: "unresolved", recordIds: ["camp"], passageIds: [], rationale: "Where is the camp exactly?" }); },
  });
  assert.equal(entity(report, "elm").locationEntityId, null, "an unplaced NPC has no invented location");
  assert.equal(entity(report, "bramble").locationEntityId, null);
  assert.ok(report.notImported.some(n => n.recordId === "elm-purse" && /Undated/.test(n.reason)));
  assert.ok(report.notImported.some(n => n.recordId === "camp" && /no atlas binding/.test(n.reason)));
  assert.deepEqual(report.bindingSuggestions, [{ identityId: "camp", atlasPlaceId: "settlement:sinnoh:jubilife-city" }]);
  assert.ok(report.corrections.some(c => c.id === "not_representable:tents"));
  assert.equal(report.wallets[0]!.balance, 150, "the preferred May 29 ledger value");
  assert.deepEqual(report.continuity.unresolved.map(u => u.question), ["Where is the camp exactly?"]);
});

test("a player without a recorded balance gets no invented wallet", () => {
  const { report, checkpointJson } = build({
    records: r => { for (const id of ["wallet-session", "wallet-ledger", "wallet-morning", "wallet-june"]) r.splice(r.findIndex(x => x.id === id), 1); },
    decisions: d => { d.splice(d.findIndex(x => x.id === "ledger-wins"), 1); },
    manifest: m => { m.companions = []; m.resume.basisRecordIds = ["lab-meeting"]; },
  });
  assert.ok(report.corrections.some(c => c.id === "no_player_wallet"));
  assert.ok(report.corrections.some(c => c.id === "not_representable:inventory:rowan"));
  const world = WorldState.fromSnapshot(JSON.parse(checkpointJson));
  assert.deepEqual(report.wallets, []);
  assert.deepEqual(JSON.parse(checkpointJson).economy?.wallets ?? [], []);
  assert.equal(world.getPlayerId(), entity(report, "rowan").entityId);
});

test("unmet prerequisites block activation whatever is reviewed", () => {
  const incomplete = build({ expectedSources: 3 }).report;
  assert.equal(incomplete.status, "blocked");
  assert.match(incomplete.blockers[0]!, /archive is incomplete: 2 of 3/);
  assert.equal(evaluateImportReview(incomplete, approveAll(incomplete)).status, "blocked");
  const noNutrition = build({ proposals: p => { p.pop(); } }).report;
  assert.ok(noNutrition.blockers.some(b => /energy and nutrition need approved conversions/.test(b)));
  const noRation = build({ manifest: m => { m.companions[0]!.rationItem = "Poffin"; } }).report;
  assert.ok(noRation.blockers.some(b => /"Poffin" is not in the player's imported inventory/.test(b)));
  const apart = build({ manifest: m => { m.placements[0]!.locationId = "sandgem"; } }).report;
  assert.ok(apart.blockers.some(b => /must be placed with the player/.test(b)));
  const open = build({ decisions: d => { d.splice(0, 1); } }).report;
  assert.ok(open.blockers.some(b => /Reconciliation has 1 open issue/.test(b)));
});

test("a manifest that contradicts reconciled history is refused", () => {
  const refuse = (manifest: (m: Manifest) => void, pattern: RegExp) => assert.throws(() => build({ manifest }), pattern);
  refuse(m => { m.player.identityId = "sandgem"; }, /not a character identity/);
  refuse(m => { m.player.locationId = "elm"; }, /not a location identity/);
  refuse(m => { m.locations = m.locations.slice(0, 1); }, /not bound to the atlas or an original place/);
  refuse(m => { m.locations[0] = { identityId: "sandgem", atlasPlaceId: "settlement:sinnoh:atlantis" }; }, /not in the atlas/);
  refuse(m => { m.locations.reverse(); }, /neither an atlas place nor an earlier binding/);
  refuse(m => { m.resume.basisRecordIds = ["nothing-here"]; }, /not in reconciled history/);
  refuse(m => { m.resume.at = "2026-02-30T08:00:00Z"; }, /not a real calendar time/);
  refuse(m => { m.placements.push({ ...m.placements[0]! }); }, /duplicate placement/);
  refuse(m => { m.conversionSha256 = "0".repeat(64); }, /conversion plan has changed/);
  assert.throws(() => build({ records: r => { (r.find(x => x.id === "bramble")!.fields as Rec).keeperRef = "elm"; } }), /not in Rowan's custody/);
});

test("approved personality conversions shape NPC profiles; the player's is kept as history", () => {
  const { report, checkpointJson } = build({
    records: r => { (r.find(x => x.id === "elm")!.fields as Rec).recordedMechanics = ["Patient teacher"]; (r.find(x => x.id === "rowan")!.fields as Rec).recordedMechanics = ["Brave"]; },
    proposals: p => {
      p.push({ id: "elm-patience", kind: "convert", subjectId: "elm", mechanicIds: ["elm:m1"], target: "character.personality.patience", value: 80, method: "\"Patient\" → 80", rationale: "Described so." });
      p.push({ id: "rowan-courage", kind: "convert", subjectId: "rowan", mechanicIds: ["rowan:m1"], target: "character.personality.courage", value: 70, method: "\"Brave\" → 70", rationale: "Described so." });
    },
  });
  const world = WorldState.fromSnapshot(JSON.parse(checkpointJson));
  const profile = world.entities.get(entity(report, "elm").entityId)!.npcProfile!;
  assert.deepEqual([profile.role, profile.personality.patience], ["professor", 80]);
  assert.ok(report.notImported.some(n => n.recordId === "rowan-courage"));
  assert.ok(report.appliedMechanics.some(a => a.proposalId === "elm-patience"));
});
