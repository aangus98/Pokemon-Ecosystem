/** Release acceptance (II.11.5): every approved design decision needs passing
 * test evidence or an exception the product owner approved, and no unresolved
 * critical or high item may remain unless the owner deferred it. Pure: test results are supplied by the caller. */
export type Severity = "critical" | "high" | "medium";
export interface EvidenceRef { readonly file: string; readonly test: string }
export type Coverage = "substantial" | "partial" | "pipeline_only" | "later_phase";
/** The owner's sign-off that the evidence satisfies the decision's full wording. */
export interface Confirmation { readonly approvedBy: string; readonly approvedOn: string }
export interface DecisionEntry {
  readonly id: string;
  readonly title: string | null;
  /** The register crosswalk's first-five-phase assessment, kept for traceability. */
  readonly crosswalk: { readonly coverage: Coverage; readonly phases: string; readonly pullRequests: readonly number[] } | null;
  readonly citedBy: readonly string[];
  readonly evidence: readonly EvidenceRef[];
  /** Known unmet parts, each needing work or an approved exception. */
  readonly gaps: readonly string[];
  readonly notes?: string;
  readonly confirmation: Confirmation | null;
}
export interface DecisionException { readonly decisionId: string; readonly reason: string; readonly approvedBy: string; readonly approvedOn: string }
/** The owner's signed decision to ship without an open item, for now. It records
 * the item as a note rather than a blocker; it never marks the work as done. */
export interface Deferral { readonly reason: string; readonly approvedBy: string; readonly approvedOn: string }
export interface OpenItem {
  readonly id: string; readonly phase: string; readonly severity: Severity;
  readonly status: "open" | "needs_review" | "resolved" | "deferred"; readonly summary: string;
  readonly evidence?: readonly EvidenceRef[];
  /** Required exactly when status is "deferred". */
  readonly deferral?: Deferral;
}
export interface EvidenceLedger {
  readonly version: 1;
  /** titlesFrom names where the titles came from; normativeText says whether the full wording is available. */
  readonly register: { readonly source: string; readonly decisions: number; readonly titlesFrom: string | null; readonly normativeText: boolean; readonly note: string };
  readonly decisions: readonly DecisionEntry[];
  readonly exceptions: readonly DecisionException[];
  readonly openItems: readonly OpenItem[];
}
export type TestOutcome = "pass" | "fail";
export type DecisionStatus = "accepted" | "excepted" | "awaiting_confirmation" | "partial" | "failing" | "no_evidence";
export interface DecisionResult { readonly id: string; readonly status: DecisionStatus; readonly detail: string }
export interface AcceptanceReport {
  readonly ready: boolean;
  readonly counts: Readonly<Record<DecisionStatus, number>>;
  readonly decisions: readonly DecisionResult[];
  /** Release blockers: failing evidence, and unresolved critical or high items. */
  readonly blockers: readonly string[];
  /** Reported, not blocking: unresolved medium items, and items the owner deferred. */
  readonly notes: readonly string[];
}

const record = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const text = (x: unknown, max = 500): x is string => typeof x === "string" && x.trim().length > 0 && x.length <= max;
const date = (x: unknown) => typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x) && !Number.isNaN(Date.parse(x + "T00:00:00Z"));
const ref = (x: unknown): x is EvidenceRef => record(x) && Object.keys(x).length === 2 && text(x.file, 200) && /^tests\/[a-z0-9.-]+\.test\.ts$/.test(x.file) && text(x.test, 300);
export const resultKey = (r: EvidenceRef) => r.file + "::" + r.test;

/** Strict schema; ids 001..N exactly once; titles only when the register text is available. */
export function validateLedger(input: unknown): EvidenceLedger {
  if (!record(input) || input.version !== 1 || !record(input.register) || !Array.isArray(input.decisions) || !Array.isArray(input.exceptions) || !Array.isArray(input.openItems))
    throw new Error("Invalid acceptance ledger.");
  const reg = input.register;
  if (!text(reg.source) || !Number.isSafeInteger(reg.decisions) || (reg.decisions as number) < 1 || (reg.titlesFrom !== null && !text(reg.titlesFrom)) ||
    typeof reg.normativeText !== "boolean" || !text(reg.note, 1000) || Object.keys(reg).length !== 5)
    throw new Error("Invalid decision register reference.");
  const n = reg.decisions as number;
  if (input.decisions.length !== n) throw new Error(`Expected ${n} decisions.`);
  const keys = ["id", "title", "crosswalk", "citedBy", "evidence", "gaps", "notes", "confirmation"];
  input.decisions.forEach((d: unknown, i) => {
    if (!record(d) || d.id !== String(i + 1).padStart(3, "0") || Object.keys(d).some(k => !keys.includes(k)) || keys.filter(k => k !== "notes").some(k => !Object.hasOwn(d, k)))
      throw new Error("Decisions must be numbered in order, with every field.");
    if (reg.titlesFrom === null ? d.title !== null : !text(d.title, 200)) throw new Error(`Decision ${d.id}: titles come from the register or stay empty.`);
    const cw = d.crosswalk;
    if (cw !== null && (!record(cw) || Object.keys(cw).length !== 3 || !["substantial", "partial", "pipeline_only", "later_phase"].includes(cw.coverage as string) ||
      !text(cw.phases, 80) || !Array.isArray(cw.pullRequests) || !cw.pullRequests.every(x => Number.isSafeInteger(x) && x > 0))) throw new Error(`Decision ${d.id}: invalid crosswalk.`);
    if (!Array.isArray(d.citedBy) || !d.citedBy.every(c => typeof c === "string" && /^docs\/[A-Za-z0-9.-]+\.md$/.test(c))) throw new Error(`Decision ${d.id}: invalid citation.`);
    if (!Array.isArray(d.evidence) || !d.evidence.every(ref) || new Set(d.evidence.map(e => resultKey(e as EvidenceRef))).size !== d.evidence.length) throw new Error(`Decision ${d.id}: invalid evidence.`);
    if (!Array.isArray(d.gaps) || !d.gaps.every(g => text(g, 400))) throw new Error(`Decision ${d.id}: invalid gaps.`);
    if (d.notes !== undefined && !text(d.notes, 600)) throw new Error(`Decision ${d.id}: invalid notes.`);
    if (d.confirmation !== null) {
      const c = d.confirmation;
      if (!record(c) || Object.keys(c).length !== 2 || !text(c.approvedBy, 120) || !date(c.approvedOn)) throw new Error(`Decision ${d.id}: a confirmation needs its approver and date.`);
      if (!d.evidence.length || d.gaps.length) throw new Error(`Decision ${d.id}: only complete, evidenced decisions can be confirmed; gaps need work or an exception.`);
    }
  });
  const excepted = new Set<string>();
  for (const e of input.exceptions) {
    if (!record(e) || Object.keys(e).length !== 4 || typeof e.decisionId !== "string" || !/^\d{3}$/.test(e.decisionId) || Number(e.decisionId) < 1 || Number(e.decisionId) > n ||
      excepted.has(e.decisionId) || !text(e.reason, 1000) || !text(e.approvedBy, 120) || !date(e.approvedOn))
      throw new Error("An exception needs a decision, a reason, its approver and an approval date.");
    excepted.add(e.decisionId);
  }
  const ids = new Set<string>();
  for (const o of input.openItems) {
    if (!record(o) || !text(o.id, 80) || ids.has(o.id) || !text(o.phase, 20) || !["critical", "high", "medium"].includes(o.severity as string) ||
      !["open", "needs_review", "resolved", "deferred"].includes(o.status as string) || !text(o.summary, 500) ||
      (o.evidence !== undefined && (!Array.isArray(o.evidence) || !o.evidence.every(ref))) || Object.keys(o).some(k => !["id", "phase", "severity", "status", "summary", "evidence", "deferral"].includes(k)))
      throw new Error("Invalid open item.");
    if ((o.status === "deferred") !== (o.deferral !== undefined)) throw new Error(`Open item ${o.id}: a deferral goes with status "deferred", and only with it.`);
    if (o.deferral !== undefined && (!record(o.deferral) || Object.keys(o.deferral).length !== 3 || !text(o.deferral.reason, 1000) || !text(o.deferral.approvedBy, 120) || !date(o.deferral.approvedOn)))
      throw new Error(`Open item ${o.id}: a deferral needs a reason, its approver and an approval date.`);
    if (o.status === "resolved" && !(Array.isArray(o.evidence) && o.evidence.length)) throw new Error(`Open item ${o.id}: resolution needs test evidence.`);
    ids.add(o.id as string);
  }
  return input as unknown as EvidenceLedger;
}

/** Decide release readiness from the ledger and one complete test run. A cited
 * test that did not run counts as failing: evidence must be current. */
export function evaluateAcceptance(ledger: EvidenceLedger, results: ReadonlyMap<string, TestOutcome>): AcceptanceReport {
  const blockers: string[] = [], notes: string[] = [];
  const failing = (refs: readonly EvidenceRef[]) => refs.filter(r => results.get(resultKey(r)) !== "pass");
  const exceptions = new Map(ledger.exceptions.map(e => [e.decisionId, e]));
  const decisions = ledger.decisions.map((d): DecisionResult => {
    const bad = failing(d.evidence);
    if (bad.length) {
      blockers.push(`Decision ${d.id}: ${bad.length} cited test(s) failing or missing.`);
      return { id: d.id, status: "failing", detail: bad.map(resultKey).join("; ") };
    }
    const exception = exceptions.get(d.id);
    if (exception) return { id: d.id, status: "excepted", detail: `Exception approved by ${exception.approvedBy} on ${exception.approvedOn}: ${exception.reason}` };
    if (!d.evidence.length) return { id: d.id, status: "no_evidence", detail: "No test evidence is mapped to this decision." };
    if (d.gaps.length) return { id: d.id, status: "partial", detail: `${d.evidence.length} passing test(s); open: ${d.gaps.join(" ")}` };
    if (!d.confirmation) return { id: d.id, status: "awaiting_confirmation", detail: `${d.evidence.length} passing test(s); awaiting the owner's confirmation against the register's full wording.` };
    return { id: d.id, status: "accepted", detail: `${d.evidence.length} passing test(s); confirmed by ${d.confirmation.approvedBy} on ${d.confirmation.approvedOn}.` };
  });
  for (const o of ledger.openItems) {
    if (o.status === "resolved") {
      const bad = failing(o.evidence ?? []);
      if (bad.length) blockers.push(`${o.phase} ${o.id}: resolution evidence is failing.`);
      continue;
    }
    if (o.status === "deferred") {
      const d = o.deferral!;
      notes.push(`${o.phase} ${o.id} (${o.severity}, deferred by ${d.approvedBy} on ${d.approvedOn}): ${d.reason}`);
      continue;
    }
    (o.severity === "medium" ? notes : blockers).push(`${o.phase} ${o.id} (${o.severity}, ${o.status}): ${o.summary}`);
  }
  const counts = { accepted: 0, excepted: 0, awaiting_confirmation: 0, partial: 0, failing: 0, no_evidence: 0 };
  for (const d of decisions) counts[d.status]++;
  const settled = counts.accepted + counts.excepted;
  if (settled < decisions.length) blockers.unshift(`${decisions.length - settled} of ${decisions.length} decisions lack confirmed evidence or an approved exception.`);
  return { ready: blockers.length === 0, counts, decisions, blockers, notes };
}

/** A short Markdown report for release review. */
export function renderAcceptance(report: AcceptanceReport, ledger: EvidenceLedger): string {
  const lines = [`# Acceptance report`, "", `**Release ready: ${report.ready ? "yes" : "no"}**`, "",
    `Decisions: ${Object.entries(report.counts).map(([k, v]) => `${k.replace(/_/g, " ")} ${v}`).join(", ")}.`, ""];
  lines.push(`> ${ledger.register.note}`, "");
  lines.push("## Blockers", "", ...(report.blockers.length ? report.blockers.map(b => "- " + b) : ["- None."]), "");
  if (report.notes.length) lines.push("## Notes", "", ...report.notes.map(n => "- " + n), "");
  const titles = new Map(ledger.decisions.map(d => [d.id, d.title ?? ""]));
  lines.push("## Decisions", "", "| Decision | Title | Status | Detail |", "| --- | --- | --- | --- |",
    ...report.decisions.map(d => `| ${d.id} | ${titles.get(d.id)} | ${d.status.replace(/_/g, " ")} | ${d.detail.replace(/\|/g, "\\|")} |`));
  return lines.join("\n") + "\n";
}

const COVERAGE: Record<Coverage, string> = { substantial: "Substantial", partial: "Partial", pipeline_only: "Pipeline only", later_phase: "Later phase" };
/** The owner's review sheet: each decision with its crosswalk assessment, test evidence and open gaps. */
export function renderDecisionMap(ledger: EvidenceLedger): string {
  const lines = ["# Design decision evidence map", "",
    "Generated from `acceptance/decision-evidence.json` by `npm run acceptance -- --map`; do not edit by hand.", "",
    `> ${ledger.register.note}`, "",
    "To accept a decision, the owner records a `confirmation` (who and when) on it once the evidence satisfies the register's full wording. A decision with gaps needs the work done or an approved exception first.", ""];
  for (const d of ledger.decisions) {
    lines.push(`## ${d.id} — ${d.title ?? "(title unavailable)"}`, "");
    if (d.crosswalk) lines.push(`Crosswalk (Phases II.1–II.5 only): **${COVERAGE[d.crosswalk.coverage]}**, related phases ${d.crosswalk.phases}; PRs ${d.crosswalk.pullRequests.map(n => "#" + n).join(", ")}.`, "");
    lines.push("Evidence:", "", ...d.evidence.map(e => `- \`${e.file}\`: ${e.test}`), "");
    if (d.notes) lines.push(`Note: ${d.notes}`, "");
    lines.push(d.gaps.length ? "Open gaps:" : "Open gaps: none known.", ...(d.gaps.length ? ["", ...d.gaps.map(g => "- " + g)] : []), "");
    lines.push(`Owner confirmation: ${d.confirmation ? `${d.confirmation.approvedBy}, ${d.confirmation.approvedOn}` : "pending"}.`, "");
  }
  return lines.join("\n");
}
