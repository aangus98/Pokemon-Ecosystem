import { resolve } from "node:path";
import { createBackup, restoreBackup, restoreDrill, verifyBackup } from "./backup.js";

/** npm run backup -- create | verify | restore | drill (II.11.4). */
const command = process.argv[2];
const dbPath = resolve(process.env.RPG_DB_PATH ?? "saves/runtime/gateway-demo/campaign.sqlite");
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const backupDir = resolve(process.env.RPG_BACKUP_DIR ?? `saves/backups/${stamp}`);
try {
  switch (command) {
    case "create": {
      const m = createBackup(dbPath, backupDir);
      console.log(`Backup written to ${backupDir}`);
      for (const t of m.timelines) console.log(`  ${t.campaignId}/${t.timelineId}: revision ${t.headRevision}, ${t.pending.length} pending decision(s)`);
      console.log("It holds campaign data, never credentials. Keep it private.");
      break;
    }
    case "verify": {
      const r = verifyBackup(backupDir);
      console.log(r.ok ? "Backup verified." : "Backup failed verification:\n  " + r.problems.join("\n  "));
      if (!r.ok) process.exitCode = 1;
      break;
    }
    case "restore": {
      const target = process.env.RPG_RESTORE_PATH;
      if (!target) throw new Error("Set RPG_RESTORE_PATH to a new database path.");
      await restoreBackup(backupDir, target);
      console.log(`Restored to ${resolve(target)}. Point RPG_DB_PATH at it and start the gateway with your existing credential digests.`);
      break;
    }
    case "drill": {
      const r = await restoreDrill(backupDir);
      for (const t of r.timelines) console.log(`  ${t.campaignId}/${t.timelineId}: resumed ${t.resumed ? "yes" : "NO"}, ready ${t.ready ? "yes" : "NO"}, ${t.pending.length} pending decision(s)`);
      console.log(r.ok ? "Restore drill passed." : "Restore drill failed:\n  " + r.problems.join("\n  "));
      if (!r.ok) process.exitCode = 1;
      break;
    }
    default:
      console.error("Usage: npm run backup -- create|verify|restore|drill   (RPG_DB_PATH, RPG_BACKUP_DIR, RPG_RESTORE_PATH)");
      process.exitCode = 2;
  }
} catch (error) {
  console.error("Backup command failed: " + (error instanceof Error ? error.message : "unknown error"));
  process.exitCode = 1;
}
