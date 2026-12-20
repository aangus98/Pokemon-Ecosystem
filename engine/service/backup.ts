import { createHash } from "node:crypto";
import { closeSync, existsSync, fsyncSync, linkSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, unlinkSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PERSISTENCE_SCHEMA_VERSION } from "../../saves/persistence/contracts.js";
import { SqliteCampaignRepository } from "../../saves/persistence/sqlite-repository.js";
import { diagnoseTimeline } from "../diagnostics.js";

/** A campaign backup (II.11.4): a consistent copy of the campaign database and
 * a manifest that pins its digest and every timeline's head. Credentials are
 * never part of the database, so a backup holds no tokens or token digests. */
export const BACKUP_FORMAT = "living-world-campaign-backup";
const DATABASE_FILE = "campaign.sqlite", MANIFEST_FILE = "manifest.json";

export interface BackupTimeline {
  readonly campaignId: string;
  readonly timelineId: string;
  readonly headRevision: number;
  readonly simulationTime: number;
  readonly headSha256: string;
  /** Proposals recorded against the head and not yet executed: the decisions a restore must resume. */
  readonly pending: readonly { readonly proposalId: string; readonly approved: boolean }[];
}
export interface BackupManifest {
  readonly format: typeof BACKUP_FORMAT;
  readonly version: 1;
  readonly createdAt: string;
  readonly persistenceSchemaVersion: number;
  readonly database: { readonly file: typeof DATABASE_FILE; readonly bytes: number; readonly sha256: string };
  readonly timelines: readonly BackupTimeline[];
}
export interface BackupCheck { readonly ok: boolean; readonly problems: readonly string[]; readonly manifest: BackupManifest | null }
export interface DrillTimeline extends BackupTimeline { readonly resumed: boolean; readonly ready: boolean; readonly findings: number }
export interface DrillReport { readonly ok: boolean; readonly problems: readonly string[]; readonly timelines: readonly DrillTimeline[] }

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const record = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);

function writePrivate(path: string, data: string | Buffer): void {
  const fd = openSync(path, "wx", 0o600);
  try { writeSync(fd, typeof data === "string" ? Buffer.from(data) : data); fsyncSync(fd); } finally { closeSync(fd); }
}

/** Every timeline's head and pending decisions, read without changing the database. */
function describe(db: DatabaseSync): BackupTimeline[] {
  const timelines = db.prepare("SELECT campaign_id,timeline_id FROM timelines ORDER BY campaign_id,timeline_id").all() as { campaign_id: string; timeline_id: string }[];
  return timelines.map(t => {
    const head = db.prepare("SELECT revision,simulation_time,snapshot_json FROM checkpoints WHERE campaign_id=? AND timeline_id=? ORDER BY revision DESC LIMIT 1")
      .get(t.campaign_id, t.timeline_id) as { revision: number; simulation_time: number; snapshot_json: string } | undefined;
    if (!head) throw new Error("A timeline has no checkpoint.");
    const pending = (db.prepare(`SELECT p.proposal_id AS id,a.proposal_id IS NOT NULL AS approved FROM gateway_proposals p
      LEFT JOIN gateway_approvals a ON a.campaign_id=p.campaign_id AND a.timeline_id=p.timeline_id AND a.proposal_id=p.proposal_id
      WHERE p.campaign_id=? AND p.timeline_id=? AND p.expected_revision=? ORDER BY p.proposal_id`)
      .all(t.campaign_id, t.timeline_id, head.revision) as { id: string; approved: number }[]).map(p => ({ proposalId: p.id, approved: p.approved === 1 }));
    return { campaignId: t.campaign_id, timelineId: t.timeline_id, headRevision: head.revision, simulationTime: head.simulation_time, headSha256: sha256(head.snapshot_json), pending };
  });
}

/** Copy a live campaign database into a new private backup directory. SQLite's
 * VACUUM INTO takes a transactionally consistent copy while the gateway runs. */
export function createBackup(databasePath: string, backupDirectory: string, now: Date = new Date()): BackupManifest {
  const source = resolve(databasePath), directory = resolve(backupDirectory);
  if (!statSync(source).isFile()) throw new Error("The campaign database does not exist.");
  mkdirSync(dirname(directory), { recursive: true, mode: 0o700 });
  mkdirSync(directory, { mode: 0o700 });
  const copy = join(directory, DATABASE_FILE);
  // VACUUM INTO accepts an empty file, so the copy is private from its first byte.
  closeSync(openSync(copy, "wx", 0o600));
  const db = new DatabaseSync(source, { readOnly: true });
  try { db.prepare("VACUUM INTO ?").run(copy); } finally { db.close(); }
  const bytes = readFileSync(copy);
  const check = new DatabaseSync(copy, { readOnly: true });
  let timelines: BackupTimeline[], schema: number;
  try { schema = Number((check.prepare("PRAGMA user_version").get() as { user_version: number }).user_version); timelines = describe(check); }
  finally { check.close(); }
  const manifest: BackupManifest = {
    format: BACKUP_FORMAT, version: 1, createdAt: now.toISOString(), persistenceSchemaVersion: schema,
    database: { file: DATABASE_FILE, bytes: bytes.length, sha256: sha256(bytes) }, timelines
  };
  writePrivate(join(directory, MANIFEST_FILE), JSON.stringify(manifest, null, 2) + "\n");
  return manifest;
}

function readManifest(directory: string): BackupManifest {
  const value: unknown = JSON.parse(readFileSync(join(directory, MANIFEST_FILE), "utf8"));
  if (!record(value) || value.format !== BACKUP_FORMAT || value.version !== 1 || typeof value.createdAt !== "string" ||
    !Number.isSafeInteger(value.persistenceSchemaVersion) || !record(value.database) || value.database.file !== DATABASE_FILE ||
    !Number.isSafeInteger(value.database.bytes) || typeof value.database.sha256 !== "string" || !Array.isArray(value.timelines))
    throw new Error("Not a campaign backup manifest.");
  return value as unknown as BackupManifest;
}

/** Check a backup without changing it: digest, SQLite integrity, foreign keys,
 * schema version and every timeline head against the manifest. */
export function verifyBackup(backupDirectory: string): BackupCheck {
  const directory = resolve(backupDirectory), problems: string[] = [];
  let manifest: BackupManifest;
  try { manifest = readManifest(directory); } catch { return { ok: false, problems: ["The manifest is missing or invalid."], manifest: null }; }
  const path = join(directory, DATABASE_FILE);
  let bytes: Buffer;
  try { bytes = readFileSync(path); } catch { return { ok: false, problems: ["The database copy is missing."], manifest }; }
  if (bytes.length !== manifest.database.bytes || sha256(bytes) !== manifest.database.sha256) {
    return { ok: false, problems: ["The database copy does not match its manifest digest."], manifest };
  }
  if (manifest.persistenceSchemaVersion < 1 || manifest.persistenceSchemaVersion > PERSISTENCE_SCHEMA_VERSION)
    problems.push(`Persistence schema ${manifest.persistenceSchemaVersion} is not supported by this software.`);
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    const integrity = db.prepare("PRAGMA integrity_check").all() as { integrity_check: string }[];
    if (integrity.length !== 1 || integrity[0]!.integrity_check !== "ok") problems.push("SQLite integrity check failed.");
    if (db.prepare("PRAGMA foreign_key_check").all().length) problems.push("Foreign key check failed.");
    if (Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version) !== manifest.persistenceSchemaVersion)
      problems.push("Schema version differs from the manifest.");
    const actual = describe(db);
    if (JSON.stringify(actual) !== JSON.stringify(manifest.timelines)) problems.push("Timeline heads or pending decisions differ from the manifest.");
  } catch { problems.push("The database copy could not be read."); }
  finally { db?.close(); }
  return { ok: problems.length === 0, problems, manifest };
}

/** Restore a verified backup to a new database path. An existing file is never
 * replaced: restore beside it and point the gateway at the restored copy. The
 * copy is written privately, flushed, then linked into place in one step. */
export async function restoreBackup(backupDirectory: string, targetPath: string): Promise<BackupManifest> {
  const check = verifyBackup(backupDirectory);
  if (!check.ok || !check.manifest) throw new Error("Backup failed verification: " + check.problems.join(" "));
  const target = resolve(targetPath);
  if (existsSync(target)) throw new Error("Refusing to replace an existing database.");
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  const partial = target + ".partial-" + process.pid;
  writePrivate(partial, readFileSync(join(resolve(backupDirectory), DATABASE_FILE)));
  try { linkSync(partial, target); } finally { unlinkSync(partial); }
  // Opening the repository applies any schema migration this software supports.
  const db = new DatabaseSync(target);
  try { new SqliteCampaignRepository(db); } finally { db.close(); }
  return check.manifest;
}

/** A restore drill: restore into a scratch directory, load every timeline head
 * through the repository, replay its history and confirm the same pending
 * decisions are there. The live database and backup are untouched. */
export async function restoreDrill(backupDirectory: string, scratch: string = tmpdir()): Promise<DrillReport> {
  const check = verifyBackup(backupDirectory);
  if (!check.ok || !check.manifest) return { ok: false, problems: [...check.problems], timelines: [] };
  const work = mkdtempSync(join(scratch, "restore-drill-"));
  const problems: string[] = [], timelines: DrillTimeline[] = [];
  try {
    const path = join(work, DATABASE_FILE);
    await restoreBackup(backupDirectory, path);
    const db = new DatabaseSync(path);
    try {
      const repository = new SqliteCampaignRepository(db);
      const restored = describe(db);
      for (const expected of check.manifest.timelines) {
        const head = await repository.load(expected);
        const now = restored.find(t => t.campaignId === expected.campaignId && t.timelineId === expected.timelineId);
        const resumed = !!head && head.revision === expected.headRevision && sha256(head.snapshot.json) === expected.headSha256 &&
          JSON.stringify(now?.pending) === JSON.stringify(expected.pending);
        const report = await diagnoseTimeline(repository, expected, 100_000);
        const blockers = report.findings.filter(f => f.severity === "blocker").length;
        if (!resumed) problems.push(`${expected.campaignId}/${expected.timelineId} did not resume at its backed-up head.`);
        if (!report.ready) problems.push(`${expected.campaignId}/${expected.timelineId} has ${blockers} diagnostic blocker(s).`);
        timelines.push({ ...expected, resumed, ready: report.ready, findings: report.findings.length });
      }
    } finally { db.close(); }
  } catch (error) { problems.push("Restore failed: " + (error instanceof Error ? error.message : "unknown error")); }
  finally { rmSync(work, { recursive: true, force: true }); }
  return { ok: problems.length === 0, problems, timelines };
}

/** Exposed for tests: the restore must not depend on the backup's directory name. */
export const backupFiles = { database: DATABASE_FILE, manifest: MANIFEST_FILE } as const;
