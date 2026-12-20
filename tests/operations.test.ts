import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { Expedition } from "../scenarios/expedition.js";
import { canonBaseline } from "../engine/canon.js";
import { EntityType } from "../engine/types.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { createModuleManifest, ModuleConfigurationError } from "../engine/modules.js";
import { planModuleUpgrade } from "../engine/module-upgrade.js";
import { diagnoseTimeline } from "../engine/diagnostics.js";
import { inspectSnapshot } from "../saves/persistence/contracts.js";
import type { TimelineRef } from "../saves/persistence/contracts.js";
import { WorldState } from "../saves/worldstate.js";
import type { WorldSnapshot } from "../saves/worldstate.js";
import { SqliteCampaignRepository } from "../saves/persistence/sqlite-repository.js";
import { auditLedgerCompleteness } from "../saves/persistence/ledger-audit.js";
import { SqliteProposalStore } from "../saves/persistence/sqlite-proposals.js";
import { SqliteAdminAuditLog } from "../saves/persistence/sqlite-admin-audit.js";
import { CampaignHistoryReader } from "../saves/persistence/retrieval.js";
import { TokenAuthenticator, generateCredential } from "../engine/service/auth.js";
import { createGatewayServer } from "../engine/service/http.js";
import { ServiceMetrics } from "../engine/service/metrics.js";
import { backupFiles, createBackup, restoreBackup, restoreDrill, verifyBackup } from "../engine/service/backup.js";
import { AdminInspector } from "../engine/gateway/admin-inspection.js";
import { AdminTools } from "../engine/gateway/admin-tools.js";
import { AdminGatewayClient, GatewayClientError, ModelGatewayClient, PlayerApprovalClient } from "../engine/client/gateway-client.js";
import { ProviderChain } from "../engine/client/providers.js";
import type { GatewayProposal } from "../engine/gateway/contracts.js";

const portOf = (s: import("node:http").Server) => { const a = s.address(); assert.ok(a && typeof a !== "string"); return a.port; };
const rejects = (code: string) => (e: unknown) => e instanceof GatewayClientError && e.code === code;
type Creds = Record<"model" | "player" | "admin" | "auditor", { token: string; tokenDigest: string }>;

/** A campaign database with one or more expedition campaigns; credentials live outside it. */
async function seed(path: string, scopes: readonly TimelineRef[]) {
  const db = new DatabaseSync(path), repository = new SqliteCampaignRepository(db);
  const entries: unknown[] = [], creds: Creds[] = [];
  for (const scope of scopes) {
    const e = Expedition.start();
    e.world.knowledge.scheduleObservation(e.reviewerId, e.stops.office, 0, { topic: "fieldwork", text: "SECRET NPC OBSERVATION" });
    e.simulation.advanceTo(0);
    const snapshot = e.checkpoint();
    snapshot.canonRegistry = canonBaseline(snapshot.entities, snapshot.clock.currentTime);
    await repository.initialize({ ...scope, name: "Operations " + scope.campaignId, snapshot: inspectSnapshot(JSON.stringify(snapshot)) });
    const c: Creds = { model: generateCredential(), player: generateCredential(), admin: generateCredential(), auditor: generateCredential() };
    entries.push(
      { tokenDigest: c.model.tokenDigest, principal: { ...scope, role: "model", principalId: "model-" + scope.campaignId, playerId: e.playerId } },
      { tokenDigest: c.player.tokenDigest, principal: { ...scope, role: "player", principalId: "player-" + scope.campaignId, playerId: e.playerId } },
      { tokenDigest: c.admin.tokenDigest, principal: { ...scope, role: "admin", principalId: "admin-" + scope.campaignId, permissions: ["audit", "correct", "diagnose", "inspect"] } },
      { tokenDigest: c.auditor.tokenDigest, principal: { ...scope, role: "admin", principalId: "auditor-" + scope.campaignId, permissions: ["audit"] } });
    creds.push(c);
  }
  db.close();
  return { creds, auth: entries };
}
async function serve(path: string, authEntries: unknown[]) {
  const db = new DatabaseSync(path), repository = new SqliteCampaignRepository(db), metrics = new ServiceMetrics();
  const server = createGatewayServer({ repository, proposals: new SqliteProposalStore(db), auth: new TokenAuthenticator(authEntries),
    inspector: new AdminInspector(repository, new CampaignHistoryReader(db)), admin: new AdminTools(repository), adminAudit: new SqliteAdminAuditLog(db),
    requestsPerMinute: 1000, metrics, databaseBytes: () => statSync(path).size });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  return { db, repository, base: `http://127.0.0.1:${portOf(server)}`,
    close: async () => { server.closeAllConnections(); await new Promise<void>((r, j) => server.close(e => e ? j(e) : r())); db.close(); } };
}
const scope = { campaignId: "campaign", timelineId: "main" };

test("a backup is consistent, holds no credentials, detects tampering, and a restore drill resumes every timeline", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ops-backup-")), path = join(dir, "campaign.sqlite");
  try {
    const { creds, auth } = await seed(path, [scope]);
    const service = await serve(path, auth);
    let backup: string;
    try {
      const model = await ModelGatewayClient.connect(service.base, creds[0]!.model.token);
      const choice = (await model.query({ kind: "choices" })).view.choices!.find(c => c.intent.kind === "accept_job")!;
      await model.register(choice.intent, 0, "pending-pickup");
      // Taken while the gateway is running and holding the database open.
      backup = join(dir, "backups", "first");
      const manifest = createBackup(path, backup, new Date("2030-01-01T00:00:00Z"));
      assert.equal(manifest.createdAt, "2030-01-01T00:00:00.000Z");
      assert.deepEqual(manifest.timelines.map(t => [t.campaignId, t.headRevision, t.pending]), [["campaign", 0, [{ proposalId: "pending-pickup", approved: false }]]]);
      assert.throws(() => createBackup(path, backup), "never writes into an existing backup");
    } finally { await service.close(); }
    assert.equal(statSync(backup).mode & 0o077, 0);
    for (const f of readdirSync(backup)) {
      assert.equal(statSync(join(backup, f)).mode & 0o077, 0, f + " is private");
      const bytes = readFileSync(join(backup, f)).toString("latin1");
      for (const c of Object.values(creds[0]!)) assert.ok(!bytes.includes(c.token) && !bytes.includes(c.tokenDigest), "a backup holds no credential or digest");
    }
    assert.deepEqual(verifyBackup(backup), { ok: true, problems: [], manifest: JSON.parse(readFileSync(join(backup, backupFiles.manifest), "utf8")) });

    // Tampering with the copy or the manifest is caught before any restore.
    const tampered = join(dir, "tampered");
    cpSync(backup, tampered, { recursive: true });
    const db = readFileSync(join(tampered, backupFiles.database)); db[db.length - 100] = db[db.length - 100]! ^ 0xff;
    writeFileSync(join(tampered, backupFiles.database), db);
    assert.equal(verifyBackup(tampered).ok, false);
    await assert.rejects(restoreBackup(tampered, join(dir, "never.sqlite")), /failed verification/);
    const forged = join(dir, "forged");
    cpSync(backup, forged, { recursive: true });
    const m = JSON.parse(readFileSync(join(forged, backupFiles.manifest), "utf8"));
    m.timelines[0].headRevision = 7;
    writeFileSync(join(forged, backupFiles.manifest), JSON.stringify(m));
    assert.deepEqual(verifyBackup(forged).problems, ["Timeline heads or pending decisions differ from the manifest."]);
    assert.equal(verifyBackup(join(dir, "missing")).ok, false);

    await assert.rejects(restoreBackup(backup, path), /Refusing to replace an existing database/);
    const drill = await restoreDrill(backup, dir);
    assert.equal(drill.ok, true, drill.problems.join(" "));
    assert.deepEqual(drill.timelines.map(t => [t.resumed, t.ready, t.pending.length]), [[true, true, 1]]);
    assert.deepEqual(readdirSync(dir).filter(f => f.startsWith("restore-drill-")), [], "the drill cleans up");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("exit gate: a restored backup resumes the same pending decision and commits the same result", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ops-resume-")), original = join(dir, "campaign.sqlite"), restored = join(dir, "restored", "campaign.sqlite");
  try {
    const { creds, auth } = await seed(original, [scope]);
    const c = creds[0]!;
    let proposal: GatewayProposal, before: string;
    const live = await serve(original, auth);
    try {
      const model = await ModelGatewayClient.connect(live.base, c.model.token), player = await PlayerApprovalClient.connect(live.base, c.player.token);
      const choice = (await model.query({ kind: "choices" })).view.choices!.find(x => x.intent.kind === "accept_job")!;
      proposal = await model.register(choice.intent, 0, "decision-1");
      await player.approve((await player.review(proposal.proposalId)).proposal);
      createBackup(original, join(dir, "backup"));
      before = JSON.stringify(await model.query({ kind: "status" }));
      // The original campaign goes on to execute the decision.
      const receipt = await model.execute(proposal.proposalId, 0);
      assert.equal(receipt.revision, 1);
    } finally { await live.close(); }

    await restoreBackup(join(dir, "backup"), restored);
    assert.equal(statSync(restored).mode & 0o077, 0);
    const again = await serve(restored, auth);
    try {
      const model = await ModelGatewayClient.connect(again.base, c.model.token), player = await PlayerApprovalClient.connect(again.base, c.player.token);
      assert.equal((await model.session()).revision, 0);
      assert.equal(JSON.stringify(await model.query({ kind: "status" })), before);
      const review = await player.review("decision-1");
      assert.deepEqual([review.proposal, review.approved], [proposal, true], "the same decision, still approved");
      const receipt = await model.execute("decision-1", 0);
      assert.equal(receipt.revision, 1);
      const a = new DatabaseSync(original, { readOnly: true });
      const originalHead = (a.prepare("SELECT snapshot_json FROM checkpoints WHERE revision=1").get() as { snapshot_json: string }).snapshot_json;
      a.close();
      assert.equal((await again.repository.load(scope))!.snapshot.json, originalHead, "the restored campaign commits byte-identical state");
      assert.equal((await diagnoseTimeline(again.repository, scope)).ready, true);
    } finally { await again.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("module upgrades add optional modules through a reviewed, audited revision and never rewrite or remove", async () => {
  const w = new WorldState({ name: "Small campaign", startDate: "2030-01-01T00:00:00Z", seed: "upgrade", configuration: { modules: createModuleManifest(["human"]) } });
  const a = w.entities.create({ name: "Station", type: EntityType.LOCATION, currentTime: 0 });
  const p = w.entities.create({ name: "Explorer", type: EntityType.HUMAN, locationId: a.id, currentTime: 0 }); w.setPlayer(p.id);
  const db = new DatabaseSync(":memory:"), repository = new SqliteCampaignRepository(db);
  try {
    const base = await repository.initialize({ ...scope, name: "Small", snapshot: inspectSnapshot(JSON.stringify(new SimulationCoordinator(w).checkpoint())) });
    const ask = (enable: string[], extra: object = {}) => ({ ...scope, expectedRevision: 0, enable, reason: "Families arrive in this region (synthetic).", operatorId: "operator", ...extra });
    for (const [enable, message] of [[["combat"], /Unknown module/], [["core"], /always enabled/], [["human"], /already enabled/], [["wildlife"], /requires enabled ecology/], [[], /once/], [["families", "families"], /once/]] as const)
      assert.throws(() => planModuleUpgrade(base, ask([...enable])), (e: unknown) => e instanceof ModuleConfigurationError && message.test(e.message));
    assert.throws(() => planModuleUpgrade(base, ask(["families"], { reason: " " })), /reason/);
    assert.throws(() => planModuleUpgrade(base, ask(["families"], { expectedRevision: 1 })), /does not match/);

    // An ordinary commit still cannot change the module set.
    const smuggled = JSON.parse(base.snapshot.json) as WorldSnapshot;
    smuggled.configuration!.modules = createModuleManifest(["human", "families"]);
    await assert.rejects(repository.commit({ ...scope, expectedRevision: 0, commandId: "smuggle", snapshot: inspectSnapshot(JSON.stringify(smuggled)),
      history: [{ kind: "state_change", simulationTime: 0, sourceId: "s", correlationId: "smuggle", payloadJson: "{}" }], sources: [{ sourceId: "s", locator: "test" }] }), /module configuration cannot change/);

    const upgraded = await repository.commitModuleUpgrade(ask(["families", "regions"]));
    assert.equal(upgraded.status, "committed");
    assert.deepEqual([...upgraded.plan!.added].sort(), ["families", "regions"]);
    assert.equal((await repository.commitModuleUpgrade(ask(["families", "regions"]))).status, "already_committed", "a retried upgrade is not applied twice");
    assert.deepEqual((await repository.commitModuleUpgrade(ask(["development"]))).status, "revision_conflict", "a plan is bound to its revision");

    const head = (await repository.load(scope))!, raw = JSON.parse(head.snapshot.json) as WorldSnapshot;
    assert.deepEqual(Object.keys(raw.configuration!.modules!.enabled).sort(), ["core", "families", "human", "knowledge", "regions", "routes"]);
    const before = JSON.parse(base.snapshot.json) as WorldSnapshot;
    assert.deepEqual({ ...raw, configuration: undefined }, { ...before, configuration: undefined }, "nothing else in the world is rewritten");
    const world = WorldState.fromSnapshot(raw);
    assert.ok(world.optionalModule("families") && world.optionalModule("regions"));
    assert.equal(WorldState.fromSnapshot(before).optionalModule("families"), undefined);
    const resumed = SimulationCoordinator.fromSnapshot(raw);
    resumed.advanceTo(3600);
    assert.equal(resumed.checkpoint().clock.currentTime, 3600, "the upgraded campaign keeps running");
    const ledger = db.prepare("SELECT kind,topic,actor_id,payload_json FROM history WHERE revision=1").all() as { kind: string; topic: string; actor_id: string | null; payload_json: string }[];
    assert.deepEqual(ledger.map(r => [r.kind, r.topic, r.actor_id]), [["state_change", "module-upgrade", null]]);
    assert.deepEqual(JSON.parse(ledger[0]!.payload_json).added.sort(), ["families", "regions"]);
    assert.equal((await diagnoseTimeline(repository, scope)).ready, true);
    assert.deepEqual(auditLedgerCompleteness(db).problems, [], "a module upgrade is a ledgered revision (decision 005)");
    // Modules cannot be removed: the upgrade only ever adds.
    assert.throws(() => planModuleUpgrade(head, { ...ask(["families"]), expectedRevision: 1 }), /already enabled/);
  } finally { db.close(); }
});

test("AI providers are replaceable: a chain fails over, a different provider continues the same campaign, and none is recorded", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ops-providers-")), path = join(dir, "campaign.sqlite");
  try {
    const { creds, auth } = await seed(path, [scope]);
    const service = await serve(path, auth);
    try {
      const c = creds[0]!;
      const model = await ModelGatewayClient.connect(service.base, c.model.token), player = await PlayerApprovalClient.connect(service.base, c.player.token);
      const commit = async (p: GatewayProposal) => { await player.approve((await player.review(p.proposalId)).proposal); return model.execute(p.proposalId, p.expectedRevision); };
      const raw = JSON.parse((await service.repository.load(scope))!.snapshot.json) as WorldSnapshot;
      const here = raw.entities.find(x => x.id === raw.playerId)!.locationId!;
      const words = { kind: "create_entity" as const, entityType: "human" as const, name: "Reed cutter", locationId: here };
      const good = (id: string, intent: unknown) => ({ propose: async (packet: { revision: number }) => ({ ...scope, version: 1, kind: "propose", proposalId: id, expectedRevision: packet.revision, intent }) });
      let chain = new ProviderChain([
        { name: "provider-down", reasoner: { propose: async () => { throw new Error("service unavailable"); } } },
        { name: "provider-slow", reasoner: { propose: () => new Promise(r => setTimeout(() => r({}), 500)) }, timeoutMs: 30 },
        { name: "provider-stale", reasoner: { propose: async (packet: { revision: number }) => ({ ...scope, version: 1, kind: "propose", proposalId: "stale", expectedRevision: packet.revision + 5, intent: words }) } },
        { name: "provider-north", reasoner: good("north-1", words) as never }
      ]);
      const first = await model.proposeWith(chain, 0, { intent: words });
      assert.equal(first.proposalId, "north-1");
      assert.deepEqual(chain.health().map(h => [h.name, h.lastOutcome]), [["provider-down", "failed"], ["provider-slow", "timed_out"], ["provider-stale", "failed"], ["provider-north", "proposed"]]);
      const r1 = await commit(first);

      // The north provider is retired; a different one carries on from the next revision.
      const observer = { kind: "create_entity" as const, entityType: "human" as const, name: "Marsh warden", locationId: here };
      chain = chain.replace([{ name: "provider-south", reasoner: good("south-1", observer) as never }]);
      const second = await model.proposeWith(chain, r1.revision, { intent: observer });
      assert.equal((await commit(second)).revision, r1.revision + 1);

      // With every provider down the request fails cleanly and nothing changes.
      const down = new ProviderChain([{ name: "provider-down", reasoner: { propose: async () => { throw new Error("outage"); } } }]);
      await assert.rejects(model.proposeWith(down, r1.revision + 1, { intent: words }), rejects("provider_failure"));
      assert.equal((await model.session()).revision, r1.revision + 1);
      // Routine actions never need a provider at all.
      const choice = (await model.query({ kind: "choices" })).view.choices!.find(x => x.intent.kind === "accept_job")!;
      assert.equal((await model.proposeWith(down, r1.revision + 1, { intent: choice.intent })).intent.kind, "accept_job");

      const stored = JSON.stringify([
        service.db.prepare("SELECT * FROM gateway_proposals").all(), service.db.prepare("SELECT snapshot_json FROM checkpoints").all(), service.db.prepare("SELECT payload_json FROM history").all()]);
      assert.ok(!/provider-(north|south|down|slow|stale)/.test(stored), "the campaign records no provider identity");
      assert.throws(() => new ProviderChain([]), /one to eight/);
      assert.throws(() => new ProviderChain([{ name: "Bad Name", reasoner: good("x", words) as never }]), /Invalid provider/);
    } finally { await service.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("accounts sharing one database stay isolated, in the gateway, its monitoring and its backups", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ops-isolation-")), path = join(dir, "campaign.sqlite");
  const alpha = { campaignId: "alpha", timelineId: "main" }, beta = { campaignId: "beta", timelineId: "main" };
  try {
    const { creds, auth } = await seed(path, [alpha, beta]);
    const service = await serve(path, auth);
    try {
      const [a, b] = creds as [Creds, Creds];
      const post = async (route: string, token: string, body: Record<string, unknown>) => {
        const res = await fetch(service.base + "/v1/" + route, { method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify({ version: 1, ...body }) });
        return { status: res.status, result: (await res.json() as { result: Record<string, any> }).result };
      };
      // Same proposal ID in both campaigns: independent records.
      const ma = await ModelGatewayClient.connect(service.base, a.model.token), mb = await ModelGatewayClient.connect(service.base, b.model.token);
      for (const m of [ma, mb]) {
        const choice = (await m.query({ kind: "choices" })).view.choices!.find(x => x.intent.kind === "accept_job")!;
        await m.register(choice.intent, 0, "shared-id");
      }
      const pa = await PlayerApprovalClient.connect(service.base, a.player.token);
      await pa.approve((await pa.review("shared-id")).proposal);
      assert.equal((await ma.execute("shared-id", 0)).revision, 1);
      assert.equal((await mb.session()).revision, 0, "beta is untouched");
      await assert.rejects(mb.execute("shared-id", 0), rejects("approval_required"), "alpha's approval does not carry to beta");

      // Alpha's credentials cannot reach beta by naming it.
      for (const token of [a.model.token, a.player.token]) {
        assert.equal((await post("query", token, { ...beta, kind: "query", requestId: "r", query: { kind: "status" } })).status, 403);
        assert.equal((await post("review", a.player.token, { ...beta, kind: "review", proposalId: "shared-id" })).status, 403);
      }
      assert.equal((await post("admin/summary", a.admin.token, { ...beta, kind: "admin_summary" })).status, 403);
      const adminA = await AdminGatewayClient.connect(service.base, a.admin.token), adminB = await AdminGatewayClient.connect(service.base, b.admin.token);
      await adminB.summary();
      const auditA = JSON.stringify((await adminA.audit(0, 200)).entries);
      assert.ok(auditA.includes("admin-alpha") && !auditA.includes("admin-beta"), "each audit log lists only its own campaign");
      const metricsB = await adminB.metrics() as { campaign: { revision: number } };
      assert.equal(metricsB.campaign.revision, 0, "monitoring reports the administrator's own campaign");
      assert.ok(!JSON.stringify(metricsB).includes("alpha"));

      // One backup, both campaigns, each resuming independently.
      const manifest = createBackup(path, join(dir, "backup"));
      assert.deepEqual(manifest.timelines.map(t => [t.campaignId, t.headRevision, t.pending.map(p => p.proposalId)]), [["alpha", 1, []], ["beta", 0, ["shared-id"]]]);
      const drill = await restoreDrill(join(dir, "backup"), dir);
      assert.deepEqual(drill.timelines.map(t => [t.campaignId, t.resumed, t.ready]), [["alpha", true, true], ["beta", true, true]]);
    } finally { await service.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("monitoring: authenticated health for every role, and counts-only metrics behind the diagnose permission", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ops-monitor-")), path = join(dir, "campaign.sqlite");
  try {
    const { creds, auth } = await seed(path, [scope]);
    const service = await serve(path, auth);
    try {
      const c = creds[0]!;
      for (const cred of Object.values(c)) {
        const res = await fetch(service.base + "/v1/health", { headers: { Authorization: "Bearer " + cred.token } });
        assert.deepEqual([res.status, (await res.json() as { result: unknown }).result], [200, { status: "ok", database: "ok" }]);
      }
      assert.equal((await fetch(service.base + "/v1/health")).status, 401);
      assert.equal((await fetch(service.base + "/v1/health", { method: "POST", headers: { Authorization: "Bearer " + c.player.token } })).status, 405);
      const auditor = await AdminGatewayClient.connect(service.base, c.auditor.token);
      await assert.rejects(auditor.metrics(), rejects("forbidden"));

      const model = await ModelGatewayClient.connect(service.base, c.model.token), player = await PlayerApprovalClient.connect(service.base, c.player.token);
      const choice = (await model.query({ kind: "choices" })).view.choices!.find(x => x.intent.kind === "accept_job")!;
      const p = await model.register(choice.intent, 0);
      await player.approve((await player.review(p.proposalId)).proposal);
      await model.execute(p.proposalId, 0);

      const admin = await AdminGatewayClient.connect(service.base, c.admin.token);
      assert.equal(await admin.health(), "ok");
      const m = await admin.metrics() as Record<string, any>;
      assert.equal(m.totals.commits, 1);
      assert.ok(m.totals.unauthenticated >= 1 && m.totals.clientErrors >= 3);
      assert.equal(m.totals.serverErrors, 0);
      assert.equal(typeof m.lastCommitAt, "string");
      assert.ok(m.databaseBytes > 0);
      assert.deepEqual(m.campaign, { revision: 1, simulationTime: m.campaign.simulationTime });
      const endpoints = new Map((m.endpoints as { endpoint: string; count: number; statuses: Record<string, number> }[]).map(x => [x.endpoint, x]));
      assert.equal(endpoints.get("health")!.statuses["200"], 5);
      assert.equal(endpoints.get("execute")!.statuses["200"], 1);
      const text = JSON.stringify(m);
      for (const cred of Object.values(c)) assert.ok(!text.includes(cred.token));
      assert.ok(!/admin-campaign|player-campaign|SECRET|Saltmarsh/.test(text), "metrics carry counts, not principals or campaign content");
    } finally { await service.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
