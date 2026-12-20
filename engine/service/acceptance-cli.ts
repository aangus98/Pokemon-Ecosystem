import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { evaluateAcceptance, renderAcceptance, renderDecisionMap, resultKey, validateLedger } from "../acceptance.js";
import type { TestOutcome } from "../acceptance.js";

/** npm run acceptance (II.11.5): run the whole suite, match its results to the
 * decision evidence ledger and exit non-zero unless the release is acceptable. */
const mapOnly = process.argv.includes("--map");
const work = mapOnly ? "" : mkdtempSync(join(tmpdir(), "acceptance-"));
try {
  const ledger = validateLedger(JSON.parse(readFileSync("acceptance/decision-evidence.json", "utf8")));
  if (mapOnly) {
    // Regenerate the owner's review sheet only; no test run.
    writeFileSync("docs/decision-evidence-map.md", renderDecisionMap(ledger));
    console.log("Wrote docs/decision-evidence-map.md.");
  } else {
  const out = join(work, "results.jsonl");
  const files = readdirSync("tests").filter(f => f.endsWith(".test.ts")).sort().map(f => "tests/" + f);
  const run = spawnSync(process.execPath, ["--import", "tsx", "--test", "--test-reporter=./engine/service/acceptance-reporter.ts", `--test-reporter-destination=${out}`, ...files],
    { stdio: ["ignore", "inherit", "inherit"], env: { ...process.env, NODE_NO_WARNINGS: "1" } });
  const results = new Map<string, TestOutcome>();
  for (const line of readFileSync(out, "utf8").split("\n").filter(Boolean)) {
    const r = JSON.parse(line) as { file: string; test: string; outcome: TestOutcome };
    const key = resultKey(r);
    results.set(key, results.get(key) === "fail" ? "fail" : r.outcome);
  }
  const failed = [...results.values()].filter(x => x === "fail").length;
  const report = evaluateAcceptance(ledger, results);
  const markdown = renderAcceptance(report, ledger) + `\nSuite: ${results.size} tests, ${failed} failing${run.status === 0 ? "" : " (the test run exited with an error)"}.\n`;
  if (process.env.RPG_ACCEPTANCE_REPORT) writeFileSync(resolve(process.env.RPG_ACCEPTANCE_REPORT), markdown);
  console.log(markdown);
  if (!report.ready || failed || run.status !== 0) process.exitCode = 1;
  }
} catch (error) {
  console.error("Acceptance check failed to run: " + (error instanceof Error ? error.message : "unknown error"));
  process.exitCode = 2;
} finally { if (work) rmSync(work, { recursive: true, force: true }); }
