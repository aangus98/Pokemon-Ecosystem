/** Operator CLI for Phase II.5.6: activate a reviewed legacy import.
 *
 *   npm run legacy:activate -- <archive> <extraction> <reconciliation> <conversion> <manifest> <dry-run-dir> <import-review.json> <new-campaign-dir>
 *
 * Refuses unless the review approves every correction as written and the evidence
 * chain still produces exactly the reviewed candidate. Creates <new-campaign-dir>
 * with campaign.sqlite, auth.json (credential digests) and tokens.json (private
 * credentials); serve it with RPG_DB_PATH and RPG_AUTH_FILE and npm run gateway:start.
 * Never writes into an existing directory. */
import { resolve } from "node:path";
import { activateLegacyCampaign } from "../legacy-activation.js";

try {
  const args = process.argv.slice(2);
  if (args.length !== 8) throw new Error("Usage: legacy:activate <archive> <extraction> <reconciliation> <conversion> <manifest> <dry-run-dir> <import-review.json> <new-campaign-dir>");
  const [archiveDir, extraction, reconciliation, conversion, manifest, candidateDir, review, outDir] = args.map(a => resolve(a)) as [string, string, string, string, string, string, string, string];
  const r = await activateLegacyCampaign({ chain: { archiveDir, extraction, reconciliation, conversion, manifest }, candidateDir, review, outDir });
  console.log(JSON.stringify({ status: "activated", campaignId: r.campaignId, timelineId: r.timelineId, playerId: r.playerId, revision: r.revision,
    sources: r.sources, ledgerRecords: r.ledgerRecords }));
  console.log(`Serve it with: RPG_DB_PATH=${r.dbPath} RPG_AUTH_FILE=${r.authPath} npm run gateway:start`);
  console.log(`Private credentials: ${r.tokensPath}. Do not share the player or admin credential with an AI.`);
} catch (e) {
  console.error(`Activation refused: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
}
