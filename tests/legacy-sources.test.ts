import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  archiveLegacySource, createLegacyArchive, decodeLegacyText, legacyFoundationSources, readLegacyInventory,
  readLegacyPassage, segmentLegacyText, validateLegacyInventory, verifyLegacyArchive,
} from "../engine/legacy-sources.js";
import { validateFoundationRegister } from "../engine/foundation-sources.js";

const when = "2026-12-18T12:00:00.000Z";
// Synthetic stand-ins only. The real campaign documents are supplied by the operator, never committed as fixtures.
const transcript = "Session 1\r\nThe trainer arrives at Sandgem Town.\r\n\r\nThe professor asks for help with a survey.\nShe offers 40 coins.\n\n\n  \nThe Starly flock lifts off — café closes.\n";
function workspace() {
  const root = mkdtempSync(join(tmpdir(), "legacy-sources-"));
  const archive = join(root, "archive");
  const file = (name: string, content: string | Buffer) => { const p = join(root, name); writeFileSync(p, content); return p; };
  return { root, archive, file, done: () => rmSync(root, { recursive: true, force: true }) };
}

test("segmentation assigns deterministic passage IDs with exact line and byte ranges", () => {
  const passages = segmentLegacyText("session-01", transcript);
  assert.deepEqual(passages.map(p => [p.id, p.lineStart, p.lineEnd]),
    [["session-01:p0001", 1, 2], ["session-01:p0002", 4, 5], ["session-01:p0003", 9, 9]]);
  const bytes = Buffer.from(transcript, "utf8");
  assert.equal(bytes.subarray(passages[0]!.byteStart, passages[0]!.byteEnd).toString(), "Session 1\r\nThe trainer arrives at Sandgem Town.");
  assert.equal(bytes.subarray(passages[2]!.byteStart, passages[2]!.byteEnd).toString(), "The Starly flock lifts off — café closes.");
  assert.deepEqual(segmentLegacyText("session-01", transcript), passages);
  assert.deepEqual(segmentLegacyText("session-01", transcript, "line").map(p => p.lineStart), [1, 2, 4, 5, 9]);
  assert.throws(() => segmentLegacyText("Bad:ID", transcript), /Invalid legacy source identifier/);
});

test("strict decoding refuses lossy, BOM-repaired or NUL-bearing text", () => {
  assert.throws(() => decodeLegacyText(Buffer.from([0x61, 0xff, 0x62])), /not valid UTF-8/);
  assert.throws(() => decodeLegacyText(Buffer.from("a\0b")), /NUL/);
  assert.equal(decodeLegacyText(Buffer.from("\ufeffhi", "utf8")), "\ufeffhi");
});

test("archiving preserves byte-exact read-only copies and resolves passages for citation", () => {
  const w = workspace();
  try {
    const original = w.file("Session One.md", transcript);
    createLegacyArchive(w.archive, "patrick-sinnoh", 6);
    assert.throws(() => createLegacyArchive(w.archive, "patrick-sinnoh", 6), /already exists/);
    const result = archiveLegacySource(w.archive, { path: original, id: "session-01", title: "Session one transcript", kind: "session_transcript", archivedAt: when });
    assert.equal(result.status, "archived");
    assert.equal(result.source.file, "sources/session-01/original.md");
    assert.equal(result.source.originalFilename, "Session One.md");
    assert.equal(result.source.text.origin, "original");
    const copy = join(w.archive, result.source.file);
    assert.ok(readFileSync(copy).equals(readFileSync(original)));
    assert.equal(statSync(copy).mode & 0o222, 0);
    assert.equal(readFileSync(original, "utf8"), transcript, "the operator's original is untouched");

    const passage = readLegacyPassage(w.archive, "session-01:p0002");
    assert.equal(passage.text, "The professor asks for help with a survey.\nShe offers 40 coins.");
    assert.deepEqual([passage.lineStart, passage.lineEnd, passage.sourceTitle], [4, 5, "Session one transcript"]);
    assert.throws(() => readLegacyPassage(w.archive, "session-01:p0099"), /Unknown legacy passage/);
    assert.throws(() => readLegacyPassage(w.archive, "session-01"), /Invalid legacy passage identifier/);

    const report = verifyLegacyArchive(w.archive);
    assert.deepEqual([report.status, report.archivedSources, report.expectedSources, report.passages, report.findings.length], ["incomplete", 1, 6, 3, 0]);
  } finally { w.done(); }
});

test("archived sources are immutable: identity reuse, changed bytes and duplicate content are refused", () => {
  const w = workspace();
  try {
    const original = w.file("summary.txt", "Campaign summary.\n\nPatrick keeps a Turtwig.\n");
    createLegacyArchive(w.archive, "campaign", 6);
    const request = { path: original, id: "summary", title: "Campaign summary", kind: "campaign_summary" as const, archivedAt: when };
    archiveLegacySource(w.archive, request);
    assert.equal(archiveLegacySource(w.archive, { ...request, archivedAt: "2027-01-01T00:00:00.000Z" }).status, "unchanged");
    assert.throws(() => archiveLegacySource(w.archive, { ...request, title: "Renamed" }), /immutable/);
    writeFileSync(w.file("summary-v2.txt", ""), "Campaign summary, edited.\n");
    assert.throws(() => archiveLegacySource(w.archive, { ...request, path: join(w.root, "summary-v2.txt") }), /immutable/);
    assert.throws(() => archiveLegacySource(w.archive, { ...request, id: "summary-copy" }), /already archived as summary/);
    assert.equal(readLegacyInventory(w.archive).sources.length, 1);
  } finally { w.done(); }
});

test("non-text originals require a separately archived, attributed transcription", () => {
  const w = workspace();
  try {
    const pdf = w.file("ledger.pdf", Buffer.from("%PDF-1.4 binary-ish \xff\xfe content", "latin1"));
    const text = w.file("ledger-transcription.txt", "Balance: 1,250 coins.\n\nOwes the Jubilife bank 300 coins.\n");
    createLegacyArchive(w.archive, "campaign", 6);
    const base = { path: pdf, id: "ledger", title: "Finance ledger", kind: "ledger" as const, archivedAt: when };
    assert.throws(() => archiveLegacySource(w.archive, base), /requires a transcription/);
    assert.throws(() => archiveLegacySource(w.archive, { ...base, transcriptionPath: text }), /name who transcribed/);
    const md = w.file("notes.md", "Notes.\n");
    assert.throws(() => archiveLegacySource(w.archive, { ...base, path: md, id: "notes", transcriptionPath: text, transcribedBy: "Operator" }), /its own text layer/);
    assert.throws(() => archiveLegacySource(w.archive, { ...base, path: w.file("x.exe", "MZ") }), /Unsupported legacy document format/);

    const result = archiveLegacySource(w.archive, { ...base, transcriptionPath: text, transcribedBy: "Campaign operator" });
    assert.equal(result.source.mediaType, "application/pdf");
    assert.equal(result.source.text.origin, "transcription");
    assert.equal(result.source.text.file, "sources/ledger/transcription.txt");
    assert.notEqual(result.source.text.sha256, result.source.sha256);
    assert.equal(readLegacyPassage(w.archive, "ledger:p0002").text, "Owes the Jubilife bank 300 coins.");
    assert.equal(verifyLegacyArchive(w.archive).findings.length, 0);
  } finally { w.done(); }
});

test("verification detects tampering, missing copies, writable copies and unrecorded files", () => {
  const w = workspace();
  try {
    createLegacyArchive(w.archive, "campaign", 2);
    archiveLegacySource(w.archive, { path: w.file("a.txt", "Alpha.\n\nBeta.\n"), id: "doc-a", title: "A", kind: "notes", archivedAt: when });
    archiveLegacySource(w.archive, { path: w.file("b.txt", "Gamma.\n"), id: "doc-b", title: "B", kind: "notes", archivedAt: when });
    assert.equal(verifyLegacyArchive(w.archive).status, "complete");
    assert.throws(() => archiveLegacySource(w.archive, { path: w.file("c.txt", "Delta.\n"), id: "doc-c", title: "C", kind: "notes", archivedAt: when }), /every expected source/);

    const a = join(w.archive, "sources/doc-a/original.txt");
    chmodSync(a, 0o644);
    writeFileSync(a, "Alpha!\n\nBeta.\n");
    writeFileSync(join(w.archive, "sources/doc-b/stray.txt"), "?");
    rmSync(join(w.archive, "sources/doc-b/original.txt"), { force: true });
    const report = verifyLegacyArchive(w.archive);
    assert.equal(report.status, "corrupt");
    assert.deepEqual(report.findings.map(f => [f.sourceId, f.problem]).sort(), [
      ["doc-a", "digest_mismatch"], ["doc-a", "writable_copy"], ["doc-b", "missing_file"], [null, "unrecorded_file"],
    ].sort());
    assert.throws(() => readLegacyPassage(w.archive, "doc-a:p0001"), /digest check/);
  } finally { w.done(); }
});

test("manifest validation rejects forged identities, ranges and provenance", () => {
  const w = workspace();
  try {
    createLegacyArchive(w.archive, "campaign", 6);
    archiveLegacySource(w.archive, { path: w.file("a.txt", "Alpha.\n\nBeta.\n"), id: "doc-a", title: "A", kind: "notes", archivedAt: when });
    const good = JSON.parse(readFileSync(join(w.archive, "inventory.json"), "utf8"));
    assert.deepEqual(validateLegacyInventory(good), readLegacyInventory(w.archive));
    const mutate = (f: (x: any) => void) => { const x = structuredClone(good); f(x); return x; };
    assert.throws(() => validateLegacyInventory(mutate(x => { x.sources[0].text.passages[1].id = "doc-a:p0007"; })), /passage identity/);
    assert.throws(() => validateLegacyInventory(mutate(x => { x.sources[0].text.passages[1].byteStart = 0; })), /passage identity/);
    assert.throws(() => validateLegacyInventory(mutate(x => { x.sources[0].file = "../escape/original.txt"; })), /source identity/);
    assert.throws(() => validateLegacyInventory(mutate(x => { x.sources[0].text.origin = "transcription"; })), /provenance/);
    assert.throws(() => validateLegacyInventory(mutate(x => { x.sources[0].verified = true; })), /fields/);
    assert.throws(() => validateLegacyInventory(mutate(x => { x.sources.push(structuredClone(x.sources[0])); })), /duplicate/);
    assert.throws(() => validateLegacyInventory(mutate(x => { x.expectedSources = 0; })), /Unsupported/);
  } finally { w.done(); }
});

test("archived sources join the editorial register as identified campaign archives, never official canon", () => {
  const w = workspace();
  try {
    createLegacyArchive(w.archive, "patrick-sinnoh", 6);
    archiveLegacySource(w.archive, { path: w.file("a.txt", "Alpha.\n"), id: "summary", title: "Summary", kind: "campaign_summary", archivedAt: when });
    const inventory = readLegacyInventory(w.archive);
    const sources = legacyFoundationSources(inventory, "Campaign players");
    assert.deepEqual(sources[0], { id: "legacy.patrick-sinnoh.summary", title: "Summary", medium: "campaign_archive", creator: "Campaign players",
      locator: "legacy-archive:patrick-sinnoh/summary", review: "identified", contentDigest: inventory.sources[0]!.sha256 });
    const original = { id: "sinnoh-claim", subject: "person:patrick", predicate: "identity.name", value: "Patrick", category: "original" as const, sourceIds: [sources[0]!.id] };
    assert.equal(validateFoundationRegister({ version: 1, sources, claims: [original] }).claims.length, 1);
    assert.throws(() => validateFoundationRegister({ version: 1, sources, claims: [{ ...original, category: "official" }] }), /Official claims require verified/);
  } finally { w.done(); }
});
