import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { evaluateAcceptance, renderAcceptance, renderDecisionMap, resultKey, validateLedger } from "../engine/acceptance.js";
import type { EvidenceLedger, TestOutcome } from "../engine/acceptance.js";

const ledger = validateLedger(JSON.parse(readFileSync("acceptance/decision-evidence.json", "utf8")));
/** Decision numbers a document cites, as "decisions 001, 005" or "decisions 001–003". */
function citedIn(doc: string): Set<string> {
  const ids = new Set<string>();
  for (const m of doc.matchAll(/decisions?\s+((?:\d{3}(?:\s*[–-]\s*\d{3})?[,\s]*)+)/g))
    for (const part of m[1]!.split(/[,\s]+/).filter(Boolean)) {
      const [a, b = a] = part.split(/[–-]/).map(Number) as [number, number?];
      for (let n = a; n <= b!; n++) ids.add(String(n).padStart(3, "0"));
    }
  return ids;
}
const allPass = (l: EvidenceLedger) => new Map<string, TestOutcome>([...l.decisions.flatMap(d => d.evidence), ...l.openItems.flatMap(o => o.evidence ?? [])].map(r => [resultKey(r), "pass"]));
type Draft = Omit<EvidenceLedger["decisions"][number], "id">;
const entry = (over: Partial<Draft> = {}): Draft => ({ title: "Synthetic decision", crosswalk: null, citedBy: [], evidence: [{ file: "tests/a.test.ts", test: "a" }], gaps: [], confirmation: null, ...over });
const synthetic = (over: Partial<EvidenceLedger> = {}, ...decisions: Partial<Draft>[]): EvidenceLedger => ({
  version: 1,
  register: { source: "synthetic:register", decisions: decisions.length || 1, titlesFrom: "synthetic titles", normativeText: true, note: "Synthetic register for tests." },
  decisions: (decisions.length ? decisions : [{}]).map((d, i) => ({ id: String(i + 1).padStart(3, "0"), ...entry(d) })),
  exceptions: [], openItems: [], ...over
});
const confirmed = { approvedBy: "Product owner", approvedOn: "2030-01-02" };
const exception = (decisionId: string) => ({ decisionId, reason: "Deferred (synthetic).", approvedBy: "Product owner", approvedOn: "2030-01-02" });
const pass = new Map<string, TestOutcome>([["tests/a.test.ts::a", "pass"]]);
/** Register v1.0 titles, as the owner's crosswalk reproduces them. A change here must be deliberate. */
const TITLES = ["Collaborative AI Game Master", "Hybrid World Generation", "Grounded Reinterpretation of Pokémon Canon", "Tiered NPC Intelligence",
  "Complete Historical Archive", "Multigenerational Living World", "Species-Dependent Pokémon Intelligence", "Holistic Life Simulation",
  "Hybrid Contextual Resolution", "Transactional AI Integration", "Platform-Independent Architecture", "Emergent Storytelling with Controlled Narrative Intervention",
  "Variable Temporal Resolution", "Fully Customized Character Creation", "Dual Information Modes", "Modular Simulation Framework", "Selective AI Reasoning",
  "Canon Integrity and Controlled Revision", "Dynamic Social Networks", "Interconnected Economic Simulation", "Hierarchical Geography and Spatial Simulation",
  "Integrated Pokémon Biology", "Contextual Tactical Simulation", "Evidence-Based Scientific Research and Discovery", "Interconnected Institutional Simulation",
  "Contextual Companionship and Domestication", "Structured Legacy Campaign Import", "Continuous Simulation Validation", "Iterative Vertical Development"];

test("the evidence ledger maps all 29 register decisions to tests that exist, and self-approves nothing", () => {
  assert.deepEqual(ledger.decisions.map(d => d.id), Array.from({ length: 29 }, (_, i) => String(i + 1).padStart(3, "0")));
  assert.deepEqual(ledger.decisions.map(d => d.title), TITLES);
  assert.equal(ledger.register.normativeText, false);
  assert.deepEqual(ledger.exceptions, [], "no exception is approved on the product owner's behalf");
  assert.ok(ledger.decisions.every(d => d.confirmation === null), "no decision is confirmed on the product owner's behalf");
  // The crosswalk's own first-five-phase tally: 8 substantial, 10 partial, 1 pipeline-only, 10 later-phase.
  const tally: Record<string, number> = {};
  for (const d of ledger.decisions) tally[d.crosswalk!.coverage] = (tally[d.crosswalk!.coverage] ?? 0) + 1;
  assert.deepEqual(tally, { partial: 10, later_phase: 10, substantial: 8, pipeline_only: 1 });
  for (const d of ledger.decisions) {
    assert.ok(d.evidence.length >= 3, `decision ${d.id} has evidence`);
    for (const doc of d.citedBy) assert.ok(existsSync(doc) && citedIn(readFileSync(doc, "utf8")).has(d.id), `${doc} cites decision ${d.id}`);
    for (const e of d.evidence) assert.ok(readFileSync(e.file, "utf8").includes(`test(${JSON.stringify(e.test)}`), `${e.file} has "${e.test}"`);
  }
  // Gaps the crosswalk and roadmap name stay recorded until work or an exception closes them.
  assert.deepEqual(ledger.decisions.filter(d => d.gaps.length).map(d => d.id), ["001", "002", "003", "011", "012", "014", "021", "027"]);
  assert.ok(ledger.openItems.some(o => o.id === "legacy-campaign-acceptance" && o.severity === "critical" && o.status === "open"));
  // II.4 debt closed by code carries its evidence; what needs primary sources stays open.
  assert.deepEqual(ledger.openItems.filter(o => o.status === "resolved").map(o => o.id), ["ii4-geographic-hierarchy", "ii4-established-character",
    "ii4-persistent-businesses", "ii4-flexible-starting-circumstances", "ii4-organic-local-generation"]);
  assert.deepEqual(ledger.openItems.filter(o => o.status !== "resolved").map(o => o.id), ["legacy-campaign-acceptance", "ii4-regional-connectivity", "ii4-geographic-provenance"]);
  assert.equal(readFileSync("docs/decision-evidence-map.md", "utf8"), renderDecisionMap(ledger), "the review sheet is regenerated with npm run acceptance -- --map");
});

test("the current release is not acceptable, and says exactly why", () => {
  const report = evaluateAcceptance(ledger, allPass(ledger));
  assert.equal(report.ready, false);
  assert.deepEqual(report.counts, { accepted: 0, excepted: 0, awaiting_confirmation: 21, partial: 8, failing: 0, no_evidence: 0 });
  assert.match(report.blockers[0]!, /^29 of 29 decisions lack confirmed evidence/);
  assert.ok(report.blockers.some(b => b.includes("legacy-campaign-acceptance (critical")));
  assert.equal(report.blockers.filter(b => b.includes("(high")).length, 1);
  assert.ok(report.blockers.some(b => b.includes("ii4-regional-connectivity (high")), "connectivity still needs verified sources");
  assert.equal(report.notes.length, 1);
  const md = renderAcceptance(report, ledger);
  assert.match(md, /\*\*Release ready: no\*\*/);
  assert.match(md, /\| 027 \| Structured Legacy Campaign Import \| partial \|/);
});

test("evidence must pass in the same run; gaps need work or an exception; only the owner's confirmation accepts", () => {
  const l = synthetic({ exceptions: [exception("002")] }, { confirmation: confirmed }, { evidence: [] });
  assert.equal(evaluateAcceptance(l, pass).ready, true);
  for (const results of [new Map<string, TestOutcome>(), new Map<string, TestOutcome>([["tests/a.test.ts::a", "fail"]])]) {
    const r = evaluateAcceptance(l, results);
    assert.deepEqual([r.ready, r.decisions[0]!.status], [false, "failing"]);
  }
  // An exception never hides a failing test.
  assert.equal(evaluateAcceptance(synthetic({ exceptions: [exception("001")] }), new Map([["tests/a.test.ts::a", "fail"]])).decisions[0]!.status, "failing");
  assert.deepEqual(evaluateAcceptance(synthetic(), pass).decisions.map(d => d.status), ["awaiting_confirmation"]);
  assert.deepEqual(evaluateAcceptance(synthetic({}, { gaps: ["Something is missing."] }), pass).decisions.map(d => d.status), ["partial"]);
  assert.equal(evaluateAcceptance(synthetic({ exceptions: [exception("001")] }, { gaps: ["Deferred."] }), pass).ready, true, "an approved exception settles a gap");
  // Unresolved critical and high items block; medium items are reported.
  const items = (severity: "critical" | "high" | "medium") => synthetic({ openItems: [{ id: "x", phase: "II.0", severity, status: "open", summary: "Synthetic item." }] }, { confirmation: confirmed });
  assert.equal(evaluateAcceptance(items("critical"), pass).ready, false);
  assert.equal(evaluateAcceptance(items("high"), pass).ready, false);
  assert.deepEqual([evaluateAcceptance(items("medium"), pass).ready, evaluateAcceptance(items("medium"), pass).notes.length], [true, 1]);
  // An owner-signed deferral turns a critical item from a blocker into a note that names who deferred it.
  const deferred = synthetic({ openItems: [{ id: "x", phase: "II.0", severity: "critical", status: "deferred", summary: "Synthetic item.",
    deferral: { reason: "Material not available.", approvedBy: "Synthetic Owner", approvedOn: "2030-01-02" } }] }, { confirmation: confirmed });
  const r = evaluateAcceptance(deferred, pass);
  assert.deepEqual([r.ready, r.blockers, r.notes], [true, [], ["II.0 x (critical, deferred by Synthetic Owner on 2030-01-02): Material not available."]]);
});

test("the ledger refuses guessed titles, unapproved sign-offs and unevidenced resolutions", () => {
  const bad = (l: unknown, message: RegExp) => assert.throws(() => validateLedger(l), message);
  const base = synthetic({}, {}, { evidence: [] });
  bad({ ...base, register: { ...base.register, titlesFrom: null } }, /titles come from the register/);
  bad({ ...base, decisions: [base.decisions[1], base.decisions[0]] }, /numbered in order/);
  bad({ ...base, decisions: [base.decisions[0]] }, /Expected 2 decisions/);
  bad({ ...base, decisions: [{ ...base.decisions[0], evidence: [{ file: "../secret.ts", test: "a" }] }, base.decisions[1]] }, /invalid evidence/);
  bad({ ...base, decisions: [{ ...base.decisions[0], confirmation: { approvedBy: "", approvedOn: "2030-01-02" } }, base.decisions[1]] }, /approver and date/);
  bad({ ...base, decisions: [{ ...base.decisions[0], gaps: ["Open."], confirmation: confirmed }, base.decisions[1]] }, /gaps need work or an exception/);
  bad({ ...base, decisions: [base.decisions[0], { ...base.decisions[1], confirmation: confirmed }] }, /only complete, evidenced decisions/);
  for (const e of [{ ...exception("001"), approvedBy: "" }, { ...exception("001"), approvedOn: "soon" }, exception("009")])
    bad({ ...base, exceptions: [e] }, /exception needs/);
  bad({ ...base, openItems: [{ id: "x", phase: "II.0", severity: "high", status: "resolved", summary: "s" }] }, /resolution needs test evidence/);
  bad({ ...base, openItems: [{ id: "x", phase: "II.0", severity: "blocker", status: "open", summary: "s" }] }, /Invalid open item/);
  const signature = { reason: "r", approvedBy: "Synthetic Owner", approvedOn: "2030-01-02" };
  bad({ ...base, openItems: [{ id: "x", phase: "II.0", severity: "high", status: "deferred", summary: "s" }] }, /deferral goes with status "deferred"/);
  bad({ ...base, openItems: [{ id: "x", phase: "II.0", severity: "high", status: "open", summary: "s", deferral: signature }] }, /deferral goes with status "deferred"/);
  for (const deferral of [{ ...signature, approvedBy: "" }, { ...signature, approvedOn: "YYYY-MM-DD" }, { ...signature, extra: true }])
    bad({ ...base, openItems: [{ id: "x", phase: "II.0", severity: "high", status: "deferred", summary: "s", deferral }] }, /deferral needs/);
});

test("drafted exception requests are valid ledger entries once the owner signs them, and none is in the ledger", () => {
  assert.deepEqual(ledger.exceptions, [], "no exception is recorded on the owner's behalf");
  const doc = readFileSync("docs/acceptance-exception-requests.md", "utf8");
  assert.match(doc, /Status: DRAFT/);
  const blocks = [...doc.matchAll(/```json\n([\s\S]*?)\n```/g)].map(m => JSON.parse(m[1]!) as Record<string, unknown>);
  const drafts = blocks.filter(b => "decisionId" in b) as { decisionId: string; approvedBy: string; approvedOn: string }[];
  const deferrals = blocks.filter(b => "deferral" in b) as { id: string; status: string; deferral: { reason: string; approvedBy: string; approvedOn: string } }[];
  assert.equal(drafts.length + deferrals.length, blocks.length);
  assert.ok(ledger.openItems.every(o => o.status !== "deferred"), "no open item is deferred on the owner's behalf");
  assert.deepEqual(drafts.map(d => d.decisionId), ["001", "011", "003", "002", "021", "027", "012"]);
  for (const d of drafts) assert.deepEqual([d.approvedBy, d.approvedOn], ["OWNER NAME", "YYYY-MM-DD"], `draft ${d.decisionId} is unsigned`);
  // Unsigned drafts are refused; signed ones validate and settle only gapped decisions.
  assert.throws(() => validateLedger({ ...ledger, exceptions: drafts }), /approver and an approval date/);
  const signed = validateLedger({ ...ledger, exceptions: drafts.map(d => ({ ...d, approvedBy: "Synthetic Owner", approvedOn: "2027-01-01" })) });
  for (const d of drafts) assert.ok(ledger.decisions.find(x => x.id === d.decisionId)!.gaps.length, `decision ${d.decisionId} has a gap to except`);
  const report = evaluateAcceptance(signed, allPass(signed));
  assert.equal(report.counts.excepted, 7);
  assert.equal(report.ready, false, "open items and unconfirmed decisions still block");
  // The deferral drafts name the two blocking items; signed, only unconfirmed decisions still block.
  assert.deepEqual(deferrals.map(d => [d.id, d.status]), [["legacy-campaign-acceptance", "deferred"], ["ii4-regional-connectivity", "deferred"]]);
  for (const d of deferrals) assert.deepEqual([d.deferral.approvedBy, d.deferral.approvedOn], ["OWNER NAME", "YYYY-MM-DD"], `deferral of ${d.id} is unsigned`);
  const sign = (o: { deferral: object }) => ({ ...o, deferral: { ...o.deferral, approvedBy: "Synthetic Owner", approvedOn: "2027-01-01" } });
  const withDeferrals = (signOff: boolean) => ({ ...signed, openItems: signed.openItems.map(o => {
    const d = deferrals.find(x => x.id === o.id);
    return d ? { ...o, ...(signOff ? sign(d) : d) } : o;
  }) });
  assert.throws(() => validateLedger(withDeferrals(false)), /deferral needs/);
  const both = evaluateAcceptance(validateLedger(withDeferrals(true)), allPass(signed));
  assert.deepEqual(both.blockers, ["22 of 29 decisions lack confirmed evidence or an approved exception."]);
  assert.equal(both.notes.filter(n => n.includes("deferred by Synthetic Owner")).length, 2);
});

test("the III.0 audit lists every decision with its current ledger status and records no sign-off", () => {
  const audit = readFileSync("docs/phase-III/III.0-requirements-audit.md", "utf8");
  const report = evaluateAcceptance(ledger, allPass(ledger));
  const rows = new Map([...audit.matchAll(/^\| (\d{3}) \| [^|]+ \| ([a-z ]+) \|/gm)].map(m => [m[1]!, m[2]!]));
  assert.deepEqual([...rows.keys()], ledger.decisions.map(d => d.id), "all 29 decisions, in order");
  for (const d of report.decisions) assert.equal(rows.get(d.id), d.status.replace(/_/g, " "), `decision ${d.id} matches the ledger`);
  assert.match(audit, /Full-wording review: \*\*pending \(owner\)\*\* for all 29\./);
  assert.ok(ledger.decisions.every(d => d.confirmation === null) && ledger.exceptions.length === 0);
});
