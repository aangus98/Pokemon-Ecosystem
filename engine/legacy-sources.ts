/** Phase II.5.1 — legacy campaign source inventory.
 *
 * Preserves byte-exact, read-only copies of the original campaign records and
 * assigns every source and passage a stable identifier, so that each fact a
 * later extraction step (II.5.2) imports can be traced back to its evidence.
 * This module never interprets campaign content and never writes to the world. */
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, relative, sep } from "node:path";
import type { FoundationSource } from "./foundation-sources.js";

export type LegacyDocumentKind =
  "session_transcript" | "campaign_summary" | "character_record" | "companion_record" | "ledger" | "notes";
export const LEGACY_DOCUMENT_KINDS: readonly LegacyDocumentKind[] =
  ["session_transcript", "campaign_summary", "character_record", "companion_record", "ledger", "notes"];
/** paragraph: blank-line separated blocks. line: every non-blank line (for dense transcripts). */
export type LegacySegmentation = "paragraph" | "line";

export interface LegacyPassage {
  /** `<sourceId>:p0001`. Stable because the underlying text layer is immutable. */
  readonly id: string;
  readonly ordinal: number;
  /** 1-based inclusive line numbers within the text layer. */
  readonly lineStart: number;
  readonly lineEnd: number;
  /** Half-open UTF-8 byte range within the text layer. */
  readonly byteStart: number;
  readonly byteEnd: number;
  readonly sha256: string;
}
export interface LegacyTextLayer {
  /** original: the archived bytes are themselves UTF-8 text. transcription: a
   * separately archived, human-supplied text rendering of a non-text original. */
  readonly origin: "original" | "transcription";
  readonly file: string;
  readonly sha256: string;
  readonly byteLength: number;
  readonly segmentation: LegacySegmentation;
  readonly transcribedBy?: string;
  readonly passages: readonly LegacyPassage[];
}
export interface LegacySourceRecord {
  readonly id: string;
  readonly title: string;
  readonly kind: LegacyDocumentKind;
  readonly originalFilename: string;
  readonly mediaType: string;
  readonly file: string;
  readonly byteLength: number;
  readonly sha256: string;
  readonly archivedAt: string;
  readonly text: LegacyTextLayer;
}
export interface LegacyInventory {
  readonly version: 1;
  readonly campaign: string;
  /** Number of legacy documents the campaign is known to have. II.5.1 closes only when all are archived. */
  readonly expectedSources: number;
  readonly sources: readonly LegacySourceRecord[];
}

export const INVENTORY_FILE = "inventory.json";
const TEXT_MEDIA: Readonly<Record<string, string>> = {
  ".txt": "text/plain", ".md": "text/markdown", ".markdown": "text/markdown", ".json": "application/json",
  ".csv": "text/csv", ".tsv": "text/tab-separated-values", ".log": "text/plain", ".html": "text/html", ".htm": "text/html",
};
const BINARY_MEDIA: Readonly<Record<string, string>> = {
  ".pdf": "application/pdf", ".rtf": "application/rtf", ".odt": "application/vnd.oasis.opendocument.text",
  ".doc": "application/msword", ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
};
const MAX_SOURCE_BYTES = 64 * 1024 * 1024;

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const object = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
/** Same grammar as foundation source IDs, without ':' so passage IDs stay unambiguous. */
const sourceIdentifier = (x: unknown): x is string => typeof x === "string" && /^[a-z][a-z0-9._-]{1,95}$/.test(x);
const words = (x: unknown, max = 400): x is string =>
  typeof x === "string" && x.trim() === x && x.length > 0 && x.length <= max && !/[\0-\x1f]/.test(x);
const digest = (x: unknown): x is string => typeof x === "string" && /^[a-f0-9]{64}$/.test(x);
const count = (x: unknown, min = 0): x is number => Number.isSafeInteger(x) && (x as number) >= min;
function exact(x: Record<string, unknown>, required: string[], optional: string[] = []): void {
  if (required.some(k => !Object.hasOwn(x, k)) || Object.keys(x).some(k => ![...required, ...optional].includes(k)))
    throw new Error("Invalid legacy inventory record fields.");
}

/** Strict UTF-8 decode: lossy input, a byte-order mark or NUL bytes are rejected rather than repaired. */
export function decodeLegacyText(bytes: Uint8Array): string {
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw new Error("Legacy text is not valid UTF-8."); }
  if (text.includes("\0")) throw new Error("Legacy text contains NUL bytes.");
  return text;
}

/** Deterministically divide immutable text into citable passages. */
export function segmentLegacyText(sourceId: string, text: string, segmentation: LegacySegmentation = "paragraph"): LegacyPassage[] {
  if (!sourceIdentifier(sourceId)) throw new Error("Invalid legacy source identifier.");
  const passages: LegacyPassage[] = [];
  const encoder = new TextEncoder();
  const encoded = encoder.encode(text);
  let open: { lineStart: number; lineEnd: number; byteStart: number; byteEnd: number } | undefined;
  const flush = () => {
    if (!open) return;
    const ordinal = passages.length + 1;
    if (ordinal > 9999) throw new Error("Legacy source has too many passages; use a coarser segmentation.");
    const bytes = encoded.subarray(open.byteStart, open.byteEnd);
    passages.push({ id: `${sourceId}:p${String(ordinal).padStart(4, "0")}`, ordinal, ...open, sha256: sha256(bytes) });
    open = undefined;
  };
  let byte = 0, line = 0;
  for (const raw of text.split("\n")) {
    line += 1;
    const content = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    const length = encoder.encode(content).length;
    if (content.trim() === "") flush();
    else {
      if (open && segmentation === "line") flush();
      if (open) { open.lineEnd = line; open.byteEnd = byte + length; }
      else open = { lineStart: line, lineEnd: line, byteStart: byte, byteEnd: byte + length };
    }
    byte += encoder.encode(raw).length + 1;
  }
  flush();
  return passages;
}

export function emptyLegacyInventory(campaign: string, expectedSources: number): LegacyInventory {
  return validateLegacyInventory({ version: 1, campaign, expectedSources, sources: [] });
}

function validatePassages(raw: unknown, sourceId: string, byteLength: number): LegacyPassage[] {
  if (!Array.isArray(raw) || raw.length > 9999) throw new Error("Invalid legacy passage list.");
  let previousEnd = 0;
  return raw.map((p, index) => {
    if (!object(p)) throw new Error("Invalid legacy passage.");
    exact(p, ["id", "ordinal", "lineStart", "lineEnd", "byteStart", "byteEnd", "sha256"]);
    const ordinal = index + 1;
    if (p.id !== `${sourceId}:p${String(ordinal).padStart(4, "0")}` || p.ordinal !== ordinal ||
      !count(p.lineStart, 1) || !count(p.lineEnd, p.lineStart as number) ||
      !count(p.byteStart, previousEnd) || !count(p.byteEnd, (p.byteStart as number) + 1) ||
      (p.byteEnd as number) > byteLength || !digest(p.sha256))
      throw new Error("Invalid legacy passage identity or range.");
    previousEnd = p.byteEnd as number;
    return { id: p.id, ordinal, lineStart: p.lineStart as number, lineEnd: p.lineEnd as number,
      byteStart: p.byteStart as number, byteEnd: p.byteEnd as number, sha256: p.sha256 as string };
  });
}

/** Structural validation of the manifest. Byte-level checks are in verifyLegacyArchive. */
export function validateLegacyInventory(input: unknown): LegacyInventory {
  if (!object(input)) throw new Error("Invalid legacy inventory.");
  exact(input, ["version", "campaign", "expectedSources", "sources"]);
  if (input.version !== 1 || !sourceIdentifier(input.campaign) || !count(input.expectedSources, 1) ||
    (input.expectedSources as number) > 1000 || !Array.isArray(input.sources) ||
    input.sources.length > (input.expectedSources as number))
    throw new Error("Unsupported legacy inventory.");
  const ids = new Set<string>(), digests = new Set<string>();
  const sources = input.sources.map((s): LegacySourceRecord => {
    if (!object(s)) throw new Error("Invalid legacy source.");
    exact(s, ["id", "title", "kind", "originalFilename", "mediaType", "file", "byteLength", "sha256", "archivedAt", "text"]);
    if (!sourceIdentifier(s.id) || ids.has(s.id) || !words(s.title) || !LEGACY_DOCUMENT_KINDS.includes(s.kind as LegacyDocumentKind) ||
      !words(s.originalFilename, 255) || s.originalFilename.includes("/") || s.originalFilename.includes("\\") ||
      !words(s.mediaType, 120) || !count(s.byteLength, 1) || !digest(s.sha256) || digests.has(s.sha256) ||
      typeof s.archivedAt !== "string" || Number.isNaN(Date.parse(s.archivedAt)) || new Date(s.archivedAt).toISOString() !== s.archivedAt ||
      !/^sources\/[a-z][a-z0-9._-]{1,95}\/original(\.[a-z0-9]{1,10})?$/.test(String(s.file)) ||
      !String(s.file).startsWith(`sources/${s.id}/`))
      throw new Error("Invalid legacy source identity or duplicate content.");
    ids.add(s.id); digests.add(s.sha256);
    const t = s.text;
    if (!object(t)) throw new Error("Invalid legacy text layer.");
    exact(t, ["origin", "file", "sha256", "byteLength", "segmentation", "passages"], ["transcribedBy"]);
    if ((t.origin !== "original" && t.origin !== "transcription") || (t.segmentation !== "paragraph" && t.segmentation !== "line") ||
      !digest(t.sha256) || !count(t.byteLength, 1) ||
      (t.origin === "original" && (t.file !== s.file || t.sha256 !== s.sha256 || t.byteLength !== s.byteLength || t.transcribedBy !== undefined)) ||
      (t.origin === "transcription" && (t.file !== `sources/${s.id}/transcription.txt` || !words(t.transcribedBy, 200))))
      throw new Error("Invalid legacy text layer provenance.");
    return {
      id: s.id, title: s.title, kind: s.kind as LegacyDocumentKind, originalFilename: s.originalFilename, mediaType: s.mediaType,
      file: s.file as string, byteLength: s.byteLength as number, sha256: s.sha256, archivedAt: s.archivedAt,
      text: { origin: t.origin, file: t.file as string, sha256: t.sha256, byteLength: t.byteLength as number,
        segmentation: t.segmentation, ...(t.transcribedBy !== undefined && { transcribedBy: t.transcribedBy as string }),
        passages: validatePassages(t.passages, s.id, t.byteLength as number) },
    };
  });
  return structuredClone({ version: 1, campaign: input.campaign, expectedSources: input.expectedSources as number, sources });
}

export function readLegacyInventory(archiveDir: string): LegacyInventory {
  const path = join(archiveDir, INVENTORY_FILE);
  if (!existsSync(path)) throw new Error("No legacy inventory exists in this archive directory.");
  return validateLegacyInventory(JSON.parse(readFileSync(path, "utf8")));
}
function writeInventory(archiveDir: string, inventory: LegacyInventory): void {
  const checked = validateLegacyInventory(inventory);
  const tmp = join(archiveDir, `${INVENTORY_FILE}.tmp`);
  writeFileSync(tmp, `${JSON.stringify(checked, null, 2)}\n`, { flag: "w", mode: 0o644 });
  renameSync(tmp, join(archiveDir, INVENTORY_FILE));
}

/** Create a new archive. Never overwrites an existing inventory. */
export function createLegacyArchive(archiveDir: string, campaign: string, expectedSources: number): LegacyInventory {
  const inventory = emptyLegacyInventory(campaign, expectedSources);
  mkdirSync(archiveDir, { recursive: true });
  if (existsSync(join(archiveDir, INVENTORY_FILE))) throw new Error("A legacy inventory already exists here.");
  writeInventory(archiveDir, inventory);
  return inventory;
}

export interface ArchiveLegacySourceRequest {
  readonly path: string;
  readonly id: string;
  readonly title: string;
  readonly kind: LegacyDocumentKind;
  readonly archivedAt: string;
  readonly segmentation?: LegacySegmentation;
  /** Required for non-text originals such as PDF or Word documents. */
  readonly transcriptionPath?: string;
  readonly transcribedBy?: string;
}
export interface ArchiveLegacySourceResult {
  readonly status: "archived" | "unchanged";
  readonly source: LegacySourceRecord;
}

/** Preserve one legacy document. Re-archiving identical bytes under the same
 * identity is an idempotent no-op; any other collision is refused. */
export function archiveLegacySource(archiveDir: string, request: ArchiveLegacySourceRequest): ArchiveLegacySourceResult {
  const inventory = readLegacyInventory(archiveDir);
  if (!sourceIdentifier(request.id)) throw new Error("Invalid legacy source identifier.");
  const bytes = readFileSync(request.path);
  if (bytes.length === 0 || bytes.length > MAX_SOURCE_BYTES) throw new Error("Legacy source is empty or too large.");
  const hash = sha256(bytes);
  const extension = extname(request.path).toLowerCase();
  const originalFilename = basename(request.path);
  const segmentation = request.segmentation ?? "paragraph";
  const textual = Object.hasOwn(TEXT_MEDIA, extension);
  const mediaType = TEXT_MEDIA[extension] ?? BINARY_MEDIA[extension];
  if (!mediaType) throw new Error(`Unsupported legacy document format: ${extension || "(none)"}`);

  const existing = inventory.sources.find(s => s.id === request.id);
  if (existing) {
    const sameTranscription = request.transcriptionPath === undefined
      ? existing.text.origin === "original"
      : existing.text.origin === "transcription" && existing.text.sha256 === sha256(readFileSync(request.transcriptionPath));
    if (existing.sha256 === hash && existing.title === request.title && existing.kind === request.kind &&
      existing.text.segmentation === segmentation && sameTranscription)
      return { status: "unchanged", source: existing };
    throw new Error(`Legacy source ${request.id} is already archived and is immutable.`);
  }
  const duplicate = inventory.sources.find(s => s.sha256 === hash);
  if (duplicate) throw new Error(`These bytes are already archived as ${duplicate.id}.`);
  if (inventory.sources.length >= inventory.expectedSources)
    throw new Error("The inventory already holds every expected source.");

  let textBytes: Buffer, origin: "original" | "transcription";
  if (request.transcriptionPath === undefined) {
    if (!textual) throw new Error("A non-text legacy document requires a transcription.");
    if (request.transcribedBy !== undefined) throw new Error("transcribedBy applies only to transcriptions.");
    textBytes = bytes; origin = "original";
  } else {
    if (textual) throw new Error("A text legacy document is its own text layer; do not supply a transcription.");
    if (!words(request.transcribedBy, 200)) throw new Error("A transcription must name who transcribed it.");
    textBytes = readFileSync(request.transcriptionPath); origin = "transcription";
  }
  const passages = segmentLegacyText(request.id, decodeLegacyText(textBytes), segmentation);
  if (!passages.length) throw new Error("Legacy text contains no citable passages.");

  const dir = join(archiveDir, "sources", request.id);
  if (existsSync(dir)) throw new Error(`Unrecorded files already occupy ${request.id}; refusing to overwrite them.`);
  const file = `sources/${request.id}/original${extension}`;
  const textFile = origin === "original" ? file : `sources/${request.id}/transcription.txt`;
  const source: LegacySourceRecord = {
    id: request.id, title: request.title, kind: request.kind, originalFilename, mediaType, file,
    byteLength: bytes.length, sha256: hash, archivedAt: request.archivedAt,
    text: { origin, file: textFile, sha256: sha256(textBytes), byteLength: textBytes.length, segmentation,
      ...(origin === "transcription" && { transcribedBy: request.transcribedBy! }), passages },
  };
  const next = validateLegacyInventory({ ...inventory, sources: [...inventory.sources, source] });
  mkdirSync(dir, { recursive: true });
  try {
    writeFileSync(join(archiveDir, file), bytes, { flag: "wx", mode: 0o444 });
    if (origin === "transcription") writeFileSync(join(archiveDir, textFile), textBytes, { flag: "wx", mode: 0o444 });
    writeInventory(archiveDir, next);
  } catch (error) {
    // Only remove the directory this call created; the manifest was not updated.
    for (const f of readdirSync(dir)) chmodSync(join(dir, f), 0o644);
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
  return { status: "archived", source: next.sources.at(-1)! };
}

export type LegacyFindingProblem =
  "missing_file" | "digest_mismatch" | "passage_mismatch" | "writable_copy" | "unrecorded_file";
export interface LegacyFinding {
  readonly sourceId: string | null;
  readonly path: string;
  readonly problem: LegacyFindingProblem;
}
export interface LegacyArchiveReport {
  /** complete: every expected source archived and intact. incomplete: intact, sources outstanding. corrupt: a finding exists. */
  readonly status: "complete" | "incomplete" | "corrupt";
  readonly campaign: string;
  readonly expectedSources: number;
  readonly archivedSources: number;
  readonly passages: number;
  readonly findings: readonly LegacyFinding[];
}

/** Re-derive every digest and passage boundary from the preserved bytes. */
export function verifyLegacyArchive(archiveDir: string): LegacyArchiveReport {
  const inventory = readLegacyInventory(archiveDir);
  const findings: LegacyFinding[] = [];
  const recorded = new Set<string>([INVENTORY_FILE]);
  for (const s of inventory.sources) {
    const files = s.text.origin === "original" ? [[s.file, s.sha256]] : [[s.file, s.sha256], [s.text.file, s.text.sha256]];
    let intact = true;
    for (const [file, expected] of files as [string, string][]) {
      recorded.add(file);
      const path = join(archiveDir, file);
      if (!existsSync(path)) { findings.push({ sourceId: s.id, path: file, problem: "missing_file" }); intact = false; continue; }
      if (sha256(readFileSync(path)) !== expected) { findings.push({ sourceId: s.id, path: file, problem: "digest_mismatch" }); intact = false; }
      // Mode bits, not a write probe: privileged users bypass permissions, but the copy must still be marked read-only.
      if (process.platform !== "win32" && (statSync(path).mode & 0o222) !== 0)
        findings.push({ sourceId: s.id, path: file, problem: "writable_copy" });
    }
    if (!intact) continue;
    try {
      const derived = segmentLegacyText(s.id, decodeLegacyText(readFileSync(join(archiveDir, s.text.file))), s.text.segmentation);
      if (JSON.stringify(derived) !== JSON.stringify(s.text.passages))
        findings.push({ sourceId: s.id, path: s.text.file, problem: "passage_mismatch" });
    } catch { findings.push({ sourceId: s.id, path: s.text.file, problem: "passage_mismatch" }); }
  }
  const walk = (dir: string): string[] => existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? walk(join(dir, e.name)) : [relative(archiveDir, join(dir, e.name)).split(sep).join("/")]) : [];
  for (const file of walk(join(archiveDir, "sources"))) if (!recorded.has(file))
    findings.push({ sourceId: null, path: file, problem: "unrecorded_file" });
  const passages = inventory.sources.reduce((n, s) => n + s.text.passages.length, 0);
  return {
    status: findings.length ? "corrupt" : inventory.sources.length === inventory.expectedSources ? "complete" : "incomplete",
    campaign: inventory.campaign, expectedSources: inventory.expectedSources,
    archivedSources: inventory.sources.length, passages, findings,
  };
}

export interface LegacyPassageText {
  readonly sourceId: string;
  readonly passageId: string;
  readonly sourceTitle: string;
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly sha256: string;
  readonly text: string;
}
/** Resolve a stable passage identifier to its exact, digest-checked text. */
export function readLegacyPassage(archiveDir: string, passageId: string): LegacyPassageText {
  const match = /^([a-z][a-z0-9._-]{1,95}):p(\d{4})$/.exec(passageId);
  if (!match) throw new Error("Invalid legacy passage identifier.");
  const inventory = readLegacyInventory(archiveDir);
  const source = inventory.sources.find(s => s.id === match[1]);
  const passage = source?.text.passages.find(p => p.id === passageId);
  if (!source || !passage) throw new Error("Unknown legacy passage.");
  const bytes = readFileSync(join(archiveDir, source.text.file));
  if (sha256(bytes) !== source.text.sha256) throw new Error("Legacy source text fails its digest check.");
  const slice = bytes.subarray(passage.byteStart, passage.byteEnd);
  if (sha256(slice) !== passage.sha256) throw new Error("Legacy passage fails its digest check.");
  return { sourceId: source.id, passageId, sourceTitle: source.title, lineStart: passage.lineStart,
    lineEnd: passage.lineEnd, sha256: passage.sha256, text: decodeLegacyText(slice) };
}

function foundationId(campaign: string, sourceId: string): string {
  const id = `legacy.${campaign}.${sourceId}`;
  if (id.length > 128) throw new Error("Legacy campaign and source identifiers are too long for the foundation register.");
  return id;
}
/** Project archived sources into the II.4.1 editorial register as campaign
 * archives. They stay "identified": a digest pins the bytes, but review of
 * what the campaign actually establishes belongs to II.5.2–II.5.3. */
export function legacyFoundationSources(inventory: LegacyInventory, creator: string): FoundationSource[] {
  if (!words(creator)) throw new Error("Invalid legacy source creator.");
  return validateLegacyInventory(inventory).sources.map(s => ({
    id: foundationId(inventory.campaign, s.id), title: s.title, medium: "campaign_archive", creator,
    locator: `legacy-archive:${inventory.campaign}/${s.id}`, review: "identified", contentDigest: s.sha256,
  }));
}
