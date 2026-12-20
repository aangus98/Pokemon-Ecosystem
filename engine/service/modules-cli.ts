import { statSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SqliteCampaignRepository } from "../../saves/persistence/sqlite-repository.js";
import { planModuleUpgrade } from "../module-upgrade.js";
import { createBackup } from "./backup.js";

/** npm run modules:upgrade (II.11.4). Stop the gateway first. Plans the upgrade,
 * takes a backup, then commits the new module set as one audited revision. */
let db: DatabaseSync | undefined;
try {
  const dbPath = resolve(process.env.RPG_DB_PATH ?? "saves/runtime/gateway-demo/campaign.sqlite");
  const enable = (process.env.RPG_ENABLE ?? "").split(",").map(x => x.trim()).filter(Boolean);
  const reason = process.env.RPG_REASON ?? "";
  if (!enable.length || !reason.trim()) throw new Error("Set RPG_ENABLE (comma-separated modules) and RPG_REASON.");
  if (!statSync(dbPath, { throwIfNoEntry: false })?.isFile()) throw new Error("No campaign database at RPG_DB_PATH.");
  db = new DatabaseSync(dbPath);
  const repository = new SqliteCampaignRepository(db);
  const timelines = db.prepare("SELECT campaign_id,timeline_id FROM timelines").all() as { campaign_id: string; timeline_id: string }[];
  const chosen = timelines.filter(t => (!process.env.RPG_CAMPAIGN_ID || t.campaign_id === process.env.RPG_CAMPAIGN_ID) && (!process.env.RPG_TIMELINE_ID || t.timeline_id === process.env.RPG_TIMELINE_ID));
  if (chosen.length !== 1) throw new Error("Choose one timeline with RPG_CAMPAIGN_ID and RPG_TIMELINE_ID.");
  const scope = { campaignId: chosen[0]!.campaign_id, timelineId: chosen[0]!.timeline_id };
  const head = await repository.load(scope);
  if (!head) throw new Error("The timeline has no head.");
  const request = { ...scope, expectedRevision: head.revision, enable, reason, operatorId: process.env.RPG_OPERATOR ?? "local-operator" };
  const { plan } = planModuleUpgrade(head, request);
  console.log(`Enabling ${plan.added.join(", ")} at revision ${head.revision}.`);
  if (process.env.RPG_DRY_RUN === "1") { console.log("Dry run: nothing changed."); }
  else {
    db.close(); db = undefined;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const backupDir = resolve(process.env.RPG_BACKUP_DIR ?? `saves/backups/before-upgrade-${stamp}`);
    createBackup(dbPath, backupDir);
    console.log(`Backup taken first: ${backupDir}`);
    db = new DatabaseSync(dbPath);
    const result = await new SqliteCampaignRepository(db).commitModuleUpgrade(request);
    if (result.status !== "committed" && result.status !== "already_committed") throw new Error("Upgrade not committed: " + result.status + ".");
    console.log(`Committed revision ${result.checkpoint.revision}. Proposals made before it must be proposed again.`);
  }
} catch (error) {
  console.error("Module upgrade failed: " + (error instanceof Error ? error.message : "unknown error"));
  process.exitCode = 1;
} finally { db?.close(); }
