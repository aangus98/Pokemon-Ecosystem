import assert from "node:assert/strict";
import { test } from "node:test";

import { TIME } from "../engine/clock.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";

const MIDNIGHT = 15 * TIME.HOUR;

function setup(seed = 29) {
  const world = new WorldState({ name: "Accounting", startDate: "2027-04-01T09:00:00Z", seed });
  const town = world.entities.create({ name: "Saltmarsh Town", type: EntityType.LOCATION, currentTime: 0 }).id;
  const shop = world.entities.create({ name: "General Store", type: EntityType.BUSINESS, locationId: town, currentTime: 0 }).id;
  const ration = world.entities.create({ name: "Companion ration", type: EntityType.ITEM, currentTime: 0 }).id;
  const person = (name: string) => world.entities.create({ name, type: EntityType.HUMAN, currentTime: 0, locationId: town }).id;
  const [ada, bo, cy, mayor, boss] = ["Ada", "Bo", "Cy", "Mayor Reed", "Harbourmaster Kell"].map(person) as [string, string, string, string, string];
  world.setPlayer(ada);
  world.economy.registerShop(shop, [{ itemId: ration, quantity: 10, unitPrice: 8 }]);
  return { world, town, shop, ration, ada, bo, cy, mayor, boss, until: (t: number) => new SimulationCoordinator(world).advanceTo(t) };
}

test("everyday wallet activity is posted as balanced pairs, through the interfaces that already existed", () => {
  const { world, shop, ration, ada, bo } = setup();
  world.economy.openWallet(ada, 500);
  world.economy.openWallet(bo, 100);
  world.economy.purchase(ada, shop, ration, 2);
  world.economy.transfer(ada, bo, 50, "Share of the boat hire");
  world.economy.debit(bo, 30);
  world.economy.credit(ada, 10);
  const a = world.accounting;
  assert.equal(a.balance(`person:${ada}`), 500 - 16 - 50 + 10);
  assert.equal(a.balance(`business:${shop}`), 16);
  assert.equal(a.transactions({ account: `person:${bo}` }).at(-1)!.postings.find(p => p.account !== `person:${bo}`)!.account, "world:unattributed");
  assert.ok(a.transactions().every(t => t.postings.reduce((s, p) => s + p.amount, 0) === 0));
  const audit = a.audit();
  assert.deepEqual([audit.balanced, audit.reconciles, audit.issued, audit.unattributed], [true, true, 600, 20]);
  assert.throws(() => a.record({ memo: "Free money", postings: [{ account: `person:${ada}`, amount: 5 }, { account: "world:issuance", amount: -4 }] }), /must balance/);
  assert.throws(() => world.economy.transfer(bo, ada, 1_000, "Too much"), /Insufficient/);
  assert.equal(a.audit().transactions, audit.transactions, "a refused movement posts nothing");
});

test("wages, grants and organization money are attributed, and statements tell each holder's history", () => {
  const { world, town, ada, bo, mayor, boss, until } = setup();
  world.economy.openWallet(boss, 2_000);
  world.economy.openWallet(bo, 400);
  world.education.background(ada, "field-observation", { practiceHours: 200, studyHours: 100, note: "Naturalist (authored)." });
  world.careers.registerEmployer(town, { name: "Harbour Office", payerId: boss, managers: [boss] });
  world.careers.postPosition({ id: "warden", employerId: town, title: "Mudflat Warden", level: 1, wagePerWeek: 200, hoursPerWeek: 20,
    requirements: { credentials: [], skills: {} }, duties: ["field-observation"] });
  const app = world.careers.apply("warden", ada);
  world.careers.offer(app.id, boss);
  const contract = world.careers.respond(app.id, ada, true).contract!;
  for (let d = 1; d <= 5; d++) { until(d * TIME.DAY); world.careers.logWork(contract.id, 4); }

  world.organizations.found({ id: "council", name: "Saltmarsh Council", kind: "government", seatId: town, jurisdictionId: town, leaderId: mayor, leaderTitle: "Mayor" });
  world.organizations.found({ id: "trust", name: "Mudflat Trust", kind: "charity", seatId: town, leaderId: bo });
  world.organizations.deposit("council", bo, 300, "Harbour dues");
  world.organizations.transfer("council", "trust", 100, "Grant for nesting signs", mayor);
  world.organizations.hire("trust", ada, { role: "Sign painter", wagePerWeek: 40 }, bo);
  until(12 * TIME.DAY + MIDNIGHT);

  const a = world.accounting;
  const wages = a.transactions({ cause: `careers:${contract.id}` });
  assert.equal(wages.length, 1);
  assert.deepEqual(wages[0]!.postings, [{ account: `person:${boss}`, amount: -200 }, { account: `person:${ada}`, amount: 200 }]);
  assert.equal(a.balance("organization:council"), world.organizations.get("council")!.treasury);
  assert.equal(a.balance("organization:trust"), 60, "100 granted, 40 paid in wages");
  const audit = a.audit();
  assert.ok(audit.balanced && audit.reconciles);
  assert.equal(audit.unattributed, 0, "every movement here has a named counterparty");

  const st = a.statement(`person:${ada}`);
  assert.deepEqual(st.lines.map(l => [l.memo, l.amount, l.balance]), [["Wages: Mudflat Warden", 200, 200], ["Wages: Sign painter", 40, 240]]);
  assert.deepEqual(st.lines[0]!.counterparties, [`person:${boss}`]);
  assert.equal(st.closing, world.economy.getWallet(ada).balance);
  const later = a.statement(`person:${bo}`, { from: TIME.DAY });
  assert.equal(later.opening, 400, "the period opens with what came before");
  assert.equal(later.closing, 100);
});

test("households pool their money, and their statement shows only what crosses the household's boundary", () => {
  const { world, ada, bo, cy } = setup();
  world.economy.openWallet(ada, 300);
  world.economy.openWallet(bo, 200);
  world.economy.openWallet(cy, 50);
  const a = world.accounting;
  a.formHousehold({ id: "tide-cottage", name: "Tide Cottage", members: [ada, bo] });
  assert.throws(() => a.formHousehold({ id: "other", name: "Other", members: [bo, cy] }), /already belongs/);
  a.contribute("tide-cottage", ada, 120, "Rent share");
  a.contribute("tide-cottage", bo, 80, "Rent share");
  assert.throws(() => a.contribute("tide-cottage", cy, 10, "Not a member"), /Only a member/);
  assert.throws(() => a.draw("tide-cottage", bo, 500, "Too much"), /cannot cover/);
  a.draw("tide-cottage", bo, 30, "Groceries");
  world.economy.transfer(cy, ada, 25, "Repaid for bait");
  assert.equal(a.balance("household:tide-cottage"), 170);
  const st = a.statement(a.householdAccounts("tide-cottage"));
  assert.deepEqual(st.lines.map(l => [l.memo, l.amount]), [["Opening balance", 300], ["Opening balance", 200], ["Repaid for bait", 25]], "internal movements net to nothing");
  assert.equal(st.closing, 525);
  assert.ok(a.audit().reconciles);
});

test("mistakes are reversed, never erased; saves made before accounting adopt their balances; the books survive a reload", () => {
  const { world, ada, bo, cy } = setup();
  world.economy.openWallet(ada, 100);
  world.economy.openWallet(bo, 0);
  world.economy.transfer(ada, bo, 60, "Paid the wrong person");
  const a = world.accounting, wrong = a.transactions().at(-1)!;
  const rev = a.reverse(wrong.id, "Meant for Cy.");
  assert.equal(world.economy.getWallet(ada).balance, 100);
  assert.equal(world.economy.getWallet(bo).balance, 0);
  assert.equal(rev.reverses, wrong.id);
  assert.ok(a.transaction(wrong.id), "the mistake stays on record");
  assert.throws(() => a.reverse(wrong.id, "Again"), /already/);
  world.economy.transfer(ada, cy, 60, "Paid Cy");
  world.economy.transfer(cy, bo, 60, "Cy pays it on");
  assert.throws(() => a.reverse(a.transactions().at(-2)!.id, "Undo"), /already been spent/);
  assert.ok(a.audit().reconciles);

  // A wallet restored from an older save has no history in the books.
  world.economy.restore({ ...world.economy.exportSnapshot(), wallets: [...world.economy.exportSnapshot().wallets, { actorId: world.entities.create({ name: "Old Timer", type: EntityType.HUMAN, currentTime: 0 }).id, balance: 250, inventory: [] }] });
  assert.equal(a.audit().reconciles, false);
  const adopted = a.adoptOpeningBalances();
  assert.equal(adopted.length, 1);
  assert.equal(adopted[0]!.cause, "adoption");
  assert.deepEqual([a.audit().reconciles, a.audit().issued], [true, 350]);

  const copy = WorldState.fromSnapshot(JSON.parse(world.toJSON()));
  assert.deepEqual(copy.accounting.audit(), a.audit());
  assert.deepEqual(copy.accounting.statement(`person:${ada}`), a.statement(`person:${ada}`));
});
