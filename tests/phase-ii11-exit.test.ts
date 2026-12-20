import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { Expedition } from "../scenarios/expedition.js";
import { canonBaseline } from "../engine/canon.js";
import { diagnoseTimeline } from "../engine/diagnostics.js";
import { inspectSnapshot } from "../saves/persistence/contracts.js";
import type { WorldSnapshot } from "../saves/worldstate.js";
import { SqliteCampaignRepository } from "../saves/persistence/sqlite-repository.js";
import { auditLedgerCompleteness } from "../saves/persistence/ledger-audit.js";
import { SqliteProposalStore } from "../saves/persistence/sqlite-proposals.js";
import { SqliteAdminAuditLog } from "../saves/persistence/sqlite-admin-audit.js";
import { CampaignHistoryReader } from "../saves/persistence/retrieval.js";
import { TokenAuthenticator, generateCredential } from "../engine/service/auth.js";
import { createGatewayServer } from "../engine/service/http.js";
import { createBackup, restoreBackup } from "../engine/service/backup.js";
import { AdminInspector } from "../engine/gateway/admin-inspection.js";
import { AdminTools } from "../engine/gateway/admin-tools.js";
import { ModelGatewayClient, PlayerApprovalClient } from "../engine/client/gateway-client.js";
import { createWebClientHost } from "../engine/client/web-host.js";
import { runConnectedPlay } from "../engine/client/play.js";
import { ProviderChain } from "../engine/client/providers.js";
import type { PlayerChoice } from "../engine/gateway/contracts.js";

const scope = { campaignId: "campaign", timelineId: "main" };
const portOf = (s: import("node:http").Server) => { const a = s.address(); assert.ok(a && typeof a !== "string"); return a.port; };
const stop = (s: import("node:http").Server) => { s.closeAllConnections(); return new Promise<void>((r, j) => s.close(e => e ? j(e) : r())); };

async function gateway(path: string, auth: TokenAuthenticator) {
  const db = new DatabaseSync(path), repository = new SqliteCampaignRepository(db);
  const server = createGatewayServer({ repository, proposals: new SqliteProposalStore(db), auth, inspector: new AdminInspector(repository, new CampaignHistoryReader(db)),
    admin: new AdminTools(repository), adminAudit: new SqliteAdminAuditLog(db), requestsPerMinute: 1000 });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  return { repository, db, base: `http://127.0.0.1:${portOf(server)}`, close: async () => { await stop(server); db.close(); } };
}
/** The browser client's own routes, driven as the page drives them. */
async function browser(model: ModelGatewayClient, player: PlayerApprovalClient) {
  const host = createWebClientHost({ model, player });
  host.server.listen(0, "127.0.0.1"); await once(host.server, "listening");
  const web = `http://127.0.0.1:${portOf(host.server)}`;
  const call = async (route: string, body: unknown) => {
    const res = await fetch(web + "/app/" + route, { method: "POST", headers: { "X-Client-Key": host.key, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    assert.equal(res.status, 200, route);
    return await res.json() as Record<string, any>;
  };
  return { call, close: () => stop(host.server) };
}
async function terminal(model: ModelGatewayClient, player: PlayerApprovalClient, script: string[]) {
  const said: string[] = [];
  await runConnectedPlay(model, player, { read: async () => script.shift(), write: l => said.push(l) });
  return said;
}

test("Phase II.11 exit gate: one campaign across browser, terminal and two AI providers, and a restored backup resumes the same pending decision", async () => {
  const dir = mkdtempSync(join(tmpdir(), "phase-ii11-")), original = join(dir, "campaign.sqlite");
  try {
    const e = Expedition.start();
    const snapshot = e.checkpoint();
    snapshot.canonRegistry = canonBaseline(snapshot.entities, snapshot.clock.currentTime);
    { const db = new DatabaseSync(original); await new SqliteCampaignRepository(db).initialize({ ...scope, name: "Exit gate", snapshot: inspectSnapshot(JSON.stringify(snapshot)) }); db.close(); }
    const model = generateCredential(), player = generateCredential();
    const auth = new TokenAuthenticator([
      { tokenDigest: model.tokenDigest, principal: { ...scope, role: "model", principalId: "model", playerId: e.playerId } },
      { tokenDigest: player.tokenDigest, principal: { ...scope, role: "player", principalId: "player", playerId: e.playerId } }]);
    const connect = async (base: string) => ({ model: await ModelGatewayClient.connect(base, model.token), player: await PlayerApprovalClient.connect(base, player.token) });
    const choice = async (m: ModelGatewayClient, kind: PlayerChoice["intent"]["kind"]) => {
      const q = await m.query({ kind: "choices" });
      const c = q.view.choices!.find(x => x.intent.kind === kind && (kind !== "travel" || (x.intent.kind === "travel" && x.intent.destinationId === e.stops.office)));
      assert.ok(c, "the engine offers " + kind);
      return { intent: c.intent, revision: q.revision };
    };

    const live = await gateway(original, auth);
    let pendingId: string, pendingDigest: string, beforeBackup: string;
    try {
      const c = await connect(live.base);
      // 1. Browser client: accept the delivery job.
      const web = await browser(c.model, c.player);
      const job = await choice(c.model, "accept_job");
      const review = await web.call("propose", { intent: job.intent, expectedRevision: job.revision });
      assert.equal((await web.call("decide", { proposalId: review.proposalId, digest: review.digest })).revision, 1);

      // 2. Terminal client: travel to the office, with the typed approval.
      const travel = await choice(c.model, "travel");
      const said = await terminal(c.model, c.player, ["propose " + JSON.stringify(travel.intent), "APPROVE", "status", "quit"]);
      assert.ok(said.some(l => l.startsWith("Campaign revision 2;")), said.join("\n"));

      // 3–4. Two different AI providers, one turn each, through the same approval path.
      const raw = JSON.parse((await live.repository.load(scope))!.snapshot.json) as WorldSnapshot;
      const here = raw.entities.find(x => x.id === raw.playerId)!.locationId!;
      const provider = (name: string, proposalId: string, person: string) => new ProviderChain([{ name, reasoner: { propose: async packet => ({ ...scope, version: 1, kind: "propose", proposalId, expectedRevision: packet.revision,
        intent: { kind: "create_entity", entityType: "human", name: person, locationId: here } }) } }]);
      for (const [revision, chain, person] of [[2, provider("provider-east", "east-1", "Tide clerk"), "Tide clerk"], [3, provider("provider-west", "west-1", "Ferry hand"), "Ferry hand"]] as const) {
        const p = await c.model.proposeWith(chain, revision, { intent: { kind: "create_entity", entityType: "human", name: person, locationId: here } });
        await c.player.approve((await c.player.review(p.proposalId)).proposal);
        assert.equal((await c.model.execute(p.proposalId, revision)).revision, revision + 1);
      }

      // 5. The browser records a decision the player has not yet made; then the operator backs up.
      const delivery = await choice(c.model, "complete_job");
      const pending = await web.call("propose", { intent: delivery.intent, expectedRevision: delivery.revision });
      assert.deepEqual([pending.approved, delivery.revision], [false, 4]);
      pendingId = pending.proposalId; pendingDigest = pending.digest;
      beforeBackup = JSON.stringify(await c.model.query({ kind: "status" }));
      createBackup(original, join(dir, "backup"));
      // The original campaign takes the decision in the browser.
      assert.equal((await web.call("decide", { proposalId: pendingId, digest: pendingDigest })).revision, 5);
      await web.close();
    } finally { await live.close(); }

    // 6. Restore beside the original and resume the same pending decision in the terminal.
    const restoredPath = join(dir, "restored", "campaign.sqlite");
    await restoreBackup(join(dir, "backup"), restoredPath);
    assert.equal(statSync(restoredPath).mode & 0o077, 0);
    const again = await gateway(restoredPath, auth);
    try {
      const c = await connect(again.base);
      assert.equal(JSON.stringify(await c.model.query({ kind: "status" })), beforeBackup, "the restored campaign stands where it was backed up");
      const review = await c.player.review(pendingId);
      assert.deepEqual([review.approved, review.proposal.intent.kind, review.proposal.expectedRevision], [false, "complete_job", 4], "the same decision, still awaiting the player");
      const said = await terminal(c.model, c.player, ["recover " + pendingId, "APPROVE", "status", "quit"]);
      assert.ok(said.some(l => l.startsWith("Campaign revision 5;")), said.join("\n"));
      const o = new DatabaseSync(original, { readOnly: true });
      const head = (o.prepare("SELECT snapshot_json FROM checkpoints WHERE campaign_id=? AND timeline_id=? AND revision=5").get(scope.campaignId, scope.timelineId) as { snapshot_json: string }).snapshot_json;
      // Decision 005: every revision both campaigns published is explained by sourced, correlated ledger records.
      for (const audit of [auditLedgerCompleteness(o), auditLedgerCompleteness(again.db)]) {
        assert.deepEqual(audit.problems, []);
        assert.equal(audit.revisions, 6);
        assert.ok(audit.records >= 5);
      }
      o.close();
      assert.equal((await again.repository.load(scope))!.snapshot.json, head, "the resumed decision commits the same world as the original");
      const diag = await diagnoseTimeline(again.repository, scope);
      assert.equal(diag.ready, true, JSON.stringify(diag.findings));
      const final = Expedition.fromSnapshot(JSON.parse(head));
      assert.deepEqual(["Tide clerk", "Ferry hand"].map(n => final.world.entities.getAll().filter(x => x.name === n).length), [1, 1]);
    } finally { await again.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
