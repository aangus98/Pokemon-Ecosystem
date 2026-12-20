import { readAdminCredential } from "./credentials.js";
import { AdminGatewayClient } from "./gateway-client.js";

/** npm run ops:check (II.11.4): one monitoring probe for a scheduler. Exits 1
 * when the gateway is unhealthy, its campaign is not release-ready or it has
 * served server errors. Prints counts only, never campaign content. */
try {
  const admin = await AdminGatewayClient.connect(process.env.RPG_GATEWAY_URL ?? "http://127.0.0.1:8787", await readAdminCredential());
  const health = await admin.health();
  const metrics = await admin.metrics() as { totals: { requests: number; serverErrors: number; commits: number }; uptimeSeconds: number; campaign: { revision: number } | null };
  const diagnostics = await admin.diagnostics() as { ready: boolean; timeline: { findings: unknown[] } };
  const problems = [
    ...(health !== "ok" ? ["the gateway cannot read its campaign"] : []),
    ...(!diagnostics.ready ? [`diagnostics are not clean (${diagnostics.timeline.findings.length} finding(s))`] : []),
    ...(metrics.totals.serverErrors ? [`${metrics.totals.serverErrors} server error(s) since start`] : [])
  ];
  console.log(`health=${health} revision=${metrics.campaign?.revision ?? "?"} requests=${metrics.totals.requests} commits=${metrics.totals.commits} uptime=${metrics.uptimeSeconds}s ready=${diagnostics.ready}`);
  if (problems.length) { console.error("Attention: " + problems.join("; ") + "."); process.exitCode = 1; }
} catch {
  console.error("Monitoring probe failed: the gateway is unreachable or the administrator token lacks the diagnose permission.");
  process.exitCode = 1;
}
