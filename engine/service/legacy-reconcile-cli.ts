/** Operator CLI for Phase II.5.3 reconciliation.
 *
 *   init        <archive-dir> <extraction.json> <reconciliation.json> --by <reviewer>   (never overwrites)
 *   report      <archive-dir> <extraction.json> <reconciliation.json>                   (exit 1 if invalid)
 *   open        <archive-dir> <extraction.json> <reconciliation.json>                   (exit 2 if issues remain)
 *   identities  <archive-dir> <extraction.json> <reconciliation.json>
 *   custody     <archive-dir> <extraction.json> <reconciliation.json>
 *   balances    <archive-dir> <extraction.json> <reconciliation.json>
 *
 * These files hold private campaign history. Keep them in the gitignored archive. */
import { readFileSync, writeFileSync } from "node:fs";
import { validateLegacyExtraction } from "../legacy-extraction.js";
import { extractionDigest, loadLegacyReconciliation } from "../legacy-reconciliation.js";

try {
  const args = process.argv.slice(2);
  const byIndex = args.indexOf("--by");
  const by = byIndex >= 0 ? args[byIndex + 1] : undefined;
  if (byIndex >= 0) args.splice(byIndex, 2);
  const [command, archiveDir, extractionPath, reconciliationPath, ...extra] = args;
  if (!command || !archiveDir || !extractionPath || !reconciliationPath || extra.length || args.some(a => a.startsWith("--")))
    throw new Error("Usage: <command> <archive-dir> <extraction.json> <reconciliation.json>");
  if (command === "init") {
    if (!by) throw new Error("init requires --by <reviewer>.");
    const bytes = readFileSync(extractionPath);
    const { extraction } = validateLegacyExtraction(archiveDir, JSON.parse(bytes.toString("utf8")));
    const file = { version: 1, campaign: extraction.campaign, extractionSha256: extractionDigest(bytes), reconciledBy: by, decisions: [] };
    writeFileSync(reconciliationPath, `${JSON.stringify(file, null, 2)}\n`, { flag: "wx" });
    console.log(JSON.stringify({ status: "created", campaign: file.campaign, extractionSha256: file.extractionSha256 }));
  } else {
    if (by !== undefined) throw new Error("--by applies only to init.");
    const result = loadLegacyReconciliation(archiveDir, extractionPath, reconciliationPath);
    switch (command) {
      case "report":
        console.log(JSON.stringify({
          status: result.status, campaign: result.campaign, identities: result.identities.length, records: result.records.length,
          rejected: result.rejectedRecordIds.length, unresolved: result.unresolved.length, openIssues: result.openIssues.length,
          unusedDecisionIds: result.unusedDecisionIds,
        }, null, 2));
        break;
      case "open":
        for (const i of result.openIssues) console.log(`${i.kind}  ${i.recordIds.join(", ") || "—"}  [${i.passageIds.join(", ")}]  ${i.detail}`);
        console.log(`\n${result.openIssues.length} open issue(s); ${result.unresolved.length} gap(s) explicitly unresolved.`);
        if (result.openIssues.length) process.exitCode = 2;
        break;
      case "identities":
        for (const i of result.identities)
          console.log(`${i.id}  [${i.kind}]  ${i.names.join(" / ")}${i.species ? `  species: ${i.species.join(" → ")}` : ""}  ← ${i.recordIds.join(", ")}`);
        break;
      case "custody":
        for (const [pokemon, periods] of Object.entries(result.custody))
          for (const p of periods) console.log(`${pokemon}  kept by ${p.keeperId}  from ${p.since ? `${p.since.date}${p.since.time ? ` ${p.since.time}` : ""}` : "the start"}  (${p.decisionId ?? "extraction"})`);
        break;
      case "balances":
        for (const b of result.balances) console.log(`${b.holderId}  ${b.amount} ${b.currency}  as of ${b.asOf.date}${b.asOf.time ? ` ${b.asOf.time}` : ""}  ← ${b.recordId}`);
        break;
      default:
        throw new Error("Commands: init, report, open, identities, custody, balances.");
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "Legacy reconciliation command failed.");
  process.exitCode = 1;
}
