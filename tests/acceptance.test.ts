import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { evaluateAcceptance, renderAcceptance, resultKey, validateLedger } from "../engine/acceptance.js";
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
const synthetic = (over: Partial<EvidenceLedger> = {}, textAvailable = true): EvidenceLedger => ({
  version: 1,
  register: { source: "synthetic:register", decisions: 2, textAvailable, note: "Synthetic register for tests." },
  decisions: [
    { id: "001", title: textAvailable ? "Synthetic decision one" : null, citedBy: ["docs/x.md"], evidence: [{ file: "tests/a.test.ts", test: "a" }] },
    { id: "002", title: textAvailable ? "Synthetic decision two" : null, citedBy: [], evidence: [] }
  ],
  exceptions: [], openItems: [], ...over
});

test("the evidence ledger covers all 29 decisions, invents no titles, and cites only tests that exist", () => {
  assert.equal(ledger.decisions.length, 29);
  assert.deepEqual(ledger.decisions.map(d => d.id), Array.from({ length: 29 }, (_, i) => String(i + 1).padStart(3, "0")));
  assert.equal(ledger.register.textAvailable, false);
  assert.ok(ledger.decisions.every(d => d.title === null), "no decision title is guessed without the register");
  assert.deepEqual(ledger.exceptions, [], "no exception is approved on the product owner's behalf");
  for (const d of ledger.decisions) {
    for (const doc of d.citedBy) {
      assert.ok(existsSync(doc), doc);
      assert.ok(citedIn(readFileSync(doc, "utf8")).has(d.id), `${doc} cites decision ${d.id}`);
    }
    assert.equal(d.evidence.length > 0, d.citedBy.length > 0, `decision ${d.id}: evidence only where a document cites it`);
    for (const e of d.evidence) assert.ok(readFileSync(e.file, "utf8").includes(`test(${JSON.stringify(e.test)}`), `${e.file} has "${e.test}"`);
  }
  assert.ok(ledger.openItems.some(o => o.id === "legacy-campaign-acceptance" && o.severity === "critical" && o.status === "open"));
});

test("the current release is not acceptable, and says exactly why", () => {
  const report = evaluateAcceptance(ledger, allPass(ledger));
  assert.equal(report.ready, false);
  assert.deepEqual(report.counts, { accepted: 0, excepted: 0, unconfirmed: 8, failing: 0, no_evidence: 21 });
  assert.match(report.blockers[0]!, /^29 of 29 decisions lack confirmed evidence/);
  assert.ok(report.blockers.some(b => b.includes("legacy-campaign-acceptance (critical")));
  assert.equal(report.blockers.filter(b => b.includes("(high")).length, 5);
  assert.equal(report.notes.length, 2);
  const md = renderAcceptance(report, ledger);
  assert.match(md, /\*\*Release ready: no\*\*/);
  assert.match(md, /register's text is not in this repository/);
});

test("evidence must pass in the same run; a missing or failing cited test blocks release", () => {
  const l = synthetic({ exceptions: [{ decisionId: "002", reason: "Deferred to a later release (synthetic).", approvedBy: "Product owner", approvedOn: "2030-01-02" }] });
  assert.equal(evaluateAcceptance(l, new Map([["tests/a.test.ts::a", "pass"]])).ready, true);
  for (const results of [new Map<string, TestOutcome>(), new Map<string, TestOutcome>([["tests/a.test.ts::a", "fail"]])]) {
    const r = evaluateAcceptance(l, results);
    assert.deepEqual([r.ready, r.decisions[0]!.status], [false, "failing"]);
  }
  // An exception never hides a failing test.
  const both = synthetic({ exceptions: [{ decisionId: "001", reason: "Synthetic.", approvedBy: "Product owner", approvedOn: "2030-01-02" }] });
  assert.equal(evaluateAcceptance(both, new Map([["tests/a.test.ts::a", "fail"]])).decisions[0]!.status, "failing");
  // Without the register text, passing evidence is unconfirmed, not accepted.
  assert.equal(evaluateAcceptance(synthetic({}, false), new Map([["tests/a.test.ts::a", "pass"]])).decisions[0]!.status, "unconfirmed");
  // Unresolved critical and high items block; medium items are reported.
  const items = (severity: "critical" | "high" | "medium") => synthetic({ exceptions: [{ decisionId: "002", reason: "Synthetic.", approvedBy: "Owner", approvedOn: "2030-01-02" }],
    openItems: [{ id: "x", phase: "II.0", severity, status: "open", summary: "Synthetic item." }] });
  const pass = new Map<string, TestOutcome>([["tests/a.test.ts::a", "pass"]]);
  assert.equal(evaluateAcceptance(items("critical"), pass).ready, false);
  assert.equal(evaluateAcceptance(items("high"), pass).ready, false);
  assert.deepEqual([evaluateAcceptance(items("medium"), pass).ready, evaluateAcceptance(items("medium"), pass).notes.length], [true, 1]);
});

test("the ledger refuses guessed titles, unapproved exceptions and unevidenced resolutions", () => {
  const bad = (l: unknown, message: RegExp) => assert.throws(() => validateLedger(l), message);
  const base = synthetic({}, false);
  bad({ ...base, decisions: [{ ...base.decisions[0], title: "Guessed" }, base.decisions[1]] }, /title needs the register/);
  bad({ ...base, decisions: [base.decisions[1], base.decisions[0]] }, /numbered in order/);
  bad({ ...base, decisions: [base.decisions[0]] }, /Expected 2 decisions/);
  bad({ ...base, decisions: [{ ...base.decisions[0], evidence: [{ file: "../secret.ts", test: "a" }] }, base.decisions[1]] }, /invalid evidence/);
  for (const e of [{ decisionId: "001", reason: "r", approvedBy: "", approvedOn: "2030-01-02" }, { decisionId: "001", reason: "r", approvedBy: "Owner", approvedOn: "soon" },
    { decisionId: "009", reason: "r", approvedBy: "Owner", approvedOn: "2030-01-02" }])
    bad({ ...base, exceptions: [e] }, /exception needs/);
  bad({ ...base, openItems: [{ id: "x", phase: "II.0", severity: "high", status: "resolved", summary: "s" }] }, /resolution needs test evidence/);
  bad({ ...base, openItems: [{ id: "x", phase: "II.0", severity: "blocker", status: "open", summary: "s" }] }, /Invalid open item/);
});
