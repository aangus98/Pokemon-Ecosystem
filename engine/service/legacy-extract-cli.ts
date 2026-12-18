/** Operator CLI for Phase II.5.2 historical extraction.
 *
 *   report    <archive-dir> <extraction.json>                 (exit 1 if invalid)
 *   query     <archive-dir> <extraction.json> [--kind <kind>] [--about <record-id>] [--named <name>] [--passage <passage-id>]
 *   timeline  <archive-dir> <extraction.json>
 *   evidence  <archive-dir> <extraction.json> <record-id>     (shows each quote inside its full passage)
 *
 * Extraction files hold private campaign history. Keep them with the archive. */
import { LEGACY_RECORD_KINDS, LegacyHistory, loadLegacyExtraction } from "../legacy-extraction.js";
import type { LegacyRecord, LegacyRecordKind } from "../legacy-extraction.js";
import { readLegacyPassage } from "../legacy-sources.js";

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
const when = (r: LegacyRecord) => r.storyTime ? ` @ ${r.storyTime.date ?? "undated"}${r.storyTime.time ? ` ${r.storyTime.time}` : ""} (${r.storyTime.label})` : "";
const line = (r: LegacyRecord) =>
  `${r.id}  [${r.kind}${r.certainty === "inferred" ? ", inferred" : ""}]${when(r)}  ${JSON.stringify(r.fields)}  ← ${r.evidence.map(e => e.passageId).join(", ")}`;

try {
  const [command, ...rest] = process.argv.slice(2);
  const { positional, flags } = parse(rest);
  const [archiveDir, extractionPath, ...more] = positional;
  if (!archiveDir || !extractionPath) throw new Error("Usage: <command> <archive-dir> <extraction.json>");
  const allowed: Record<string, string[]> = { report: [], query: ["kind", "about", "named", "passage"], timeline: [], evidence: [] };
  if (!command || !allowed[command]) throw new Error("Commands: report, query, timeline, evidence.");
  for (const key of flags.keys()) if (!allowed[command]!.includes(key)) throw new Error(`Unknown option --${key}.`);
  if (command !== "evidence" && more.length) throw new Error("Unexpected arguments.");
  const { extraction, report } = loadLegacyExtraction(archiveDir, extractionPath);
  const history = new LegacyHistory(extraction);
  switch (command) {
    case "report":
      console.log(JSON.stringify(report, null, 2));
      break;
    case "query": {
      const kind = flags.get("kind");
      if (kind !== undefined && !LEGACY_RECORD_KINDS.includes(kind as LegacyRecordKind)) throw new Error(`Kind must be one of: ${LEGACY_RECORD_KINDS.join(", ")}.`);
      let rs = [...extraction.records];
      if (kind) rs = rs.filter(r => r.kind === kind);
      if (flags.has("about")) { const ids = new Set(history.about(flags.get("about")!).map(r => r.id)); rs = rs.filter(r => ids.has(r.id)); }
      if (flags.has("named")) { const ids = new Set(history.named(flags.get("named")!).map(r => r.id)); rs = rs.filter(r => ids.has(r.id)); }
      if (flags.has("passage")) { const ids = new Set(history.citing(flags.get("passage")!).map(r => r.id)); rs = rs.filter(r => ids.has(r.id)); }
      for (const r of rs) console.log(line(r));
      console.log(`${rs.length} record(s)`);
      break;
    }
    case "timeline": {
      const { dated, undated } = history.timeline();
      for (const r of dated) console.log(line(r));
      if (undated.length) { console.log("\nUndated (source order; no date is assumed):"); for (const r of undated) console.log(line(r)); }
      break;
    }
    case "evidence": {
      if (more.length !== 1) throw new Error("Usage: evidence <archive-dir> <extraction.json> <record-id>");
      const r = history.get(more[0]!);
      if (!r) throw new Error("Unknown record.");
      console.log(line(r));
      if (r.rationale) console.log(`Rationale: ${r.rationale}`);
      for (const e of r.evidence) {
        const p = readLegacyPassage(archiveDir, e.passageId);
        console.log(`\n${p.passageId} — ${p.sourceTitle}, lines ${p.lineStart}–${p.lineEnd}\n  quote: “${e.quote}”\n\n${p.text}`);
      }
      break;
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "Legacy extraction command failed.");
  process.exitCode = 1;
}
