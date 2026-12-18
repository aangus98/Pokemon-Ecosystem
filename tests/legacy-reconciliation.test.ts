import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { validateLegacyExtraction } from "../engine/legacy-extraction.js";
import { extractionDigest, loadLegacyReconciliation, parseLegacyReconciliation, reconcileLegacyHistory } from "../engine/legacy-reconciliation.js";
import { archiveLegacySource, createLegacyArchive } from "../engine/legacy-sources.js";

// Synthetic campaign stand-ins only; the real documents are never committed as fixtures.
const session = [
  "May 29. Rowan arrived in Sandgem Town with his Turtwig, Bramble.",  // p0001
  "Professor Elm said, \"Meet me at the lab at nine tomorrow.\"",      // p0002
  "Rowan had 120 coins after buying rations.",                           // p0003
  "Later R. walked Bramble, now a Grotle, to the lake.",                 // p0004
  "A page torn from the journal.",                                       // p0005
].join("\n\n") + "\n";
const ledger = "Wallet on May 29: 150 coins.\n\nWallet on June 2: 90 coins.\n";
const when = "2026-12-18T12:00:00.000Z";
const ev = (passageId: string, quote: string) => [{ passageId, quote }];
const extractionDoc = () => ({
  version: 1, campaign: "campaign", extractedBy: "Test reviewer", nonHistoricalPassages: [],
  records: [
    { id: "rowan", kind: "character", certainty: "stated", fields: { name: "Rowan" }, evidence: ev("session-01:p0001", "Rowan arrived") },
    { id: "rowan-r", kind: "character", certainty: "stated", fields: { name: "R.", aliases: ["Rowan"] }, evidence: ev("session-01:p0004", "Later R. walked") },
    { id: "elm", kind: "character", certainty: "stated", fields: { name: "Professor Elm" }, evidence: ev("session-01:p0002", "Professor Elm said") },
    { id: "bramble", kind: "pokemon", certainty: "stated", fields: { species: "Turtwig", nickname: "Bramble", keeperRef: "rowan" }, evidence: ev("session-01:p0001", "his Turtwig, Bramble") },
    { id: "bramble-grotle", kind: "pokemon", certainty: "stated", fields: { species: "Grotle", nickname: "Bramble", keeperRef: "rowan-r" }, evidence: ev("session-01:p0004", "Bramble, now a Grotle") },
    { id: "lab-meeting", kind: "appointment", certainty: "inferred", rationale: "\"Tomorrow\" is spoken on May 29.",
      storyTime: { label: "nine tomorrow", date: "2026-05-30", time: "09:00" },
      fields: { summary: "Meet Elm at the lab.", status: "scheduled", participantRefs: ["rowan", "elm"] }, evidence: ev("session-01:p0002", "Meet me at the lab at nine tomorrow.") },
    { id: "lake-walk", kind: "appointment", certainty: "stated", storyTime: { label: "later" },
      fields: { summary: "Walk to the lake.", status: "kept", participantRefs: ["rowan-r", "bramble-grotle"] }, evidence: ev("session-01:p0004", "walked Bramble") },
    { id: "wallet-session", kind: "balance", certainty: "stated", storyTime: { label: "May 29", date: "2026-05-29" },
      fields: { holderRef: "rowan", amount: 120, currency: "coins" }, evidence: ev("session-01:p0003", "Rowan had 120 coins") },
    { id: "wallet-ledger", kind: "balance", certainty: "stated", storyTime: { label: "May 29", date: "2026-05-29" },
      fields: { holderRef: "rowan", amount: 150, currency: "coins" }, evidence: ev("ledger:p0001", "Wallet on May 29: 150 coins.") },
    { id: "wallet-june", kind: "balance", certainty: "stated", storyTime: { label: "June 2", date: "2026-06-02" },
      fields: { holderRef: "rowan-r", amount: 90, currency: "coins" }, evidence: ev("ledger:p0002", "Wallet on June 2: 90 coins.") },
    { id: "bond", kind: "relationship", certainty: "inferred", rationale: "They travel together.",
      fields: { fromRef: "bramble", toRef: "rowan", nature: "companion" }, evidence: ev("session-01:p0001", "his Turtwig, Bramble") },
  ],
});
type Doc = ReturnType<typeof extractionDoc>;

function setup(edit: (x: Doc) => void = () => {}) {
  const root = mkdtempSync(join(tmpdir(), "legacy-reconcile-"));
  const dir = join(root, "archive");
  createLegacyArchive(dir, "campaign", 6);
  for (const [name, content, id] of [["session.md", session, "session-01"], ["ledger.txt", ledger, "ledger"]] as const) {
    const path = join(root, name); writeFileSync(path, content);
    archiveLegacySource(dir, { path, id, title: id, kind: "notes", archivedAt: when });
  }
  const doc = extractionDoc(); edit(doc);
  const bytes = Buffer.from(JSON.stringify(doc));
  const extractionPath = join(root, "extraction.json");
  writeFileSync(extractionPath, bytes);
  const { extraction, report } = validateLegacyExtraction(dir, doc);
  const sha = extractionDigest(bytes);
  const reconcile = (decisions: unknown[], overrides: Record<string, unknown> = {}) =>
    reconcileLegacyHistory(extraction, report, sha, { version: 1, campaign: "campaign", extractionSha256: sha, reconciledBy: "Reviewer", decisions, ...overrides });
  return { root, dir, extractionPath, sha, extraction, reconcile, done: () => rmSync(root, { recursive: true, force: true }) };
}

const fullDecisions = () => [
  { id: "rowan-is-r", type: "same_identity", recordIds: ["rowan", "rowan-r"], primaryId: "rowan", rationale: "R. is how the journal abbreviates Rowan." },
  { id: "bramble-evolved", type: "same_identity", recordIds: ["bramble", "bramble-grotle"], primaryId: "bramble", rationale: "\"now a Grotle\": the same Pokémon after evolving." },
  { id: "trust-tomorrow", type: "accept_inference", recordId: "lab-meeting", rationale: "Spoken on May 29." },
  { id: "bond-ok", type: "accept_inference", recordId: "bond", rationale: "Consistent with the whole session." },
  { id: "ledger-wins", type: "prefer_value", recordIds: ["wallet-session", "wallet-ledger"], chosenId: "wallet-ledger", rationale: "The ledger was kept at the time; the session line is a recollection." },
  { id: "lake-date", type: "unresolved", recordIds: ["lake-walk"], passageIds: [], rationale: "When was the lake walk? The journal only says \"later\"." },
  { id: "torn-page", type: "unresolved", recordIds: [], passageIds: ["session-01:p0005"], rationale: "What did the torn page say?" },
];

test("without decisions every ambiguity stays open and nothing is merged or chosen", () => {
  const s = setup();
  try {
    const result = s.reconcile([]);
    assert.equal(result.status, "open");
    const kinds = result.openIssues.map(i => i.kind).sort();
    assert.deepEqual(kinds, ["conflicting_values", "undated_appointment", "undecided_alias", "undecided_alias",
      "unexamined_passage", "unreviewed_inference", "unreviewed_inference"]);
    assert.equal(result.identities.length, 5);
    assert.deepEqual(result.balances.map(b => [b.holderId, b.amount]).sort(), [["rowan", 150], ["rowan-r", 90]]);
    assert.equal(result.custody.bramble![0]!.keeperId, "rowan");
  } finally { s.done(); }
});

test("reviewer decisions merge identities, choose values and leave explicit gaps, without editing the extraction", () => {
  const s = setup();
  try {
    const before = structuredClone(s.extraction);
    const result = s.reconcile(fullDecisions());
    assert.equal(result.status, "reconciled");
    assert.deepEqual(result.openIssues, []);
    assert.deepEqual(result.unusedDecisionIds, []);
    const rowan = result.identities.find(i => i.id === "rowan")!;
    assert.deepEqual([rowan.recordIds, rowan.names, rowan.decisionIds], [["rowan", "rowan-r"], ["Rowan", "R."], ["rowan-is-r"]]);
    assert.deepEqual(result.identities.find(i => i.id === "bramble")!.species, ["Turtwig", "Grotle"]);
    assert.equal(result.identities.length, 3);
    // References now point at identities, with the deciding decisions recorded.
    const walk = result.records.find(r => r.id === "lake-walk")!;
    assert.deepEqual(walk.fields.participantRefs, ["rowan", "bramble"]);
    assert.deepEqual([...walk.decisionIds].sort(), ["bramble-evolved", "rowan-is-r"]);
    // Custody comes from the extraction; both records agree once the keepers are one person.
    assert.deepEqual(result.custody.bramble, [{ keeperId: "rowan", since: null, decisionId: null, basisRecordIds: ["bramble", "bramble-grotle"] }]);
    // The latest reliable dated balance, following the merged identity.
    assert.deepEqual(result.balances, [{ holderId: "rowan", currency: "coins", amount: 90, asOf: { date: "2026-06-02" }, recordId: "wallet-june" }]);
    assert.deepEqual(result.unresolved.map(u => u.id), ["lake-date", "torn-page"]);
    assert.equal(result.records.find(r => r.id === "lake-walk")!.storyTime!.date, undefined);
    assert.deepEqual(s.extraction, before);
  } finally { s.done(); }
});

test("merging aliases exposes new conflicts, and custody changes need explicit decisions", () => {
  const s = setup(x => { x.records[9]!.storyTime = { label: "May 29", date: "2026-05-29" }; });
  try {
    const merged = fullDecisions().filter(d => d.id !== "ledger-wins");
    const conflict = s.reconcile(merged).openIssues.find(i => i.kind === "conflicting_values")!;
    assert.deepEqual(conflict.recordIds, ["wallet-session", "wallet-ledger", "wallet-june"]);

    const noBrambleMerge = fullDecisions().filter(d => d.id !== "rowan-is-r");
    const custody = s.reconcile([...noBrambleMerge, { id: "r-distinct", type: "distinct_identities", recordIds: ["rowan", "rowan-r"], rationale: "R. is Rowan's rival." }]);
    assert.ok(custody.openIssues.some(i => i.kind === "conflicting_custody"));
    const handed = s.reconcile([...noBrambleMerge,
      { id: "r-distinct", type: "distinct_identities", recordIds: ["rowan", "rowan-r"], rationale: "R. is Rowan's rival." },
      { id: "bramble-rowan", type: "custody", pokemonId: "bramble", keeperId: "rowan", since: null, basisRecordIds: ["bramble"], rationale: "Starting companion." },
      { id: "bramble-traded", type: "custody", pokemonId: "bramble-grotle", keeperId: "rowan-r", since: { date: "2026-06-01" }, basisRecordIds: ["bramble-grotle"], rationale: "R. walks Bramble later." },
      { id: "wallets", type: "unresolved", recordIds: ["wallet-session", "wallet-ledger"], passageIds: [], rationale: "Which May 29 balance is right?" },
    ]);
    assert.ok(!handed.openIssues.some(i => i.kind === "conflicting_custody" || i.kind === "conflicting_values"));
    assert.deepEqual(handed.custody.bramble!.map(p => [p.keeperId, p.since?.date ?? null]), [["rowan", null], ["rowan-r", "2026-06-01"]]);
    assert.deepEqual(handed.unusedDecisionIds, []);
  } finally { s.done(); }
});

test("dating and rejection close issues; decisions that no longer apply are listed", () => {
  const s = setup();
  try {
    const result = s.reconcile([...fullDecisions().filter(d => d.id !== "lake-date" && d.id !== "bond-ok"),
      { id: "lake-dated", type: "date_record", recordId: "lake-walk", date: "2026-06-01", time: "17:00", rationale: "The next entry is dated June 1." },
      { id: "drop-bond", type: "reject_record", recordId: "bond", rationale: "Too speculative." },
      { id: "stale-pref", type: "prefer_value", recordIds: ["wallet-june", "wallet-session"], chosenId: "wallet-june", rationale: "Left over." }].filter(d => d.id !== "ledger-wins"));
    assert.ok(result.openIssues.every(i => i.kind === "conflicting_values"));
    const walk = result.records.find(r => r.id === "lake-walk")!;
    assert.deepEqual([walk.storyTime, walk.decisionIds.includes("lake-dated")], [{ label: "later", date: "2026-06-01", time: "17:00" }, true]);
    assert.deepEqual(result.rejectedRecordIds, ["bond"]);
    assert.ok(!result.records.some(r => r.id === "bond"));
    assert.deepEqual(result.unusedDecisionIds, ["stale-pref"]);
  } finally { s.done(); }
});

test("decisions inconsistent with the evidence are refused", () => {
  const s = setup();
  try {
    const refuse = (decisions: unknown[], pattern: RegExp) => assert.throws(() => s.reconcile(decisions), pattern);
    const d = (extra: Record<string, unknown>) => ({ id: "dx", rationale: "Because.", ...extra });
    refuse([d({ type: "same_identity", recordIds: ["rowan", "bramble"], primaryId: "rowan" })], /same kind/);
    refuse([d({ type: "same_identity", recordIds: ["rowan", "wallet-june"], primaryId: "rowan" })], /balance, not a character/);
    refuse([fullDecisions()[0], d({ type: "distinct_identities", recordIds: ["rowan", "rowan-r"] })], /also merged/);
    refuse([d({ type: "accept_inference", recordId: "rowan" })], /stated, not inferred/);
    refuse([d({ type: "date_record", recordId: "wallet-june", date: "2026-06-03" })], /already dated/);
    refuse([d({ type: "reject_record", recordId: "wallet-ledger" }), { ...fullDecisions()[4], id: "p2" }], /rejected and cannot be relied on/);
    refuse([d({ type: "reject_record", recordId: "elm" })], /refers to rejected record elm/);
    refuse([d({ type: "same_identity", recordIds: ["bramble", "rowan"], primaryId: "rowan" })], /same kind/);
    refuse([d({ type: "custody", pokemonId: "rowan", keeperId: "rowan", since: null, basisRecordIds: ["rowan"] })], /not a pokemon/);
    refuse([d({ type: "unresolved", recordIds: ["ghost"], passageIds: [] })], /unknown record ghost/);
    refuse([d({ type: "unresolved", recordIds: [], passageIds: ["session-01:p0099"] })], /unknown passage/);
    assert.throws(() => s.reconcile([], { campaign: "other" }), /different campaign/);
    assert.throws(() => s.reconcile([], { extractionSha256: "0".repeat(64) }), /extraction has changed/);
  } finally { s.done(); }
});

test("a relationship cannot collapse into one party by merging identities", () => {
  const s = setup(x => { x.records.push({ id: "rivalry", kind: "relationship", certainty: "stated",
    fields: { fromRef: "rowan", toRef: "rowan-r", nature: "rival" }, evidence: ev("session-01:p0004", "Later R. walked") } as never); });
  try {
    assert.throws(() => s.reconcile([fullDecisions()[0]]), /only one party/);
  } finally { s.done(); }
});

test("every decision is structurally checked and needs a rationale", () => {
  const ok = { version: 1, campaign: "campaign", extractionSha256: "a".repeat(64), reconciledBy: "Reviewer", decisions: fullDecisions() };
  assert.equal(parseLegacyReconciliation(ok).decisions.length, 7);
  const bad = (f: (x: any) => void, pattern: RegExp) => { const x = structuredClone(ok) as any; f(x); assert.throws(() => parseLegacyReconciliation(x), pattern); };
  bad(x => { delete x.decisions[0].rationale; }, /missing rationale/);
  bad(x => { x.decisions[0].primaryId = "elm"; }, /invalid primaryId/);
  bad(x => { x.decisions[4].chosenId = "elm"; }, /invalid chosenId/);
  bad(x => { x.decisions[1].id = "rowan-is-r"; }, /duplicate decision/);
  bad(x => { x.decisions[0].type = "merge"; }, /decision type/);
  bad(x => { x.decisions[5].recordIds = []; }, /invalid references/);
  bad(x => { x.decisions[0].confidence = 1; }, /unexpected confidence/);
});

test("files load together through the operator path", () => {
  const s = setup();
  try {
    const path = join(s.root, "reconciliation.json");
    writeFileSync(path, JSON.stringify({ version: 1, campaign: "campaign", extractionSha256: s.sha, reconciledBy: "Reviewer", decisions: fullDecisions() }));
    assert.equal(loadLegacyReconciliation(s.dir, s.extractionPath, path).status, "reconciled");
    writeFileSync(s.extractionPath, JSON.stringify(extractionDoc(), null, 2));
    assert.throws(() => loadLegacyReconciliation(s.dir, s.extractionPath, path), /extraction has changed/);
  } finally { s.done(); }
});
