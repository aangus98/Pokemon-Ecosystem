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

// III.2.2: a player can buy from a shop they are standing in, through the gateway.
const scope = { campaignId: "purchases", timelineId: "main" };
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

test("buying at the shop pays the posted price, moves stock, is ledgered and reloads", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    const repo = new SqliteCampaignRepository(db), e = Expedition.start(), run = harness(repo, e.playerId);
    await repo.initialize({ ...scope, name: "Purchases", snapshot: inspectSnapshot(JSON.stringify(e.checkpoint())) });
    const ration = e.world.entities.get(e.rationId)!.name, shop = e.world.entities.get(e.shopId)!.name;
    const offered = playerChoices(e.world, e.playerId, []).filter(c => c.intent.kind === "buy");
    assert.deepEqual(offered, [{ label: `Buy 1 × ${ration} at ${shop} (8 coins)`, intent: { kind: "buy", shopId: e.shopId, itemId: e.rationId, quantity: 1 } }]);
    const bought = committed(await run(offered[0]!.intent, 0, "buy"));
    assert.equal(bought.outcome.elapsedSeconds, 0);
    assert.deepEqual(bought.outcome.facts.map(f => f.text), [`Bought 1 × ${ration} at ${shop} for 8 coins. Balance 4 coins.`]);
    const after = await reload(repo);
    assert.deepEqual(after.world.economy.getWallet(e.playerId), { balance: 4, inventory: [{ itemId: e.rationId, quantity: 2 }] });
    assert.equal(after.world.economy.getStock(e.shopId)[0]!.quantity, 4);
    const records = (await repo.loadCommand(scope, "buy"))!.records;
    assert.equal(records.filter(r => r.kind === "transaction").length, 1);
    const change = records.find(r => r.kind === "state_change" && JSON.parse(r.payloadJson).type === "purchase")!;
    assert.deepEqual(JSON.parse(change.payloadJson).shopStock, { before: [{ itemId: e.rationId, quantity: 5, unitPrice: 8 }], after: [{ itemId: e.rationId, quantity: 4, unitPrice: 8 }] });
    assert.deepEqual(auditLedgerCompleteness(db).problems, []);
    // Four coins left: nothing more is affordable or offered.
    assert.deepEqual(playerChoices(after.world, e.playerId, []).filter(c => c.intent.kind === "buy"), []);
    const broke = await run({ kind: "buy", shopId: e.shopId, itemId: e.rationId, quantity: 1 }, 1, "broke");
    assert.equal(broke.status === "rejected" && broke.code, "infeasible");
  } finally { db.close(); }
});

test("buying refuses absent shops, unknown items, too many and bad plans, changing nothing", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    const repo = new SqliteCampaignRepository(db), e = Expedition.start(), run = harness(repo, e.playerId);
    e.world.economy.credit(e.playerId, 100, { memo: "Test funds" });
    const root = await repo.initialize({ ...scope, name: "Purchases", snapshot: inspectSnapshot(JSON.stringify(e.checkpoint())) });
    for (const [id, intent] of [
      ["too-many", { kind: "buy", shopId: e.shopId, itemId: e.rationId, quantity: 6 }],
      ["not-a-shop", { kind: "buy", shopId: e.reviewerId, itemId: e.rationId, quantity: 1 }],
      ["not-stocked", { kind: "buy", shopId: e.shopId, itemId: e.companionId, quantity: 1 }]
    ] as const) {
      const r = await run(intent, 0, id);
      assert.equal(r.status === "rejected" && r.code, "infeasible", id);
    }
    for (const bad of [{ quantity: 0 }, { quantity: 100 }, { quantity: 1.5 }, { shopId: "" }, { price: 1 }])
      assert.notEqual(parseGatewayRequest({ ...scope, version: 1, kind: "propose", proposalId: "p", expectedRevision: 0,
        intent: { kind: "buy", shopId: e.shopId, itemId: e.rationId, quantity: 1, ...bad } }).status, "parsed", JSON.stringify(bad));
    const now = await repo.load(scope);
    assert.equal(now!.revision, 0);
    assert.equal(now!.snapshot.json, root.snapshot.json);
    // Away from the store, the shop cannot be used.
    committed(await run({ kind: "travel", destinationId: e.stops.pond }, 0, "leave"));
    const away = await run({ kind: "buy", shopId: e.shopId, itemId: e.rationId, quantity: 1 }, 1, "away");
    assert.equal(away.status === "rejected" && away.code, "infeasible");
  } finally { db.close(); }
});

test("buying is unsupported in a campaign without the economy module", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    const repo = new SqliteCampaignRepository(db);
    const world = new WorldState({ name: "No money", startDate: "2027-01-01T08:00:00Z", seed: 7, configuration: { modules: createModuleManifest(["human"]) } });
    const home = world.entities.create({ name: "Home", type: EntityType.LOCATION, currentTime: 0 });
    const player = world.entities.create({ name: "Player", type: EntityType.HUMAN, currentTime: 0, locationId: home.id });
    world.setPlayer(player.id);
    assert.equal(world.isModuleEnabled("economy"), false);
    await repo.initialize({ ...scope, name: "No money", snapshot: inspectSnapshot(JSON.stringify(new SimulationCoordinator(world).checkpoint())) });
    const r = await harness(repo, player.id)({ kind: "buy", shopId: "shop", itemId: "item", quantity: 1 }, 0, "no-money");
    assert.equal(r.status === "rejected" && r.code, "unsupported");
  } finally { db.close(); }
});
