import assert from "node:assert/strict";
import { test } from "node:test";

import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityStatus, EntityType } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";

function setup(balance = 60, owned = 0) {
  const world = new WorldState({ name: "Coastal town", startDate: "2027-01-01", seed: 42 });
  const town = world.entities.create({ name: "Town", type: EntityType.LOCATION, currentTime: 0 });
  const coast = world.entities.create({ name: "Coast", type: EntityType.LOCATION, currentTime: 0 });
  const shop = world.entities.create({
    name: "General Store", type: EntityType.BUSINESS, locationId: town.id, currentTime: 0
  });
  const ration = world.entities.create({ name: "Companion ration", type: EntityType.ITEM, currentTime: 0 });
  const buyer = world.entities.create({
    name: "Researcher", type: EntityType.HUMAN, locationId: town.id, currentTime: 0
  });
  world.setPlayer(buyer.id);
  world.economy.openWallet(buyer.id, balance, owned ? [{ itemId: ration.id, quantity: owned }] : []);
  world.economy.registerShop(shop.id, [{ itemId: ration.id, quantity: 5, unitPrice: 8 }]);
  return { world, simulation: new SimulationCoordinator(world), town, coast, shop, ration, buyer };
}

test("a purchase debits the wallet, transfers stock to inventory, and survives reload", () => {
  const { world, simulation, shop, ration, buyer } = setup(60, 1);
  const receipt = world.economy.purchase(buyer.id, shop.id, ration.id, 2);
  assert.deepEqual(receipt, { itemId: ration.id, quantity: 2, total: 16, balance: 44, stockRemaining: 3 });
  const restored = SimulationCoordinator.fromSnapshot(JSON.parse(JSON.stringify(simulation.checkpoint())));
  assert.deepEqual(restored.checkpoint(), simulation.checkpoint());
  assert.deepEqual(restored.world.economy.getWallet(buyer.id), {
    balance: 44, inventory: [{ itemId: ration.id, quantity: 3 }]
  });
  assert.equal(restored.world.economy.getStock(shop.id)[0]?.quantity, 3);
  restored.world.economy.purchase(buyer.id, shop.id, ration.id, 3);
  assert.equal(restored.world.economy.getStock(shop.id)[0]?.quantity, 0);
  assert.equal(restored.world.getTime(), 0);
  assert.equal(restored.world.random.getDrawCount(), 0);
});

test("purchase errors leave the wallet, stock and inventory intact", () => {
  const { world, simulation, coast, town, shop, ration, buyer } = setup(20);
  const purchase = (quantity: number) => world.economy.purchase(buyer.id, shop.id, ration.id, quantity);
  const check = (quantity: number, error: RegExp) => {
    const snapshot = simulation.checkpoint();
    assert.throws(() => purchase(quantity), error);
    assert.deepEqual(simulation.checkpoint(), snapshot);
  };
  check(0, /positive whole number/);
  check(6, /insufficient stock/);
  check(3, /insufficient funds/);
  world.entities.move(buyer.id, coast.id, 0);
  check(1, /open shop/);
  world.entities.move(buyer.id, town.id, 0);
  world.entities.setStatus(shop.id, EntityStatus.INACTIVE, 0);
  check(1, /open shop/);
});

test("inventory overflow cannot charge the buyer and older saves load without an economy", () => {
  const { world, simulation, shop, ration, buyer } = setup(60, Number.MAX_SAFE_INTEGER);
  const snapshot = simulation.checkpoint();
  assert.throws(() => world.economy.purchase(buyer.id, shop.id, ration.id, 1), /overflow/);
  assert.deepEqual(simulation.checkpoint(), snapshot);

  delete snapshot.economy;
  const legacy = SimulationCoordinator.fromSnapshot(snapshot);
  assert.deepEqual(legacy.world.economy.getWallet(buyer.id), { balance: 0, inventory: [] });
  assert.deepEqual(legacy.world.economy.getStock(shop.id), []);
  assert.deepEqual(legacy.checkpoint(), snapshot);
});
