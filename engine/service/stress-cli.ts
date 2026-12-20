/**
 * Phase II.10.5 — long-term stress test.
 *
 *   npm run stress -- [--years 100] [--replay-from 50] [--seed century] [--out report.json]
 *
 * Founds the synthetic Saltmarsh province and runs it year by year, auditing every year.
 * It saves the world at the replay year, carries on to the end, then reloads that save and
 * replays the rest, comparing the world year by year. Over a run of a hundred years or more
 * it also checks the Phase II.10 exit gate. It prints a summary every ten years, writes the
 * full yearly report (with each year's wall-clock cost) as JSON if asked, and exits non-zero
 * if any audit, replay or gate check fails. */
import { writeFileSync } from "node:fs";

import { CenturyRun, checkExitGate } from "../../scenarios/century.js";
import type { GateCheck, YearReport } from "../../scenarios/century.js";
import { WorldState } from "../../saves/worldstate.js";

function flag(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}
const years = Number(flag("years", "100")), replayFrom = Number(flag("replay-from", String(Math.floor(years / 2)))), seed = flag("seed", "century")!, out = flag("out");
if (!Number.isSafeInteger(years) || years < 1 || years > 500) throw new Error("--years must be from 1 to 500.");
if (!Number.isSafeInteger(replayFrom) || replayFrom < 0 || replayFrom >= years) throw new Error("--replay-from must be from 0 to one less than --years.");

const clock = () => performance.now();
const kb = (n: number) => `${Math.round(n / 1024)} KB`;
const line = (r: YearReport, ms: number) =>
  `${r.date}  ${String(r.people.living).padStart(4)} living ${String(r.people.deceased).padStart(4)} dead  gen ${r.people.generations}  ` +
  `${Object.entries(r.settlements).map(([k, v]) => `${k} ${v}`).join(", ")}  tech ${r.technologies.length}  tx ${r.money.transactions}  ` +
  `save ${kb(r.storage.total)}  ${ms} ms  ${r.issues.length ? `ISSUES: ${r.issues.join("; ")}` : "audit clean"}`;

console.log(`Founding the Saltmarsh province (seed ${seed}); running ${years} years, replaying from year ${replayFrom}.`);
const run = CenturyRun.found(seed, clock);
let saved: string | null = replayFrom === 0 ? run.world.toJSON() : null;
run.run(years, r => {
  if (r.year % 10 === 0 || r.year === years || r.issues.length) console.log(line(r, run.wallMs.at(-1)!));
  if (r.year === replayFrom) saved = run.world.toJSON();
});

console.log(`\nReplaying years ${replayFrom + 1}–${years} from the saved world of year ${replayFrom}.`);
const replay = new CenturyRun(WorldState.fromSnapshot(JSON.parse(saved!)), clock);
const mismatches: number[] = [];
replay.run(years - replayFrom, r => { const original = run.reports[replayFrom + r.year - 1]!; if (original.digest !== r.digest) mismatches.push(original.year); });
const replayed: GateCheck = { check: "The replay reproduces the original world", ok: !mismatches.length,
  detail: mismatches.length ? `Diverged from year ${mismatches[0]}.` : `${years - replayFrom} years replayed; final digest ${run.reports.at(-1)!.digest.slice(0, 16)}.` };

const checks: GateCheck[] = [replayed, ...(years >= 100 ? checkExitGate(run.world, run.reports) : [])];
console.log(`\n${years >= 100 ? "Phase II.10 exit gate" : "Checks"}:`);
for (const c of checks) console.log(`  ${c.ok ? "PASS" : "FAIL"}  ${c.check}: ${c.detail}`);

const wall = run.wallMs.reduce((a, b) => a + b, 0), last = run.reports.at(-1)!;
console.log(`\nResources: ${years} years in ${(wall / 1000).toFixed(1)} s (slowest year ${Math.max(...run.wallMs)} ms); final save ${kb(last.storage.total)}; ` +
  `largest sections ${Object.entries(last.storage.sections).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, v]) => `${k} ${kb(v)}`).join(", ")}; peak memory ${Math.round(process.memoryUsage().rss / 1048576)} MB.`);
if (out) {
  writeFileSync(out, JSON.stringify({ seed, years, replayFrom, checks, wallMs: run.wallMs, reports: run.reports }, null, 2));
  console.log(`Report written to ${out}.`);
}
const failed = checks.filter(c => !c.ok).length + run.reports.filter(r => r.issues.length).length;
process.exitCode = failed ? 1 : 0;
