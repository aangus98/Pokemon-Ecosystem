import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { Expedition } from "../scenarios/expedition.js";
import { inspectSnapshot } from "../saves/persistence/contracts.js";
import { SqliteCampaignRepository } from "../saves/persistence/sqlite-repository.js";
import { auditLedgerCompleteness } from "../saves/persistence/ledger-audit.js";
import { TransactionalGateway } from "../engine/gateway/executor.js";
import { parseGatewayRequest } from "../engine/gateway/validation.js";
import { playerChoices } from "../engine/gateway/choices.js";
import { WorldState } from "../saves/worldstate.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType } from "../engine/types.js";
import { createModuleManifest } from "../engine/modules.js";
import type { GatewayProposal, PlayerIntent, GatewayExecutionResult } from "../engine/gateway/contracts.js";

// III.2.1: a player can study or practise a skill through the gateway.
const scope = { campaignId: "learning", timelineId: "main" };
function harness(repository: SqliteCampaignRepository, playerId: string) {
  const proposals = new Map<string, GatewayProposal>();
  const gateway = new TransactionalGateway(repository, { load: async (_s, id) => proposals.get(id) ?? null });
  return (intent: PlayerIntent, revision: number, id: string) => {
    proposals.set(id, { ...scope, version: 1, kind: "propose", proposalId: id, expectedRevision: revision, intent });
    return gateway.execute({ ...scope, version: 1, kind: "execute", proposalId: id, commandId: id, expectedRevision: revision },
      { ...scope, currentRevision: revision, playerId, playerAvailable: true, approval: { ...scope, playerId, proposalId: id, expectedRevision: revision, intent } });
  };
}
const committed = (r: GatewayExecutionResult) => { if (r.status !== "committed") assert.fail(JSON.stringify(r)); return r; };
const reload = async (repo: SqliteCampaignRepository) => Expedition.fromSnapshot(JSON.parse((await repo.load(scope))!.snapshot.json));

test("studying and practising a skill spends real time, is ledgered, ends cleanly when interrupted and reloads", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    const repo = new SqliteCampaignRepository(db), e = Expedition.start(), run = harness(repo, e.playerId);
    await repo.initialize({ ...scope, name: "Learning", snapshot: inspectSnapshot(JSON.stringify(e.checkpoint())) });
    const study = committed(await run({ kind: "learn", skillId: "species-identification", method: "study", requestedMinutes: 60 }, 0, "study"));
    assert.equal(study.outcome.elapsedSeconds, 3600);
    assert.ok(study.outcome.facts.some(f => f.topic === "education" && /^Studied Species identification for 1 hour\(s\)\. Proficiency now \d+\.$/.test(f.text)));
    // The scenario's first alert falls 20 minutes into this session: only whole quarter hours spent are credited.
    const practice = committed(await run({ kind: "learn", skillId: "species-identification", method: "practice", requestedMinutes: 45 }, 1, "practice"));
    assert.equal(practice.outcome.status, "interrupted");
    assert.ok(practice.outcome.facts.some(f => f.text.startsWith("Practised Species identification for 0.25 hour(s).")));
    assert.ok(practice.outcome.facts.some(f => f.text === "The learning session ended at the interruption; start a new one to continue."));
    const after = await reload(repo);
    assert.equal(after.world.actions.getPending(), null, "an interrupted learning session is not left as a resumable wait");
    assert.deepEqual(after.world.education.history(e.playerId).map(x => [x.kind, x.hours]), [["study", 1], ["practice", 0.25]]);
    assert.equal(after.world.getTime(), 4800);
    const receipt = await repo.loadCommand(scope, "study");
    assert.equal(receipt?.records.filter(r => r.kind === "state_change" && JSON.parse(r.payloadJson).type === "learning").length, 1);
    assert.deepEqual(auditLedgerCompleteness(db).problems, []);
    // Once grounded in a skill, the player is offered more of it.
    const offered = playerChoices(after.world, e.playerId, []).filter(c => c.intent.kind === "learn").map(c => c.label);
    assert.deepEqual(offered, ["Study Species identification for an hour", "Practise Species identification for an hour"]);
  } finally { db.close(); }
});

test("learning refuses unknown skills, the daily limit and bad plans, changing nothing", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    const repo = new SqliteCampaignRepository(db), e = Expedition.start(), run = harness(repo, e.playerId);
    // Sixteen hours already spent learning today.
    e.world.education.study(e.playerId, "data-recording", 12);
    e.world.education.practise(e.playerId, "data-recording", 4);
    const root = await repo.initialize({ ...scope, name: "Learning", snapshot: inspectSnapshot(JSON.stringify(e.checkpoint())) });
    for (const [id, intent] of [
      ["unknown", { kind: "learn", skillId: "sword-fighting", method: "study", requestedMinutes: 60 }],
      ["limit", { kind: "learn", skillId: "data-recording", method: "study", requestedMinutes: 15 }]
    ] as const) {
      const r = await run(intent, 0, id);
      assert.equal(r.status === "rejected" && r.code, "infeasible", id);
    }
    assert.deepEqual(playerChoices(e.world, e.playerId, []).filter(c => c.intent.kind === "learn"), [], "nothing is offered past the limit");
    for (const bad of [{ requestedMinutes: 10 }, { requestedMinutes: 735 }, { requestedMinutes: 50 }, { method: "osmosis" }, { skillId: "" }, { extra: true }])
      assert.notEqual(parseGatewayRequest({ ...scope, version: 1, kind: "propose", proposalId: "p", expectedRevision: 0,
        intent: { kind: "learn", skillId: "data-recording", method: "study", requestedMinutes: 60, ...bad } }).status, "parsed", JSON.stringify(bad));
    assert.equal(parseGatewayRequest({ ...scope, version: 1, kind: "propose", proposalId: "p", expectedRevision: 0,
      intent: { kind: "learn", skillId: "data-recording", method: "study", requestedMinutes: 720 } }).status, "parsed");
    const now = await repo.load(scope);
    assert.equal(now!.revision, 0);
    assert.equal(now!.snapshot.json, root.snapshot.json);
  } finally { db.close(); }
});

test("learning is unsupported in a campaign without the education module", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    const repo = new SqliteCampaignRepository(db);
    const world = new WorldState({ name: "No school", startDate: "2027-01-01T08:00:00Z", seed: 7, configuration: { modules: createModuleManifest(["human"]) } });
    const home = world.entities.create({ name: "Home", type: EntityType.LOCATION, currentTime: 0 });
    const player = world.entities.create({ name: "Player", type: EntityType.HUMAN, currentTime: 0, locationId: home.id });
    world.setPlayer(player.id);
    assert.equal(world.isModuleEnabled("education"), false);
    await repo.initialize({ ...scope, name: "No school", snapshot: inspectSnapshot(JSON.stringify(new SimulationCoordinator(world).checkpoint())) });
    const r = await harness(repo, player.id)({ kind: "learn", skillId: "data-recording", method: "study", requestedMinutes: 60 }, 0, "no-school");
    assert.equal(r.status === "rejected" && r.code, "unsupported");
  } finally { db.close(); }
});
