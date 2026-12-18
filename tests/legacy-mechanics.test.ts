import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { validateLegacyExtraction } from "../engine/legacy-extraction.js";
import { extractionDigest, reconcileLegacyHistory } from "../engine/legacy-reconciliation.js";
import { archivalMechanics, loadMechanicsConversion, parseMechanicsConversion, planMechanicsConversion, proposalDigest, resolveMechanicsTarget,
} from "../engine/legacy-mechanics.js";
import type { ConversionProposal } from "../engine/legacy-mechanics.js";
import { archiveLegacySource, createLegacyArchive } from "../engine/legacy-sources.js";

// Synthetic campaign stand-ins only; the real documents are never committed as fixtures.
const sheet = [
  "Rowan: Charisma 14. Talent: Keen Eye.",                              // p0001
  "Bramble the Turtwig: Level 12, 340 XP, knows Tackle and Razor Leaf.", // p0002
  "Bramble is tired: HP 30/45.",                                         // p0003
  "Bramble, now a Grotle, reached Level 18.",                            // p0004
  "Professor Elm runs the lab.",                                         // p0005
].join("\n\n") + "\n";
const ev = (passageId: string, quote: string) => [{ passageId, quote }];
const extraction = {
  version: 1, campaign: "campaign", extractedBy: "Test reviewer", nonHistoricalPassages: [],
  records: [
    { id: "rowan", kind: "character", certainty: "stated", fields: { name: "Rowan", recordedMechanics: ["Charisma 14", "Talent: Keen Eye"] },
      evidence: ev("sheet:p0001", "Rowan: Charisma 14. Talent: Keen Eye.") },
    { id: "elm", kind: "character", certainty: "stated", fields: { name: "Professor Elm" }, evidence: ev("sheet:p0005", "Professor Elm") },
    { id: "bramble", kind: "pokemon", certainty: "stated",
      fields: { species: "Turtwig", nickname: "Bramble", keeperRef: "rowan", recordedMechanics: ["Level 12", "340 XP", "Moves: Tackle, Razor Leaf", "HP 30/45"] },
      evidence: [...ev("sheet:p0002", "Level 12, 340 XP, knows Tackle and Razor Leaf"), ...ev("sheet:p0003", "HP 30/45")] },
    { id: "bramble-grotle", kind: "pokemon", certainty: "stated", fields: { species: "Grotle", nickname: "Bramble", recordedMechanics: ["Level 18"] },
      evidence: ev("sheet:p0004", "now a Grotle, reached Level 18") },
  ],
};
const reconciliationFile = (sha: string) => ({ version: 1, campaign: "campaign", extractionSha256: sha, reconciledBy: "Reviewer",
  decisions: [{ id: "evolved", type: "same_identity", recordIds: ["bramble", "bramble-grotle"], primaryId: "bramble", rationale: "Evolved." }] });

function setup() {
  const root = mkdtempSync(join(tmpdir(), "legacy-mechanics-"));
  const dir = join(root, "archive");
  createLegacyArchive(dir, "campaign", 6);
  const sheetPath = join(root, "sheet.md"); writeFileSync(sheetPath, sheet);
  archiveLegacySource(dir, { path: sheetPath, id: "sheet", title: "Character sheets", kind: "character_record", archivedAt: "2026-12-18T12:00:00.000Z" });
  const extractionBytes = Buffer.from(JSON.stringify(extraction));
  const extractionPath = join(root, "extraction.json"); writeFileSync(extractionPath, extractionBytes);
  const reconciliationBytes = Buffer.from(JSON.stringify(reconciliationFile(extractionDigest(extractionBytes))));
  const reconciliationPath = join(root, "reconciliation.json"); writeFileSync(reconciliationPath, reconciliationBytes);
  const { extraction: x, report } = validateLegacyExtraction(dir, extraction);
  const history = reconcileLegacyHistory(x, report, extractionDigest(extractionBytes), JSON.parse(reconciliationBytes.toString()));
  const rsha = extractionDigest(reconciliationBytes);
  const file = (proposals: ConversionProposal[], approvals: unknown[] = []) =>
    ({ version: 1, campaign: "campaign", reconciliationSha256: rsha, proposedBy: "Proposer", proposals, approvals });
  const plan = (proposals: ConversionProposal[], approvals: unknown[] = []) => planMechanicsConversion(history, rsha, file(proposals, approvals));
  return { root, dir, extractionPath, reconciliationPath, history, rsha, file, plan, done: () => rmSync(root, { recursive: true, force: true }) };
}
const approve = (p: ConversionProposal, decision = "approved", by = "Approver") => ({ proposalId: p.id, decision, decidedBy: by, proposalSha256: proposalDigest(p) });
const proposals: ConversionProposal[] = [
  { id: "bramble-energy", kind: "convert", subjectId: "bramble", mechanicIds: ["bramble:m4"], target: "pokemon.condition.energy", value: 67,
    method: "HP 30 of 45 → 67% energy", rationale: "Tiredness maps to energy, not health; the injury is not recorded." },
  { id: "bramble-maturity", kind: "convert", subjectId: "bramble", mechanicIds: ["bramble:m1", "bramble-grotle:m1"], target: "pokemon.maturity", value: 18,
    method: "Latest level 18 of 100 → maturity 18", rationale: "Level tracked growth; it has evolved once." },
  { id: "bramble-xp", kind: "convert", subjectId: "bramble", mechanicIds: ["bramble:m2"], target: "pokemon.experience", value: 340,
    method: "Carried over as-is", rationale: "Kept as accumulated experience." },
  { id: "bramble-tackle", kind: "convert", subjectId: "bramble", mechanicIds: ["bramble:m3"], target: "pokemon.capability.tackle", value: 2,
    method: "Known move → proficiency 2", rationale: "Used often in the campaign." },
  { id: "bramble-razor-leaf", kind: "convert", subjectId: "bramble", mechanicIds: ["bramble:m3"], target: "pokemon.capability.razor-leaf", value: 1,
    method: "Known move → proficiency 1", rationale: "Recently learned." },
  { id: "rowan-charisma", kind: "convert", subjectId: "rowan", mechanicIds: ["rowan:m1"], target: "character.attribute.charisma", value: 14,
    method: "Same scale", rationale: "The old sheet used the same six attributes." },
  { id: "rowan-talent", kind: "archive_only", subjectId: "rowan", mechanicIds: ["rowan:m2"], rationale: "No talent system exists or is planned." },
];

test("every recorded mechanic is archived verbatim under its merged identity", () => {
  const s = setup();
  try {
    const archive = archivalMechanics(s.history);
    assert.deepEqual(archive.map(m => [m.id, m.subjectId, m.text]), [
      ["rowan:m1", "rowan", "Charisma 14"], ["rowan:m2", "rowan", "Talent: Keen Eye"],
      ["bramble:m1", "bramble", "Level 12"], ["bramble:m2", "bramble", "340 XP"], ["bramble:m3", "bramble", "Moves: Tackle, Razor Leaf"],
      ["bramble:m4", "bramble", "HP 30/45"], ["bramble-grotle:m1", "bramble", "Level 18"],
    ]);
    assert.deepEqual(archive[6]!.passageIds, ["sheet:p0004"]);
  } finally { s.done(); }
});

test("nothing converts without proposals and approval", () => {
  const s = setup();
  try {
    const none = s.plan([]);
    assert.equal(none.status, "awaiting_review");
    assert.equal(none.open.filter(o => o.kind === "unproposed").length, 7);
    assert.deepEqual([none.applicable, none.deferred], [[], []]);
    const pending = s.plan(proposals);
    assert.ok(pending.open.every(o => o.kind === "pending_approval"));
    assert.equal(pending.open.length, proposals.length);
    assert.deepEqual([pending.applicable, pending.deferred, pending.archivedOnly], [[], [], []]);
  } finally { s.done(); }
});

test("approved proposals apply to supported state, defer for planned systems, and archive the rest", () => {
  const s = setup();
  try {
    const plan = s.plan(proposals, proposals.map(p => approve(p)));
    assert.equal(plan.status, "approved");
    assert.deepEqual(plan.applicable.map(v => [v.subjectId, v.target, v.value, v.approvedBy]), [["bramble", "pokemon.condition.energy", 67, "Approver"]]);
    assert.deepEqual(plan.deferred.map(v => [v.target, v.value, v.phase]), [
      ["pokemon.maturity", 18, "II.7.3"], ["pokemon.experience", 340, "II.7.3"], ["pokemon.capability.tackle", 2, "II.7.6"],
      ["pokemon.capability.razor-leaf", 1, "II.7.6"], ["character.attribute.charisma", 14, "II.8.1"]]);
    assert.deepEqual(plan.archivedOnly, ["rowan:m2"]);
    assert.equal(plan.archive.length, 7, "the archive keeps every mechanic, converted or not");
  } finally { s.done(); }
});

test("an edited proposal invalidates its approval; rejection reopens the mechanic", () => {
  const s = setup();
  try {
    const approvals = proposals.map(p => approve(p));
    const edited = proposals.map(p => p.id === "bramble-energy" ? { ...p, value: 90 } : p);
    const stale = s.plan(edited, approvals);
    assert.equal(stale.status, "awaiting_review");
    assert.deepEqual(stale.open.map(o => [o.kind, o.proposalId]), [["stale_approval", "bramble-energy"]]);
    assert.deepEqual(stale.applicable, []);
    const rejected = s.plan(proposals, [...approvals.filter(a => a.proposalId !== "bramble-xp"), approve(proposals[2]!, "rejected")]);
    assert.deepEqual(rejected.open.map(o => [o.kind, o.mechanicIds[0]]), [["no_approved_proposal", "bramble:m2"]]);
    // Key order and formatting do not change a proposal's digest.
    const reordered = JSON.parse(JSON.stringify(proposals[0], Object.keys(proposals[0]!).reverse()));
    assert.equal(proposalDigest(reordered), proposalDigest(proposals[0]!));
  } finally { s.done(); }
});

test("proposals must fit the target, the subject and the archived mechanics", () => {
  const s = setup();
  try {
    const refuse = (p: Partial<ConversionProposal> & { id?: string }, pattern: RegExp) =>
      assert.throws(() => s.plan([{ ...proposals[0]!, ...p } as ConversionProposal]), pattern);
    refuse({ value: 101 }, /whole number from 0 to 100/);
    refuse({ value: 66.7 } as never, /whole number/);
    refuse({ target: "pokemon.level" } as never, /unknown conversion target/);
    refuse({ target: "character.personality.courage" } as never, /applies to a character, not a pokemon/);
    refuse({ mechanicIds: ["rowan:m1"] }, /belongs to rowan, not bramble/);
    refuse({ mechanicIds: ["bramble:m9"] }, /unknown mechanic/);
    refuse({ subjectId: "bramble-grotle" }, /not a character or Pokémon identity/);
    refuse({ method: "" } as never, /method must be stated/);
    assert.throws(() => s.plan([proposals[0]!, { ...proposals[0]!, id: "again" }]), /already has a proposal/);
    assert.throws(() => s.plan([proposals[5]!, { ...proposals[6]!, mechanicIds: ["rowan:m1"] }]), /both for conversion and as archive only/);
    assert.throws(() => planMechanicsConversion(s.history, "0".repeat(64), s.file([])), /reconciliation has changed/);
    assert.throws(() => planMechanicsConversion(s.history, s.rsha, { ...s.file([]), campaign: "other" }), /different campaign/);
    assert.throws(() => parseMechanicsConversion(s.file([proposals[0]!], [approve(proposals[0]!), approve(proposals[0]!)])), /more than one decision/);
    assert.throws(() => parseMechanicsConversion(s.file([], [approve(proposals[0]!)])), /unknown proposal/);
  } finally { s.done(); }
});

test("the target catalog separates what the engine stores today from planned systems", () => {
  assert.deepEqual(resolveMechanicsTarget("pokemon.condition.energy"), { id: "pokemon.condition.energy", subject: "pokemon", status: "supported",
    min: 0, max: 100, description: "Companion condition (systems/companions.ts)." });
  assert.equal(resolveMechanicsTarget("character.skill.field-research")!.phase, "II.8.1");
  assert.equal(resolveMechanicsTarget("pokemon.condition.health"), undefined);
  assert.equal(resolveMechanicsTarget("character.attribute.luck"), undefined);
  assert.equal(resolveMechanicsTarget("pokemon.experience.extra"), undefined);
});

test("the whole chain loads from files", () => {
  const s = setup();
  try {
    const path = join(s.root, "conversion.json");
    writeFileSync(path, JSON.stringify(s.file(proposals, proposals.map(p => approve(p)))));
    assert.equal(loadMechanicsConversion(s.dir, s.extractionPath, s.reconciliationPath, path).status, "approved");
    writeFileSync(s.reconciliationPath, JSON.stringify(reconciliationFile(extractionDigest(Buffer.from(JSON.stringify(extraction)))), null, 2));
    assert.throws(() => loadMechanicsConversion(s.dir, s.extractionPath, s.reconciliationPath, path), /reconciliation has changed/);
  } finally { s.done(); }
});
