/** Operator CLI for the Phase II.5.1 legacy source inventory.
 *
 *   init     <archive-dir> <campaign-id> [--expected <n>]       (default 6)
 *   add      <archive-dir> <file> --id <id> --title <title> --kind <kind>
 *            [--segmentation paragraph|line] [--transcription <file> --transcribed-by <name>]
 *   list     <archive-dir>
 *   verify   <archive-dir>                                       (exit 1 unless intact)
 *   passage  <archive-dir> <source-id>:p0001
 *
 * The archive holds private campaign records. Do not expose it to models or players. */
import {
  LEGACY_DOCUMENT_KINDS, archiveLegacySource, createLegacyArchive, readLegacyInventory, readLegacyPassage, verifyLegacyArchive,
} from "../legacy-sources.js";
import type { LegacyDocumentKind, LegacySegmentation } from "../legacy-sources.js";

function parse(args: string[]): { positional: string[]; flags: Map<string, string> } {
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
function only(flags: Map<string, string>, allowed: string[]): void {
  for (const key of flags.keys()) if (!allowed.includes(key)) throw new Error(`Unknown option --${key}.`);
}

try {
  const [command, ...rest] = process.argv.slice(2);
  const { positional, flags } = parse(rest);
  const [archiveDir, ...more] = positional;
  if (!archiveDir) throw new Error("An archive directory is required.");
  switch (command) {
    case "init": {
      only(flags, ["expected"]);
      const expected = Number(flags.get("expected") ?? "6");
      if (more.length !== 1) throw new Error("Usage: init <archive-dir> <campaign-id> [--expected <n>]");
      const inventory = createLegacyArchive(archiveDir, more[0]!, expected);
      console.log(JSON.stringify({ status: "created", campaign: inventory.campaign, expectedSources: inventory.expectedSources }));
      break;
    }
    case "add": {
      only(flags, ["id", "title", "kind", "segmentation", "transcription", "transcribed-by"]);
      const [path, ...extra] = more;
      const id = flags.get("id"), title = flags.get("title"), kind = flags.get("kind");
      const segmentation = flags.get("segmentation") ?? "paragraph";
      if (!path || extra.length || !id || !title || !kind) throw new Error("Usage: add <archive-dir> <file> --id <id> --title <title> --kind <kind>");
      if (!LEGACY_DOCUMENT_KINDS.includes(kind as LegacyDocumentKind)) throw new Error(`Kind must be one of: ${LEGACY_DOCUMENT_KINDS.join(", ")}.`);
      if (segmentation !== "paragraph" && segmentation !== "line") throw new Error("Segmentation must be paragraph or line.");
      const transcriptionPath = flags.get("transcription"), transcribedBy = flags.get("transcribed-by");
      const result = archiveLegacySource(archiveDir, {
        path, id, title, kind: kind as LegacyDocumentKind, segmentation: segmentation as LegacySegmentation,
        archivedAt: new Date().toISOString(),
        ...(transcriptionPath !== undefined && { transcriptionPath }), ...(transcribedBy !== undefined && { transcribedBy }),
      });
      console.log(JSON.stringify({ status: result.status, id: result.source.id, sha256: result.source.sha256,
        textOrigin: result.source.text.origin, passages: result.source.text.passages.length }));
      break;
    }
    case "list": {
      only(flags, []);
      const inventory = readLegacyInventory(archiveDir);
      console.log(`${inventory.campaign}: ${inventory.sources.length} of ${inventory.expectedSources} legacy sources archived`);
      for (const s of inventory.sources)
        console.log(`  ${s.id}  [${s.kind}]  ${s.title}  (${s.originalFilename}, ${s.text.passages.length} passages, ${s.text.origin}, sha256 ${s.sha256.slice(0, 12)}…)`);
      break;
    }
    case "verify": {
      only(flags, []);
      const report = verifyLegacyArchive(archiveDir);
      console.log(JSON.stringify(report, null, 2));
      if (report.status === "corrupt") process.exitCode = 1;
      break;
    }
    case "passage": {
      only(flags, []);
      if (more.length !== 1) throw new Error("Usage: passage <archive-dir> <source-id>:p0001");
      const p = readLegacyPassage(archiveDir, more[0]!);
      console.log(`${p.passageId} — ${p.sourceTitle}, lines ${p.lineStart}–${p.lineEnd}\n\n${p.text}`);
      break;
    }
    default:
      throw new Error("Commands: init, add, list, verify, passage.");
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "Legacy inventory command failed.");
  process.exitCode = 1;
}
