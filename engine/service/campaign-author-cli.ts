/** Operator CLI for Phase II.5.6: add authored world to a running campaign.
 *
 *   npm run campaign:author -- <campaign.sqlite> <campaignId> <timelineId> <authoring.json>
 *
 * authoring.json: { "version": 1, "authoredBy", "rationale", "routes": [...], "workOffers": [...] }.
 * Commits one revision with its own provenance record. Stop the gateway first. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { applyCampaignAuthoring } from "../campaign-authoring.js";
import { SqliteCampaignRepository } from "../../saves/persistence/sqlite-repository.js";

let db: DatabaseSync | undefined;
try {
  const [dbPath, campaignId, timelineId, file, ...extra] = process.argv.slice(2);
  if (!dbPath || !campaignId || !timelineId || !file || extra.length) throw new Error("Usage: campaign:author <campaign.sqlite> <campaignId> <timelineId> <authoring.json>");
  const bytes = readFileSync(resolve(file));
  db = new DatabaseSync(resolve(dbPath));
  const r = await applyCampaignAuthoring(new SqliteCampaignRepository(db), { campaignId, timelineId }, JSON.parse(bytes.toString("utf8")), bytes);
  console.log(JSON.stringify({ status: "committed", ...r }));
} catch (e) {
  console.error(`Authoring refused: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
} finally { db?.close(); }
