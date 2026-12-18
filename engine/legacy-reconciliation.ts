/** Phase II.5.3 — reconciliation of extracted legacy history.
 *
 * Reviewer decisions are kept in a separate reconciliation file that is
 * layered over the II.5.2 extraction. The extraction is never edited: merged
 * identities, chosen balances and assigned dates are a view with provenance,
 * and every decision carries its rationale. The file is pinned to the exact
 * extraction bytes, so changed evidence forces a fresh review.
 *
 * Anything the reviewer cannot settle is recorded as an explicit unresolved
 * gap. Nothing is filled in by default. */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { canonNameKey } from "./canon.js";
import { LEGACY_RECORD_SCHEMAS, validateLegacyExtraction } from "./legacy-extraction.js";
import type { LegacyExtraction, LegacyExtractionReport, LegacyFieldValue, LegacyRecord, LegacyRecordKind, LegacyStoryTime } from "./legacy-extraction.js";

interface DecisionBase { readonly id: string; readonly rationale: string }
export type LegacyDecision = DecisionBase & (
  /** These records describe one character, Pokémon or location; primaryId names the identity. */
  | { readonly type: "same_identity"; readonly recordIds: readonly string[]; readonly primaryId: string }
  /** These records share a name but are different individuals or places. */
  | { readonly type: "distinct_identities"; readonly recordIds: readonly string[] }
  /** Of conflicting balance or inventory records, chosenId is the one to rely on. */
  | { readonly type: "prefer_value"; readonly recordIds: readonly string[]; readonly chosenId: string }
  | { readonly type: "accept_inference"; readonly recordId: string }
  /** Exclude a record from reconciled history. The extraction still holds it. */
  | { readonly type: "reject_record"; readonly recordId: string }
  /** Give a date to a record the sources only date by wording. */
  | { readonly type: "date_record"; readonly recordId: string; readonly date: string; readonly time?: string }
  /** Who keeps a Pokémon from a date on; since null means from the start of the record. */
  | { readonly type: "custody"; readonly pokemonId: string; readonly keeperId: string;
      readonly since: { readonly date: string; readonly time?: string } | null; readonly basisRecordIds: readonly string[] }
  /** A gap or contradiction that stays open, stated as a question. */
  | { readonly type: "unresolved"; readonly recordIds: readonly string[]; readonly passageIds: readonly string[] }
);
export type LegacyDecisionType = LegacyDecision["type"];
export interface LegacyReconciliation {
  readonly version: 1;
  readonly campaign: string;
  /** SHA-256 of the extraction file these decisions were made against. */
  readonly extractionSha256: string;
  readonly reconciledBy: string;
  readonly decisions: readonly LegacyDecision[];
}

const DECISION_FIELDS: Readonly<Record<LegacyDecisionType, { required: string[]; optional: string[] }>> = {
  same_identity: { required: ["recordIds", "primaryId"], optional: [] },
  distinct_identities: { required: ["recordIds"], optional: [] },
  prefer_value: { required: ["recordIds", "chosenId"], optional: [] },
  accept_inference: { required: ["recordId"], optional: [] },
  reject_record: { required: ["recordId"], optional: [] },
  date_record: { required: ["recordId", "date"], optional: ["time"] },
  custody: { required: ["pokemonId", "keeperId", "since", "basisRecordIds"], optional: [] },
  unresolved: { required: ["recordIds", "passageIds"], optional: [] },
};
const IDENTITY_KINDS: readonly LegacyRecordKind[] = ["character", "pokemon", "location"];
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
const ids = (x: unknown, min: number, check = identifier): x is string[] =>
  Array.isArray(x) && x.length >= min && x.length <= 256 && new Set(x).size === x.length && x.every(check);
function exact(x: Record<string, unknown>, required: string[], optional: string[], what: string): void {
  const missing = required.find(k => !Object.hasOwn(x, k)), extra = Object.keys(x).find(k => ![...required, ...optional].includes(k));
  if (missing || extra) throw new Error(`Invalid ${what}: ${missing ? `missing ${missing}` : `unexpected ${extra}`}.`);
}

/** Structural validation of the reconciliation file, without the extraction. */
export function parseLegacyReconciliation(input: unknown): LegacyReconciliation {
  if (!object(input)) throw new Error("Invalid legacy reconciliation.");
  exact(input, ["version", "campaign", "extractionSha256", "reconciledBy", "decisions"], [], "legacy reconciliation");
  if (input.version !== 1 || !identifier(input.campaign) || typeof input.extractionSha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(input.extractionSha256) || !words(input.reconciledBy, 200) ||
    !Array.isArray(input.decisions) || input.decisions.length > 100000)
    throw new Error("Unsupported legacy reconciliation.");
  const seen = new Set<string>();
  const decisions = input.decisions.map((raw): LegacyDecision => {
    if (!object(raw) || typeof raw.type !== "string" || !Object.hasOwn(DECISION_FIELDS, raw.type)) throw new Error("Invalid legacy decision type.");
    const type = raw.type as LegacyDecisionType, spec = DECISION_FIELDS[type];
    exact(raw, ["id", "type", "rationale", ...spec.required], spec.optional, `decision ${String(raw.id)}`);
    if (!identifier(raw.id) || seen.has(raw.id)) throw new Error(`Invalid or duplicate decision identity: ${String(raw.id)}.`);
    const id = raw.id; seen.add(id);
    const bad = (what: string) => new Error(`Decision ${id}: invalid ${what}.`);
    if (!words(raw.rationale)) throw bad("rationale");
    const rationale = raw.rationale;
    switch (type) {
      case "same_identity":
        if (!ids(raw.recordIds, 2)) throw bad("recordIds");
        if (!identifier(raw.primaryId) || !raw.recordIds.includes(raw.primaryId)) throw bad("primaryId");
        return { id, type, rationale, recordIds: raw.recordIds, primaryId: raw.primaryId };
      case "distinct_identities":
        if (!ids(raw.recordIds, 2)) throw bad("recordIds");
        return { id, type, rationale, recordIds: raw.recordIds };
      case "prefer_value":
        if (!ids(raw.recordIds, 2)) throw bad("recordIds");
        if (!identifier(raw.chosenId) || !raw.recordIds.includes(raw.chosenId)) throw bad("chosenId");
        return { id, type, rationale, recordIds: raw.recordIds, chosenId: raw.chosenId };
      case "accept_inference": case "reject_record":
        if (!identifier(raw.recordId)) throw bad("recordId");
        return { id, type, rationale, recordId: raw.recordId };
      case "date_record":
        if (!identifier(raw.recordId)) throw bad("recordId");
        if (!validDate(raw.date) || (raw.time !== undefined && !validTime(raw.time))) throw bad("date");
        return { id, type, rationale, recordId: raw.recordId, date: raw.date, ...(raw.time !== undefined && { time: raw.time as string }) };
      case "custody": {
        if (!identifier(raw.pokemonId)) throw bad("pokemonId");
        if (!identifier(raw.keeperId)) throw bad("keeperId");
        if (!ids(raw.basisRecordIds, 1)) throw bad("basisRecordIds");
        let since: { date: string; time?: string } | null = null;
        if (raw.since !== null) {
          if (!object(raw.since)) throw bad("since");
          exact(raw.since, ["date"], ["time"], `since of ${id}`);
          if (!validDate(raw.since.date) || (raw.since.time !== undefined && !validTime(raw.since.time))) throw bad("since");
          since = { date: raw.since.date, ...(raw.since.time !== undefined && { time: raw.since.time as string }) };
        }
        return { id, type, rationale, pokemonId: raw.pokemonId, keeperId: raw.keeperId, since, basisRecordIds: raw.basisRecordIds };
      }
      case "unresolved":
        if (!Array.isArray(raw.recordIds) || !Array.isArray(raw.passageIds) || !ids(raw.recordIds, 0) || !ids(raw.passageIds, 0, passageIdentifier) ||
          raw.recordIds.length + raw.passageIds.length === 0) throw bad("references");
        return { id, type, rationale, recordIds: raw.recordIds, passageIds: raw.passageIds };
    }
  });
  return structuredClone({ version: 1, campaign: input.campaign, extractionSha256: input.extractionSha256, reconciledBy: input.reconciledBy, decisions });
}

export interface LegacyIdentity {
  /** The primary record's ID, used for every reference after reconciliation. */
  readonly id: string;
  readonly kind: LegacyRecordKind;
  readonly recordIds: readonly string[];
  readonly names: readonly string[];
  /** Pokémon only: every species the merged records give, e.g. before and after evolution. */
  readonly species?: readonly string[];
  readonly decisionIds: readonly string[];
}
export interface ReconciledRecord {
  readonly id: string;
  readonly kind: LegacyRecordKind;
  /** References rewritten to identity IDs; the extraction's own values are untouched. */
  readonly fields: Readonly<Record<string, LegacyFieldValue>>;
  readonly storyTime?: LegacyStoryTime;
  readonly certainty: "stated" | "inferred";
  readonly passageIds: readonly string[];
  /** Decisions that shaped this view of the record. */
  readonly decisionIds: readonly string[];
}
export interface CustodyPeriod {
  readonly keeperId: string;
  readonly since: { readonly date: string; readonly time?: string } | null;
  /** The custody decision, or null when it comes straight from the extraction's keeperRef. */
  readonly decisionId: string | null;
  readonly basisRecordIds: readonly string[];
}
export interface CurrentBalance {
  readonly holderId: string;
  readonly currency: string;
  readonly amount: number;
  readonly asOf: { readonly date: string; readonly time?: string };
  readonly recordId: string;
}
export type OpenIssueKind =
  | "unexamined_passage" | "undecided_alias" | "unreviewed_inference" | "undated_appointment" | "conflicting_values" | "conflicting_custody";
export interface OpenIssue {
  readonly kind: OpenIssueKind;
  readonly recordIds: readonly string[];
  readonly passageIds: readonly string[];
  readonly detail: string;
}
export interface LegacyReconciliationResult {
  /** reconciled: nothing is left undecided; explicit unresolved gaps are allowed. open: issues remain. */
  readonly status: "reconciled" | "open";
  readonly campaign: string;
  readonly identities: readonly LegacyIdentity[];
  readonly records: readonly ReconciledRecord[];
  readonly rejectedRecordIds: readonly string[];
  /** Balance or inventory records set aside by a prefer_value decision. They stay in history but are never current. */
  readonly overruledRecordIds: readonly string[];
  readonly custody: Readonly<Record<string, readonly CustodyPeriod[]>>;
  /** Latest dated balance per holder and currency. Undated balances stay in records only. */
  readonly balances: readonly CurrentBalance[];
  readonly unresolved: readonly Extract<LegacyDecision, { type: "unresolved" }>[];
  readonly openIssues: readonly OpenIssue[];
  /** Decisions that no longer apply to anything, e.g. preferring a value that no longer conflicts. */
  readonly unusedDecisionIds: readonly string[];
}

const timeKey = (t: LegacyStoryTime | undefined) => t?.date ? `${t.date}T${t.time ?? ""}` : `label:${canonNameKey(t?.label ?? "")}`;
const moment = (d: { date: string; time?: string } | null) => d ? `${d.date}T${d.time ?? "  "}` : "";

/** Apply reviewer decisions to a validated extraction. Throws when a decision
 * is inconsistent with the evidence; reports what is still undecided. */
export function reconcileLegacyHistory(
  extraction: LegacyExtraction, report: LegacyExtractionReport, extractionSha256: string, input: unknown,
): LegacyReconciliationResult {
  const rec = parseLegacyReconciliation(input);
  if (rec.campaign !== extraction.campaign) throw new Error("The reconciliation belongs to a different campaign.");
  if (rec.extractionSha256 !== extractionSha256)
    throw new Error("The extraction has changed since these decisions were made. Review them and update extractionSha256.");
  const byId = new Map(extraction.records.map(r => [r.id, r]));
  const record = (id: string, decision: string, kinds?: readonly LegacyRecordKind[]) => {
    const r = byId.get(id);
    if (!r) throw new Error(`Decision ${decision}: unknown record ${id}.`);
    if (kinds && !kinds.includes(r.kind)) throw new Error(`Decision ${decision}: ${id} is a ${r.kind}, not a ${kinds.join(" or ")}.`);
    return r;
  };
  const used = new Set<string>();
  const of = <T extends LegacyDecisionType>(type: T) => rec.decisions.filter((d): d is Extract<LegacyDecision, { type: T }> => d.type === type);
  const unresolved = of("unresolved");
  const knownPassages = new Set(extraction.records.flatMap(r => r.evidence.map(e => e.passageId)).concat(extraction.nonHistoricalPassages));
  const uncoveredPassages = new Set(report.findings.filter(f => f.kind === "uncovered_passage").map(f => f.passageIds[0]!));
  for (const d of unresolved) {
    for (const id of d.recordIds) record(id, d.id);
    for (const p of d.passageIds) if (!knownPassages.has(p) && !uncoveredPassages.has(p)) throw new Error(`Decision ${d.id}: unknown passage ${p}.`);
    used.add(d.id);
  }
  const openedFor = (recordIds: readonly string[], passageIds: readonly string[] = []) => unresolved.find(d =>
    recordIds.every(id => d.recordIds.includes(id)) && passageIds.every(p => d.passageIds.includes(p)));

  // Rejections and accepted inferences.
  const rejected = new Map<string, string>(), accepted = new Map<string, string>();
  for (const d of of("reject_record")) {
    record(d.recordId, d.id);
    if (rejected.has(d.recordId)) throw new Error(`Decision ${d.id}: ${d.recordId} is already rejected.`);
    rejected.set(d.recordId, d.id); used.add(d.id);
  }
  for (const d of of("accept_inference")) {
    const r = record(d.recordId, d.id);
    if (r.certainty !== "inferred") throw new Error(`Decision ${d.id}: ${d.recordId} is stated, not inferred.`);
    if (rejected.has(d.recordId) || accepted.has(d.recordId)) throw new Error(`Decision ${d.id}: ${d.recordId} is already decided.`);
    accepted.set(d.recordId, d.id); used.add(d.id);
  }
  const live = (id: string, decision: string) => {
    if (rejected.has(id)) throw new Error(`Decision ${decision}: ${id} is rejected and cannot be relied on.`);
  };

  // Identities.
  const canonical = new Map<string, string>(), identityDecisions = new Map<string, string[]>();
  for (const d of of("same_identity")) {
    const kinds = new Set(d.recordIds.map(id => record(id, d.id, IDENTITY_KINDS).kind));
    if (kinds.size !== 1) throw new Error(`Decision ${d.id}: only records of the same kind can be one identity.`);
    for (const id of d.recordIds) {
      live(id, d.id);
      if (canonical.has(id)) throw new Error(`Decision ${d.id}: ${id} already belongs to another identity.`);
      canonical.set(id, d.primaryId);
    }
    identityDecisions.set(d.primaryId, [d.id]); used.add(d.id);
  }
  const canon = (id: string) => canonical.get(id) ?? id;
  for (const d of of("distinct_identities")) {
    for (const id of d.recordIds) record(id, d.id, IDENTITY_KINDS);
    if (new Set(d.recordIds.map(canon)).size !== d.recordIds.length)
      throw new Error(`Decision ${d.id}: records declared distinct were also merged into one identity.`);
    used.add(d.id);
  }
  const identities: LegacyIdentity[] = [];
  for (const r of extraction.records) {
    if (!IDENTITY_KINDS.includes(r.kind) || rejected.has(r.id) || canon(r.id) !== r.id) continue;
    const members = extraction.records.filter(m => !rejected.has(m.id) && canon(m.id) === r.id);
    const names = [...new Set(members.flatMap(m => [m.fields.name, m.fields.nickname, ...((m.fields.aliases as string[] | undefined) ?? [])])
      .filter((n): n is string => typeof n === "string"))];
    const species = r.kind === "pokemon" ? [...new Set(members.map(m => m.fields.species as string))] : undefined;
    identities.push({ id: r.id, kind: r.kind, recordIds: members.map(m => m.id), names, ...(species && { species }),
      decisionIds: identityDecisions.get(r.id) ?? [] });
  }

  // Dates.
  const dated = new Map<string, Extract<LegacyDecision, { type: "date_record" }>>();
  for (const d of of("date_record")) {
    const r = record(d.recordId, d.id);
    live(d.recordId, d.id);
    if (r.storyTime?.date) throw new Error(`Decision ${d.id}: ${d.recordId} is already dated by its evidence.`);
    if (dated.has(d.recordId)) throw new Error(`Decision ${d.id}: ${d.recordId} is dated twice.`);
    dated.set(d.recordId, d); used.add(d.id);
  }

  // The reconciled view of every surviving record.
  const records: ReconciledRecord[] = [];
  for (const r of extraction.records) {
    if (rejected.has(r.id)) continue;
    const decisionIds: string[] = [];
    const schema = LEGACY_RECORD_SCHEMAS[r.kind];
    const fields: Record<string, LegacyFieldValue> = {};
    for (const [name, value] of Object.entries(r.fields)) {
      const spec = schema.required[name] ?? schema.optional[name];
      if (spec?.type === "ref" || spec?.type === "refs") {
        const targets = (typeof value === "string" ? [value] : value as string[]);
        for (const t of targets) if (rejected.has(t))
          throw new Error(`Record ${r.id} refers to rejected record ${t}; reject or re-point ${r.id} as well.`);
        const mapped = [...new Set(targets.map(canon))];
        for (const t of targets) if (canon(t) !== t) decisionIds.push(...(identityDecisions.get(canon(t)) ?? []));
        fields[name] = spec.type === "ref" ? mapped[0]! : mapped;
      } else fields[name] = value;
    }
    if (r.kind === "relationship" && fields.fromRef === fields.toRef)
      throw new Error(`Record ${r.id}: merging identities leaves a relationship with only one party.`);
    if (canon(r.id) !== r.id || identityDecisions.has(r.id)) decisionIds.push(...(identityDecisions.get(canon(r.id)) ?? []));
    const date = dated.get(r.id);
    let storyTime = r.storyTime;
    if (date) { storyTime = { label: r.storyTime?.label ?? "dated in reconciliation", date: date.date, ...(date.time && { time: date.time }) }; decisionIds.push(date.id); }
    if (accepted.has(r.id)) decisionIds.push(accepted.get(r.id)!);
    records.push({ id: r.id, kind: r.kind, fields, ...(storyTime && { storyTime }), certainty: r.certainty,
      passageIds: [...new Set(r.evidence.map(e => e.passageId))], decisionIds: [...new Set(decisionIds)] });
  }
  const view = new Map(records.map(r => [r.id, r]));

  const openIssues: OpenIssue[] = [];
  const issue = (kind: OpenIssueKind, rs: readonly string[], detail: string, passageIds?: readonly string[]) => {
    const passages = passageIds ?? [...new Set(rs.flatMap(id => byId.get(id)?.evidence.map(e => e.passageId) ?? []))];
    if (openedFor(rs, passageIds ?? [])) return;
    openIssues.push({ kind, recordIds: rs, passageIds: passages, detail });
  };

  for (const p of uncoveredPassages) issue("unexamined_passage", [], "Neither cited, declared non-historical, nor marked unresolved.", [p]);
  for (const f of report.findings) {
    if (f.kind === "possible_alias") {
      const rs = f.recordIds.filter(id => !rejected.has(id));
      const undecided = rs.some((a, i) => rs.slice(i + 1).some(b => canon(a) !== canon(b) &&
        !of("distinct_identities").some(d => d.recordIds.includes(a) && d.recordIds.includes(b)) &&
        !unresolved.some(d => d.recordIds.includes(a) && d.recordIds.includes(b))));
      if (undecided) issue("undecided_alias", rs, f.detail);
    }
    if (f.kind === "inferred_record" && !rejected.has(f.recordIds[0]!) && !accepted.has(f.recordIds[0]!))
      issue("unreviewed_inference", f.recordIds, f.detail);
    if (f.kind === "undated_appointment" && !rejected.has(f.recordIds[0]!) && !dated.has(f.recordIds[0]!))
      issue("undated_appointment", f.recordIds, f.detail);
  }

  // Conflicting values are recomputed after identities merge, so two aliases'
  // balances on the same day are caught even if II.5.2 could not see them.
  const preferred = new Set<string>(), overruled = new Set<string>();
  for (const d of of("prefer_value")) {
    for (const id of d.recordIds) { record(id, d.id, ["balance", "inventory"]); live(id, d.id); }
    if (d.recordIds.some(id => preferred.has(id) || overruled.has(id))) throw new Error(`Decision ${d.id}: a record is already part of another preference.`);
    preferred.add(d.chosenId);
    for (const id of d.recordIds) if (id !== d.chosenId) overruled.add(id);
  }
  const groups = new Map<string, ReconciledRecord[]>();
  for (const r of records) {
    if (r.kind !== "balance" && r.kind !== "inventory") continue;
    const what = r.kind === "balance" ? canonNameKey(r.fields.currency as string) : canonNameKey(r.fields.item as string);
    const key = JSON.stringify([r.kind, r.fields.holderRef, what, timeKey(r.storyTime)]);
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const value = (r: ReconciledRecord) => r.kind === "balance" ? r.fields.amount : r.fields.quantity;
  for (const g of groups.values()) {
    if (new Set(g.map(value)).size < 2) continue;
    const pref = of("prefer_value").find(d => g.every(r => d.recordIds.includes(r.id)));
    if (pref) { used.add(pref.id); continue; }
    issue("conflicting_values", g.map(r => r.id),
      `Different ${g[0]!.kind === "balance" ? "amounts" : "quantities"} (${[...new Set(g.map(value))].join(", ")}) for the same holder at the same story time.`);
  }
  const reliable = records.filter(r => !overruled.has(r.id));

  // Custody.
  const custody: Record<string, CustodyPeriod[]> = {};
  for (const d of of("custody")) {
    const p = record(d.pokemonId, d.id, ["pokemon"]), k = record(d.keeperId, d.id, ["character"]);
    live(p.id, d.id); live(k.id, d.id);
    for (const b of d.basisRecordIds) { record(b, d.id); live(b, d.id); }
    const pid = canon(p.id);
    const periods = custody[pid] ??= [];
    if (periods.some(x => moment(x.since) === moment(d.since))) throw new Error(`Decision ${d.id}: ${pid} already has a keeper from that moment.`);
    periods.push({ keeperId: canon(k.id), since: d.since, decisionId: d.id, basisRecordIds: d.basisRecordIds });
    used.add(d.id);
  }
  for (const identity of identities.filter(i => i.kind === "pokemon")) {
    const periods = custody[identity.id];
    if (periods) { periods.sort((a, b) => moment(a.since).localeCompare(moment(b.since))); continue; }
    const keepers = new Map<string, string[]>();
    for (const id of identity.recordIds) {
      const keeper = view.get(id)?.fields.keeperRef;
      if (typeof keeper === "string") keepers.set(keeper, [...(keepers.get(keeper) ?? []), id]);
    }
    if (keepers.size === 1) {
      const [keeperId, basis] = [...keepers][0]!;
      custody[identity.id] = [{ keeperId, since: null, decisionId: null, basisRecordIds: basis }];
    } else if (keepers.size > 1)
      issue("conflicting_custody", identity.recordIds, `Records name ${keepers.size} different keepers (${[...keepers.keys()].join(", ")}) without a custody decision.`);
  }

  // Current balances: the latest dated, reliable balance per holder and currency.
  const latest = new Map<string, ReconciledRecord>();
  for (const r of reliable) {
    if (r.kind !== "balance" || !r.storyTime?.date) continue;
    const key = JSON.stringify([r.fields.holderRef, canonNameKey(r.fields.currency as string)]);
    const prev = latest.get(key);
    if (!prev || moment(r.storyTime as { date: string; time?: string }) >= moment(prev.storyTime as { date: string; time?: string })) latest.set(key, r);
  }
  const balances: CurrentBalance[] = [...latest.values()].map(r => ({
    holderId: r.fields.holderRef as string, currency: r.fields.currency as string, amount: r.fields.amount as number,
    asOf: { date: r.storyTime!.date!, ...(r.storyTime!.time && { time: r.storyTime!.time }) }, recordId: r.id,
  }));

  const rejectedRecordIds = [...rejected.keys()];
  return {
    status: openIssues.length ? "open" : "reconciled", campaign: extraction.campaign, identities, records, rejectedRecordIds,
    overruledRecordIds: [...overruled], custody, balances, unresolved, openIssues, unusedDecisionIds: rec.decisions.filter(d => !used.has(d.id)).map(d => d.id),
  };
}

export const extractionDigest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** Load and validate the archive, extraction and reconciliation files together. */
export function loadLegacyReconciliation(archiveDir: string, extractionPath: string, reconciliationPath: string): LegacyReconciliationResult {
  const bytes = readFileSync(extractionPath);
  const { extraction, report } = validateLegacyExtraction(archiveDir, JSON.parse(bytes.toString("utf8")));
  return reconcileLegacyHistory(extraction, report, extractionDigest(bytes), JSON.parse(readFileSync(reconciliationPath, "utf8")));
}
