/** Phase II.5.2 — historical extraction from the legacy campaign archive.
 *
 * Turns archived campaign prose into structured, queryable history records:
 * characters, Pokémon, locations, events, appointments, dialogue, balances,
 * inventory, studies and relationships. Every record must quote its evidence
 * verbatim from an archived passage (II.5.1), so nothing can enter the history
 * without a traceable source.
 *
 * Extraction does not reconcile. Aliases, contradictory balances and undated
 * entries are reported as findings for II.5.3 and are never silently merged,
 * resolved or filled in. Nothing here writes to the live world. */
import { readFileSync } from "node:fs";
import { canonNameKey } from "./canon.js";
import { readLegacyInventory, readLegacyPassage } from "./legacy-sources.js";
import type { LegacyInventory } from "./legacy-sources.js";

export type LegacyRecordKind =
  "character" | "pokemon" | "location" | "event" | "appointment" | "dialogue" | "balance" | "inventory" | "study" | "relationship";
export const LEGACY_RECORD_KINDS: readonly LegacyRecordKind[] =
  ["character", "pokemon", "location", "event", "appointment", "dialogue", "balance", "inventory", "study", "relationship"];
export type LegacyFieldValue = string | number | readonly string[];

export interface LegacyEvidence {
  /** A passage ID from the source inventory, e.g. `session-01:p0004`. */
  readonly passageId: string;
  /** Verbatim excerpt of that passage (whitespace differences are tolerated). */
  readonly quote: string;
}
/** When something happened in the campaign's own chronology. */
export interface LegacyStoryTime {
  /** The source's own wording, e.g. "the morning after the storm". */
  readonly label: string;
  /** Only when the date is stated or derived; a derived date makes the record "inferred". */
  readonly date?: string;
  readonly time?: string;
}
export interface LegacyRecord {
  readonly id: string;
  readonly kind: LegacyRecordKind;
  /** stated: the evidence says it directly. inferred: a reviewer's reading, which needs a rationale. */
  readonly certainty: "stated" | "inferred";
  readonly rationale?: string;
  readonly storyTime?: LegacyStoryTime;
  readonly fields: Readonly<Record<string, LegacyFieldValue>>;
  readonly evidence: readonly LegacyEvidence[];
}
export interface LegacyExtraction {
  readonly version: 1;
  readonly campaign: string;
  readonly extractedBy: string;
  /** Passages a reviewer read and found to hold no historical content. */
  readonly nonHistoricalPassages: readonly string[];
  readonly records: readonly LegacyRecord[];
}

type FieldType =
  | { readonly type: "text" | "texts" | "int" | "count" }
  | { readonly type: "enum"; readonly values: readonly string[] }
  | { readonly type: "ref" | "refs"; readonly kinds: readonly LegacyRecordKind[] };
interface KindSchema {
  readonly required: Readonly<Record<string, FieldType>>;
  readonly optional: Readonly<Record<string, FieldType>>;
  readonly storyTime: "required" | "optional";
}
const text = { type: "text" } as const, texts = { type: "texts" } as const;
const being = ["character", "pokemon"] as const;
const ref = (...kinds: LegacyRecordKind[]) => ({ type: "ref", kinds }) as const;
const refs = (...kinds: LegacyRecordKind[]) => ({ type: "refs", kinds }) as const;
const oneOf = (...values: string[]) => ({ type: "enum", values }) as const;

/** The shape of each kind of history record. Historical game mechanics are
 * kept verbatim as archival text (`recordedMechanics`); II.5.4 proposes conversions. */
export const LEGACY_RECORD_SCHEMAS: Readonly<Record<LegacyRecordKind, KindSchema>> = {
  character: { required: { name: text }, optional: { aliases: texts, role: text, description: text, recordedMechanics: texts }, storyTime: "optional" },
  pokemon: {
    required: { species: text },
    optional: { nickname: text, aliases: texts, keeperRef: ref("character"), sex: text, description: text, recordedMechanics: texts },
    storyTime: "optional",
  },
  location: { required: { name: text }, optional: { aliases: texts, region: text, withinRef: ref("location"), description: text }, storyTime: "optional" },
  event: { required: { summary: text }, optional: { participantRefs: refs(...being), locationRef: ref("location") }, storyTime: "optional" },
  appointment: {
    required: { summary: text, status: oneOf("scheduled", "kept", "missed", "cancelled", "unknown") },
    optional: { participantRefs: refs(...being), locationRef: ref("location") },
    storyTime: "required",
  },
  dialogue: { required: { speakerRef: ref(...being), utterance: text }, optional: { listenerRefs: refs(...being), locationRef: ref("location") }, storyTime: "optional" },
  balance: { required: { holderRef: ref("character"), amount: { type: "int" }, currency: text }, optional: {}, storyTime: "optional" },
  inventory: { required: { holderRef: ref("character", "location"), item: text, quantity: { type: "count" } }, optional: {}, storyTime: "optional" },
  study: {
    required: { title: text, status: oneOf("planned", "active", "completed", "abandoned", "unknown") },
    optional: { investigatorRefs: refs(...being), locationRef: ref("location"), summary: text, findings: texts },
    storyTime: "optional",
  },
  relationship: { required: { fromRef: ref(...being), toRef: ref(...being), nature: text }, optional: { description: text }, storyTime: "optional" },
};

const object = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
const identifier = (x: unknown): x is string => typeof x === "string" && /^[a-z][a-z0-9._-]{1,95}$/.test(x);
const passageIdentifier = (x: unknown): x is string => typeof x === "string" && /^[a-z][a-z0-9._-]{1,95}:p\d{4}$/.test(x);
const words = (x: unknown, max = 2000): x is string =>
  typeof x === "string" && x.trim() === x && x.length > 0 && x.length <= max && !/[\0-\x08\x0b-\x1f]/.test(x);
const validDate = (x: unknown): x is string => {
  if (typeof x !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(x)) return false;
  const d = new Date(`${x}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === x;
};
const validTime = (x: unknown): x is string => typeof x === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(x);
function exact(x: Record<string, unknown>, required: string[], optional: string[], what: string): void {
  const missing = required.find(k => !Object.hasOwn(x, k)), extra = Object.keys(x).find(k => ![...required, ...optional].includes(k));
  if (missing || extra) throw new Error(`Invalid ${what}: ${missing ? `missing ${missing}` : `unexpected ${extra}`}.`);
}
/** Whitespace-insensitive comparison so line wrapping in a quote does not matter. */
export const normalizeEvidenceText = (s: string) => s.normalize("NFC").replace(/\s+/g, " ").trim();

function validateField(recordId: string, name: string, spec: FieldType, value: unknown): LegacyFieldValue {
  const bad = () => new Error(`Record ${recordId}: invalid ${name}.`);
  switch (spec.type) {
    case "text": if (!words(value)) throw bad(); return value;
    case "ref": if (!identifier(value)) throw bad(); return value;
    case "int": if (!Number.isSafeInteger(value)) throw bad(); return value as number;
    case "count": if (!Number.isSafeInteger(value) || (value as number) < 0) throw bad(); return value as number;
    case "enum": if (typeof value !== "string" || !spec.values.includes(value)) throw bad(); return value;
    case "texts": case "refs": {
      const item = spec.type === "texts" ? words : identifier;
      if (!Array.isArray(value) || !value.length || value.length > 64 || new Set(value).size !== value.length || !value.every(v => item(v)))
        throw bad();
      return [...value] as string[];
    }
  }
}

/** Structural validation only: shapes, identities and internal references.
 * Checking evidence against the archive is validateLegacyExtraction's job. */
export function parseLegacyExtraction(input: unknown): LegacyExtraction {
  if (!object(input)) throw new Error("Invalid legacy extraction.");
  exact(input, ["version", "campaign", "extractedBy", "nonHistoricalPassages", "records"], [], "legacy extraction");
  if (input.version !== 1 || !identifier(input.campaign) || !words(input.extractedBy, 200) ||
    !Array.isArray(input.nonHistoricalPassages) || !Array.isArray(input.records) || input.records.length > 100000)
    throw new Error("Unsupported legacy extraction.");
  if (!input.nonHistoricalPassages.every(passageIdentifier) || new Set(input.nonHistoricalPassages).size !== input.nonHistoricalPassages.length)
    throw new Error("Invalid non-historical passage list.");
  const ids = new Set<string>();
  const records = input.records.map((raw): LegacyRecord => {
    if (!object(raw)) throw new Error("Invalid legacy record.");
    exact(raw, ["id", "kind", "certainty", "fields", "evidence"], ["rationale", "storyTime"], "legacy record");
    if (!identifier(raw.id) || ids.has(raw.id)) throw new Error(`Invalid or duplicate record identity: ${String(raw.id)}.`);
    const id = raw.id; ids.add(id);
    const kind = raw.kind as LegacyRecordKind;
    if (!LEGACY_RECORD_KINDS.includes(kind)) throw new Error(`Record ${id}: unknown kind.`);
    if (raw.certainty !== "stated" && raw.certainty !== "inferred") throw new Error(`Record ${id}: invalid certainty.`);
    if (raw.rationale !== undefined && !words(raw.rationale)) throw new Error(`Record ${id}: invalid rationale.`);
    if (raw.certainty === "inferred" && raw.rationale === undefined) throw new Error(`Record ${id}: an inferred record requires a rationale.`);
    const schema = LEGACY_RECORD_SCHEMAS[kind];
    let storyTime: LegacyStoryTime | undefined;
    if (raw.storyTime !== undefined) {
      const t = raw.storyTime;
      if (!object(t)) throw new Error(`Record ${id}: invalid story time.`);
      exact(t, ["label"], ["date", "time"], `story time of ${id}`);
      if (!words(t.label, 200) || (t.date !== undefined && !validDate(t.date)) || (t.time !== undefined && (!validTime(t.time) || t.date === undefined)))
        throw new Error(`Record ${id}: invalid story time.`);
      storyTime = { label: t.label, ...(t.date !== undefined && { date: t.date as string }), ...(t.time !== undefined && { time: t.time as string }) };
    } else if (schema.storyTime === "required") throw new Error(`Record ${id}: a ${kind} requires a story time.`);
    const rawFields = raw.fields;
    if (!object(rawFields)) throw new Error(`Record ${id}: invalid fields.`);
    exact(rawFields, Object.keys(schema.required), Object.keys(schema.optional), `fields of ${id}`);
    const fields: Record<string, LegacyFieldValue> = {};
    for (const [name, spec] of Object.entries({ ...schema.required, ...schema.optional }))
      if (Object.hasOwn(rawFields, name)) fields[name] = validateField(id, name, spec, rawFields[name]);
    if (!Array.isArray(raw.evidence) || !raw.evidence.length || raw.evidence.length > 32)
      throw new Error(`Record ${id}: at least one piece of evidence is required.`);
    const evidence = raw.evidence.map((e): LegacyEvidence => {
      if (!object(e)) throw new Error(`Record ${id}: invalid evidence.`);
      exact(e, ["passageId", "quote"], [], `evidence of ${id}`);
      if (!passageIdentifier(e.passageId) || !words(e.quote, 4000) || normalizeEvidenceText(e.quote).length < 3)
        throw new Error(`Record ${id}: invalid evidence citation.`);
      return { passageId: e.passageId, quote: e.quote };
    });
    return { id, kind, certainty: raw.certainty, ...(raw.rationale !== undefined && { rationale: raw.rationale as string }),
      ...(storyTime && { storyTime }), fields, evidence };
  });
  const byId = new Map(records.map(r => [r.id, r]));
  for (const r of records) {
    const schema = LEGACY_RECORD_SCHEMAS[r.kind];
    for (const [name, spec] of Object.entries({ ...schema.required, ...schema.optional })) {
      if (spec.type !== "ref" && spec.type !== "refs") continue;
      const value = r.fields[name];
      if (value === undefined) continue;
      for (const target of (typeof value === "string" ? [value] : value as string[])) {
        const found = byId.get(target);
        if (!found || !spec.kinds.includes(found.kind))
          throw new Error(`Record ${r.id}: ${name} must reference a ${spec.kinds.join(" or ")} record, not ${found ? found.kind : `unknown ${target}`}.`);
        if (target === r.id) throw new Error(`Record ${r.id}: ${name} references itself.`);
      }
    }
    if (r.kind === "relationship" && r.fields.fromRef === r.fields.toRef) throw new Error(`Record ${r.id}: a relationship needs two parties.`);
    if (r.kind === "dialogue" && !r.evidence.some(e => normalizeEvidenceText(e.quote).includes(normalizeEvidenceText(r.fields.utterance as string))))
      throw new Error(`Record ${r.id}: the utterance must appear verbatim in its quoted evidence.`);
  }
  return structuredClone({ version: 1, campaign: input.campaign, extractedBy: input.extractedBy,
    nonHistoricalPassages: [...input.nonHistoricalPassages] as string[], records });
}

export type LegacyExtractionFindingKind =
  | "possible_alias" | "conflicting_balance" | "conflicting_inventory" | "undated_appointment" | "inferred_record" | "uncovered_passage";
export interface LegacyExtractionFinding {
  readonly kind: LegacyExtractionFindingKind;
  readonly recordIds: readonly string[];
  readonly passageIds: readonly string[];
  readonly detail: string;
}
export interface LegacyExtractionReport {
  /** extracted: every passage is cited or declared non-historical. partial: passages remain unexamined. */
  readonly status: "extracted" | "partial";
  readonly campaign: string;
  readonly records: Readonly<Record<LegacyRecordKind, number>>;
  readonly passages: { readonly total: number; readonly cited: number; readonly nonHistorical: number; readonly uncovered: number };
  /** Matters for II.5.3 to reconcile; none of them blocks extraction. */
  readonly findings: readonly LegacyExtractionFinding[];
}

/** Check every citation against the archive, then report coverage and the
 * ambiguities that reconciliation must resolve. Throws on any citation that
 * cannot be traced, because a fact without evidence must not enter history. */
export function validateLegacyExtraction(archiveDir: string, input: unknown): { extraction: LegacyExtraction; report: LegacyExtractionReport } {
  const extraction = parseLegacyExtraction(input);
  const inventory: LegacyInventory = readLegacyInventory(archiveDir);
  if (extraction.campaign !== inventory.campaign) throw new Error("The extraction belongs to a different campaign than the archive.");
  const known = new Set(inventory.sources.flatMap(s => s.text.passages.map(p => p.id)));
  const passageText = new Map<string, string>();
  const textOf = (passageId: string) => {
    if (!known.has(passageId)) throw new Error(`Unknown legacy passage ${passageId}.`);
    let t = passageText.get(passageId);
    if (t === undefined) { t = normalizeEvidenceText(readLegacyPassage(archiveDir, passageId).text); passageText.set(passageId, t); }
    return t;
  };
  const cited = new Set<string>();
  for (const r of extraction.records) for (const e of r.evidence) {
    if (!textOf(e.passageId).includes(normalizeEvidenceText(e.quote)))
      throw new Error(`Record ${r.id}: the quote does not appear in ${e.passageId}.`);
    cited.add(e.passageId);
  }
  for (const p of extraction.nonHistoricalPassages) {
    if (!known.has(p)) throw new Error(`Unknown legacy passage ${p}.`);
    if (cited.has(p)) throw new Error(`Passage ${p} is cited as evidence but declared non-historical.`);
  }

  const findings: LegacyExtractionFinding[] = [];
  const passagesOf = (rs: readonly LegacyRecord[]) => [...new Set(rs.flatMap(r => r.evidence.map(e => e.passageId)))];
  const timeKey = (r: LegacyRecord) => r.storyTime?.date ? `${r.storyTime.date}T${r.storyTime.time ?? ""}` : `label:${canonNameKey(r.storyTime?.label ?? "")}`;
  const group = (rs: LegacyRecord[], key: (r: LegacyRecord) => string) => {
    const m = new Map<string, LegacyRecord[]>();
    for (const r of rs) m.set(key(r), [...(m.get(key(r)) ?? []), r]);
    return [...m.values()];
  };
  for (const kind of ["character", "pokemon", "location"] as const) {
    const names = (r: LegacyRecord) => [r.fields.name, r.fields.nickname, ...((r.fields.aliases as string[] | undefined) ?? [])]
      .filter((n): n is string => typeof n === "string").map(canonNameKey);
    const of = extraction.records.filter(r => r.kind === kind);
    const byName = new Map<string, Set<string>>();
    for (const r of of) for (const n of names(r)) byName.set(n, (byName.get(n) ?? new Set()).add(r.id));
    const seen = new Set<string>();
    for (const [name, ids] of byName) {
      const key = [...ids].sort().join("|");
      if (ids.size < 2 || seen.has(key)) continue;
      seen.add(key);
      const rs = of.filter(r => ids.has(r.id));
      findings.push({ kind: "possible_alias", recordIds: [...ids].sort(), passageIds: passagesOf(rs),
        detail: `${rs.length} ${kind} records share the name "${name}". They may be one ${kind} or several.` });
    }
  }
  for (const [kind, key, value] of [
    ["balance", (r: LegacyRecord) => `${r.fields.holderRef}|${canonNameKey(r.fields.currency as string)}|${timeKey(r)}`, "amount"],
    ["inventory", (r: LegacyRecord) => `${r.fields.holderRef}|${canonNameKey(r.fields.item as string)}|${timeKey(r)}`, "quantity"],
  ] as const) {
    for (const rs of group(extraction.records.filter(r => r.kind === kind), key)) {
      const values = [...new Set(rs.map(r => r.fields[value]))];
      if (values.length > 1) findings.push({ kind: kind === "balance" ? "conflicting_balance" : "conflicting_inventory",
        recordIds: rs.map(r => r.id), passageIds: passagesOf(rs),
        detail: `Sources give different ${value === "amount" ? "amounts" : "quantities"} (${values.join(", ")}) for the same holder at the same story time.` });
    }
  }
  for (const r of extraction.records) {
    if (r.kind === "appointment" && !r.storyTime?.date)
      findings.push({ kind: "undated_appointment", recordIds: [r.id], passageIds: passagesOf([r]),
        detail: `The appointment is dated only as "${r.storyTime!.label}".` });
    if (r.certainty === "inferred")
      findings.push({ kind: "inferred_record", recordIds: [r.id], passageIds: passagesOf([r]), detail: r.rationale! });
  }
  const declared = new Set(extraction.nonHistoricalPassages);
  const uncovered = [...known].filter(p => !cited.has(p) && !declared.has(p));
  for (const p of uncovered)
    findings.push({ kind: "uncovered_passage", recordIds: [], passageIds: [p], detail: "Not yet cited or declared non-historical." });

  const records = Object.fromEntries(LEGACY_RECORD_KINDS.map(k => [k, extraction.records.filter(r => r.kind === k).length])) as Record<LegacyRecordKind, number>;
  return { extraction, report: {
    status: uncovered.length ? "partial" : "extracted", campaign: extraction.campaign, records,
    passages: { total: known.size, cited: cited.size, nonHistorical: declared.size, uncovered: uncovered.length }, findings,
  } };
}

export function loadLegacyExtraction(archiveDir: string, extractionPath: string) {
  return validateLegacyExtraction(archiveDir, JSON.parse(readFileSync(extractionPath, "utf8")));
}

/** Read-only queries over validated history. */
export class LegacyHistory {
  private readonly byId: ReadonlyMap<string, LegacyRecord>;
  constructor(readonly extraction: LegacyExtraction) {
    this.byId = new Map(extraction.records.map(r => [r.id, r]));
  }
  get(id: string): LegacyRecord | undefined { return this.byId.get(id); }
  ofKind(kind: LegacyRecordKind): LegacyRecord[] { return this.extraction.records.filter(r => r.kind === kind); }
  /** Records that reference the given record through any ref field. */
  about(id: string): LegacyRecord[] {
    return this.extraction.records.filter(r => r.id !== id && Object.entries(r.fields).some(([name, v]) =>
      /Refs?$/.test(name) && (v === id || (Array.isArray(v) && v.includes(id)))));
  }
  citing(passageId: string): LegacyRecord[] { return this.extraction.records.filter(r => r.evidence.some(e => e.passageId === passageId)); }
  /** Find character, Pokémon or location records by name, nickname or alias. */
  named(name: string): LegacyRecord[] {
    const key = canonNameKey(name);
    return this.extraction.records.filter(r => [r.fields.name, r.fields.nickname, ...((r.fields.aliases as string[] | undefined) ?? [])]
      .some(n => typeof n === "string" && canonNameKey(n) === key));
  }
  /** Dated records in chronological order. Undated records are listed separately
   * in source order; they are never assigned a guessed date. */
  timeline(): { dated: LegacyRecord[]; undated: LegacyRecord[] } {
    const timed = this.extraction.records.filter(r => r.storyTime);
    const dated = timed.filter(r => r.storyTime!.date).map((r, i) => ({ r, i }))
      .sort((a, b) => `${a.r.storyTime!.date}T${a.r.storyTime!.time ?? "  "}`.localeCompare(`${b.r.storyTime!.date}T${b.r.storyTime!.time ?? "  "}`) || a.i - b.i)
      .map(x => x.r);
    return { dated, undated: timed.filter(r => !r.storyTime!.date) };
  }
}
