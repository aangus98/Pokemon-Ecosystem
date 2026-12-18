import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { LegacyHistory, parseLegacyExtraction, validateLegacyExtraction } from "../engine/legacy-extraction.js";
import { archiveLegacySource, createLegacyArchive } from "../engine/legacy-sources.js";

// Synthetic campaign stand-ins only; the real documents are never committed as fixtures.
const session = [
  "May 29. Rowan arrived in Sandgem Town with his Turtwig, Bramble.", // p0001
  "Professor Elm said, \"Meet me at the lab at nine tomorrow.\"",     // p0002
  "Rowan had 120 coins after buying rations.",                          // p0003
  "(Out of character: snack break.)",                                    // p0004
  "Bramble is Level 12 with 340 XP.",                                    // p0005
].join("\n\n") + "\n";
const ledger = "Wallet on May 29: 150 coins.\n\nTwo Potions in the bag.\n";
const when = "2026-12-18T12:00:00.000Z";

function archive() {
  const root = mkdtempSync(join(tmpdir(), "legacy-extract-"));
  const dir = join(root, "archive");
  createLegacyArchive(dir, "campaign", 6);
  const put = (name: string, content: string, id: string) => {
    const path = join(root, name); writeFileSync(path, content);
    archiveLegacySource(dir, { path, id, title: id, kind: "notes", archivedAt: when });
  };
  put("session.md", session, "session-01");
  put("ledger.txt", ledger, "ledger");
  return { dir, done: () => rmSync(root, { recursive: true, force: true }) };
}
const ev = (passageId: string, quote: string) => [{ passageId, quote }];
const base = () => ({
  version: 1, campaign: "campaign", extractedBy: "Test reviewer", nonHistoricalPassages: ["session-01:p0004"],
  records: [
    { id: "rowan", kind: "character", certainty: "stated", fields: { name: "Rowan" }, evidence: ev("session-01:p0001", "Rowan arrived in Sandgem Town") },
    { id: "elm", kind: "character", certainty: "stated", fields: { name: "Professor Elm", role: "professor" }, evidence: ev("session-01:p0002", "Professor Elm said") },
    { id: "sandgem", kind: "location", certainty: "stated", fields: { name: "Sandgem Town", region: "Sinnoh" }, evidence: ev("session-01:p0001", "Sandgem Town") },
    { id: "bramble", kind: "pokemon", certainty: "stated", fields: { species: "Turtwig", nickname: "Bramble", keeperRef: "rowan", recordedMechanics: ["Level 12", "340 XP"] },
      evidence: [...ev("session-01:p0001", "his Turtwig, Bramble"), ...ev("session-01:p0005", "Bramble is Level 12 with 340 XP.")] },
    { id: "arrival", kind: "event", certainty: "stated", storyTime: { label: "May 29", date: "2026-05-29" },
      fields: { summary: "Rowan arrives in Sandgem with Bramble.", participantRefs: ["rowan", "bramble"], locationRef: "sandgem" },
      evidence: ev("session-01:p0001", "May 29. Rowan arrived in Sandgem Town") },
    { id: "lab-meeting", kind: "appointment", certainty: "inferred", rationale: "\"Tomorrow\" is spoken on May 29.",
      storyTime: { label: "nine tomorrow", date: "2026-05-30", time: "09:00" },
      fields: { summary: "Meet Elm at the lab.", status: "scheduled", participantRefs: ["rowan", "elm"] }, evidence: ev("session-01:p0002", "Meet me at the lab at nine tomorrow.") },
    { id: "elm-invite", kind: "dialogue", certainty: "stated", fields: { speakerRef: "elm", listenerRefs: ["rowan"], utterance: "Meet me at the lab at nine tomorrow." },
      evidence: ev("session-01:p0002", "Professor Elm said, \"Meet me at the lab at nine tomorrow.\"") },
    { id: "wallet-session", kind: "balance", certainty: "stated", storyTime: { label: "May 29", date: "2026-05-29" },
      fields: { holderRef: "rowan", amount: 120, currency: "coins" }, evidence: ev("session-01:p0003", "Rowan had 120 coins") },
    { id: "wallet-ledger", kind: "balance", certainty: "stated", storyTime: { label: "May 29", date: "2026-05-29" },
      fields: { holderRef: "rowan", amount: 150, currency: "Coins" }, evidence: ev("ledger:p0001", "Wallet on May 29: 150 coins.") },
    { id: "potions", kind: "inventory", certainty: "stated", fields: { holderRef: "rowan", item: "Potion", quantity: 2 }, evidence: ev("ledger:p0002", "Two Potions in the bag.") },
    { id: "trust", kind: "relationship", certainty: "inferred", rationale: "Travelling companions.", fields: { fromRef: "bramble", toRef: "rowan", nature: "companion" },
      evidence: ev("session-01:p0001", "his Turtwig, Bramble") },
  ],
});
type Doc = ReturnType<typeof base>;
const mutate = (f: (x: any) => void): Doc => { const x = structuredClone(base()); f(x); return x; };

test("a fully cited extraction validates and reports coverage and every kind", () => {
  const a = archive();
  try {
    const { report } = validateLegacyExtraction(a.dir, base());
    assert.equal(report.status, "extracted");
    assert.deepEqual(report.passages, { total: 7, cited: 6, nonHistorical: 1, uncovered: 0 });
    assert.equal(report.records.character, 2);
    assert.equal(report.records.balance, 2);
  } finally { a.done(); }
});

test("evidence must be a verbatim excerpt of a real archived passage", () => {
  const a = archive();
  try {
    assert.throws(() => validateLegacyExtraction(a.dir, mutate(x => { x.records[0].evidence[0].quote = "Rowan arrived in Jubilife"; })), /does not appear in session-01:p0001/);
    assert.throws(() => validateLegacyExtraction(a.dir, mutate(x => { x.records[0].evidence[0].passageId = "session-01:p0042"; })), /Unknown legacy passage/);
    assert.throws(() => validateLegacyExtraction(a.dir, mutate(x => { x.records[0].evidence = []; })), /evidence is required/);
    assert.throws(() => validateLegacyExtraction(a.dir, mutate(x => { x.campaign = "other"; })), /different campaign/);
    assert.throws(() => validateLegacyExtraction(a.dir, mutate(x => { x.nonHistoricalPassages.push("session-01:p0001"); })), /declared non-historical/);
    // Line wrapping and spacing in a quote do not matter; wording does.
    assert.doesNotThrow(() => validateLegacyExtraction(a.dir, mutate(x => { x.records[0].evidence[0].quote = "Rowan  arrived\nin Sandgem   Town"; })));
  } finally { a.done(); }
});

test("records follow their kind's schema, typed references and provenance rules", () => {
  assert.equal(parseLegacyExtraction(base()).records.length, 11);
  const rejects = (f: (x: any) => void, pattern: RegExp) => assert.throws(() => parseLegacyExtraction(mutate(f)), pattern);
  rejects(x => { x.records[3].fields.keeperRef = "sandgem"; }, /keeperRef must reference a character record, not location/);
  rejects(x => { x.records[3].fields.keeperRef = "nobody"; }, /unknown nobody/);
  rejects(x => { x.records[3].fields.level = 12; }, /unexpected level/);
  rejects(x => { delete x.records[0].fields.name; }, /missing name/);
  rejects(x => { x.records[5].storyTime = undefined; delete x.records[5].storyTime; }, /requires a story time/);
  rejects(x => { x.records[5].fields.status = "postponed"; }, /invalid status/);
  rejects(x => { delete x.records[5].rationale; }, /inferred record requires a rationale/);
  rejects(x => { x.records[6].fields.utterance = "Come at ten."; }, /utterance must appear verbatim/);
  rejects(x => { x.records[7].fields.amount = 12.5; }, /invalid amount/);
  rejects(x => { x.records[9].fields.quantity = -1; }, /invalid quantity/);
  rejects(x => { x.records[10].fields.toRef = "bramble"; }, /two parties|references itself/);
  rejects(x => { x.records[4].storyTime.date = "2026-02-30"; }, /invalid story time/);
  rejects(x => { x.records[4].storyTime = { label: "noon", time: "12:00" }; }, /invalid story time/);
  rejects(x => { x.records[1].id = "rowan"; }, /duplicate record identity/);
  rejects(x => { x.records[0].verified = true; }, /unexpected verified/);
});

test("ambiguities are reported for reconciliation, never silently resolved", () => {
  const a = archive();
  try {
    const doc = mutate(x => {
      x.records.push({ id: "rowan-2", kind: "character", certainty: "stated", fields: { name: "R.", aliases: ["rowan"] }, evidence: ev("ledger:p0001", "Wallet on May 29") });
      x.records.push({ id: "lab-later", kind: "appointment", certainty: "stated", storyTime: { label: "nine tomorrow" },
        fields: { summary: "Lab visit.", status: "unknown" }, evidence: ev("session-01:p0002", "nine tomorrow") });
      x.nonHistoricalPassages = [];
    });
    const { extraction, report } = validateLegacyExtraction(a.dir, doc);
    const kinds = report.findings.map(f => f.kind);
    assert.equal(report.status, "partial");
    assert.deepEqual(report.findings.find(f => f.kind === "possible_alias")!.recordIds, ["rowan", "rowan-2"]);
    const conflict = report.findings.find(f => f.kind === "conflicting_balance")!;
    assert.deepEqual(conflict.recordIds, ["wallet-session", "wallet-ledger"]);
    assert.deepEqual([...conflict.passageIds].sort(), ["ledger:p0001", "session-01:p0003"]);
    assert.ok(kinds.includes("undated_appointment"));
    assert.equal(kinds.filter(k => k === "inferred_record").length, 2);
    assert.deepEqual(report.findings.filter(f => f.kind === "uncovered_passage").map(f => f.passageIds[0]), ["session-01:p0004"]);
    // Both conflicting balances survive unchanged.
    assert.deepEqual(extraction.records.filter(r => r.kind === "balance").map(r => r.fields.amount), [120, 150]);
  } finally { a.done(); }
});

test("history is queryable by kind, reference, name, passage and chronology without inventing dates", () => {
  const history = new LegacyHistory(parseLegacyExtraction(mutate(x => {
    x.records.push({ id: "undated-chat", kind: "event", certainty: "stated", storyTime: { label: "some evening" },
      fields: { summary: "Rowan rests." }, evidence: ev("session-01:p0003", "Rowan had") });
  })));
  assert.deepEqual(history.ofKind("pokemon").map(r => r.id), ["bramble"]);
  assert.deepEqual(history.about("bramble").map(r => r.id), ["arrival", "trust"]);
  assert.deepEqual(history.named("bramble").map(r => r.id), ["bramble"]);
  assert.deepEqual(history.named("  professor   ELM ").map(r => r.id), ["elm"]);
  assert.deepEqual(history.citing("session-01:p0002").map(r => r.id), ["elm", "lab-meeting", "elm-invite"]);
  const { dated, undated } = history.timeline();
  assert.deepEqual(dated.map(r => r.id), ["arrival", "wallet-session", "wallet-ledger", "lab-meeting"]);
  assert.deepEqual(undated.map(r => r.id), ["undated-chat"]);
  assert.equal(history.get("undated-chat")!.storyTime!.date, undefined);
});
