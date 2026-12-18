/** Operator CLI for the Phase II.5.5 dry-run import.
 *
 *   dry-run  <archive> <extraction> <reconciliation> <conversion> <manifest> <out-dir>
 *            Writes candidate-checkpoint.json and import-report.json into a new or empty out-dir. Activates nothing.
 *   show     <import-report.json>
 *   review   <import-report.json> <import-review.json>        (exit 2 unless ready_for_activation)
 *   approve  <import-report.json> <import-review.json> <correction-id> --by <reviewer> [--note <text>]
 *   reject   <import-report.json> <import-review.json> <correction-id> --by <reviewer> [--note <text>]
 *
 * All of these files hold private campaign history. Keep them in the gitignored archive. */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildLegacyImportFromFiles, evaluateImportReview, parseImportReview } from "../legacy-import.js";
import type { LegacyImportReport } from "../legacy-import.js";

function parse(args: string[]) {
  const positional: string[] = [], flags = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!arg.startsWith("--")) { positional.push(arg); continue; }
    const value = args[++i];
    if (value === undefined || flags.has(arg.slice(2))) throw new Error(`Missing or repeated value for ${arg}.`);
    flags.set(arg.slice(2), value);
  }
  return { positional, flags };
}
const readReport = (path: string) => JSON.parse(readFileSync(path, "utf8")) as LegacyImportReport;

try {
  const [command, ...rest] = process.argv.slice(2);
  const { positional: p, flags } = parse(rest);
  const allowed: Record<string, [number, string[]]> = { "dry-run": [6, []], show: [1, []], review: [2, []], approve: [3, ["by", "note"]], reject: [3, ["by", "note"]] };
  if (!command || !allowed[command]) throw new Error("Commands: dry-run, show, review, approve, reject.");
  const [arity, options] = allowed[command]!;
  if (p.length !== arity) throw new Error(`${command} takes ${arity} path or ID argument(s).`);
  for (const key of flags.keys()) if (!options.includes(key)) throw new Error(`Unknown option --${key}.`);
  switch (command) {
    case "dry-run": {
      const [archiveDir, extraction, reconciliation, conversion, manifest, outDir] = p as [string, string, string, string, string, string];
      if (existsSync(outDir) && readdirSync(outDir).length) throw new Error("The output directory must be new or empty.");
      const { checkpointJson, report } = buildLegacyImportFromFiles({ archiveDir, extraction, reconciliation, conversion, manifest });
      mkdirSync(outDir, { recursive: true });
      writeFileSync(join(outDir, "candidate-checkpoint.json"), checkpointJson, { flag: "wx" });
      writeFileSync(join(outDir, "import-report.json"), `${JSON.stringify(report, null, 2)}\n`, { flag: "wx" });
      console.log(JSON.stringify({ status: report.status, blockers: report.blockers.length, corrections: report.corrections.length,
        checkpointSha256: report.checkpointSha256 }));
      break;
    }
    case "show": {
      const r = readReport(p[0]!);
      const name = new Map(r.entities.map(e => [e.entityId, e.name]));
      console.log(`${r.campaign}: ${r.status}. Resumes ${r.resume.at} with ${name.get(r.resume.playerEntityId)} at ${name.get(r.resume.locationEntityId) ?? "an atlas place"}.`);
      for (const b of r.blockers) console.log(`  BLOCKER  ${b}`);
      console.log(`\nPeople and Pokémon:`);
      for (const e of r.entities.filter(e => e.kind !== "location"))
        console.log(`  ${e.name} [${e.kind}]  at ${e.locationEntityId ? name.get(e.locationEntityId) ?? "an atlas place" : "unknown location"}`);
      for (const w of r.wallets) console.log(`  ${name.get(w.entityId)}: ${w.balance} coins${w.inventory.map(i => `, ${i.quantity} × ${i.item}`).join("")}`);
      for (const c of r.companions) console.log(`  Companion ${name.get(c.pokemonEntityId)}: energy ${c.energy}, nutrition ${c.nutrition}`);
      console.log(`\nAppointments:`);
      for (const a of r.continuity.appointments) console.log(`  [${a.timing}] ${a.date ?? "undated"}${a.time ? ` ${a.time}` : ""}  ${a.summary}`);
      console.log(`\nUnresolved: ${r.continuity.unresolved.length}. Deferred mechanics: ${r.deferredMechanics.length}. History only: ${JSON.stringify(r.continuity.historyOnly)}. Not imported: ${r.notImported.length}.`);
      console.log(`\nCorrections to review:`);
      for (const c of r.corrections) console.log(`  ${c.id}\n      ${c.detail}`);
      break;
    }
    case "review": {
      const gate = evaluateImportReview(readReport(p[0]!), existsSync(p[1]!) ? JSON.parse(readFileSync(p[1]!, "utf8")) : { version: 1, campaign: readReport(p[0]!).campaign, decisions: [] });
      console.log(JSON.stringify(gate, null, 2));
      if (gate.status !== "ready_for_activation") process.exitCode = 2;
      break;
    }
    default: {
      const [reportPath, reviewPath, correctionId] = p as [string, string, string];
      const by = flags.get("by");
      if (!by) throw new Error(`${command} requires --by <reviewer>.`);
      const report = readReport(reportPath);
      const correction = report.corrections.find(c => c.id === correctionId);
      if (!correction) throw new Error("Unknown correction.");
      const review = existsSync(reviewPath) ? parseImportReview(JSON.parse(readFileSync(reviewPath, "utf8"))) : { version: 1 as const, campaign: report.campaign, decisions: [] };
      if (review.campaign !== report.campaign) throw new Error("The review belongs to a different campaign.");
      const existing = review.decisions.find(d => d.correctionId === correctionId);
      if (existing && existing.correctionSha256 === correction.sha256) throw new Error(`Correction ${correctionId} is already ${existing.decision}.`);
      const decision = { correctionId, correctionSha256: correction.sha256, decision: command === "approve" ? "approved" : "rejected", decidedBy: by,
        ...(flags.has("note") && { note: flags.get("note") }) };
      const next = parseImportReview({ ...review, decisions: [...review.decisions.filter(d => d.correctionId !== correctionId), decision] });
      writeFileSync(`${reviewPath}.tmp`, `${JSON.stringify(next, null, 2)}\n`);
      renameSync(`${reviewPath}.tmp`, reviewPath);
      console.log(JSON.stringify({ status: decision.decision, correctionId, gate: evaluateImportReview(report, next).status }));
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "Legacy import command failed.");
  process.exitCode = 1;
}
