import assert from "node:assert/strict";
import { test } from "node:test";

import { TIME } from "../engine/clock.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";

const MAY_1 = 29 * TIME.DAY + 15 * TIME.HOUR; // midnight starting 1 May, from 09:00 on 1 April
const monthStart = (n: number) => new Date(Date.UTC(2027, 3 + n, 1)).getTime() / 1000 - Date.UTC(2027, 3, 1, 9) / 1000;

function setup(seed = 71) {
  const world = new WorldState({ name: "Finance", startDate: "2027-04-01T09:00:00Z", seed });
  const place = (name: string, within: string | null = null) => world.entities.create({ name, type: EntityType.LOCATION, currentTime: 0, locationId: within }).id;
  const province = place("Tidewater Province"), town = place("Saltmarsh Town", province), fields = place("East Fields", province), inland = place("Inland Province");
  const person = (name: string) => world.entities.create({ name, type: EntityType.HUMAN, currentTime: 0, locationId: town }).id;
  const [governor, mayor, banker, ada, bo, cy] = ["Governor Vale", "Mayor Reed", "Banker Hollis", "Ada", "Bo", "Cy"].map(person) as [string, string, string, string, string, string];
  world.setPlayer(ada);
  const o = world.organizations;
  o.found({ id: "tidewater", name: "Tidewater Provincial Government", kind: "government", seatId: town, jurisdictionId: province, leaderId: governor, leaderTitle: "Governor" });
  o.found({ id: "council", name: "Saltmarsh Council", kind: "government", seatId: town, jurisdictionId: town, parentId: "tidewater", leaderId: mayor, leaderTitle: "Mayor" });
  o.found({ id: "savings", name: "Saltmarsh Savings", kind: "company", seatId: town, leaderId: banker, leaderTitle: "Manager" });
  o.adoptPolicy("tidewater", { id: "land-tax", title: "Provincial land tax", kind: "land-tax", value: { perHaPerMonth: 2 } }, governor);
  o.adoptPolicy("tidewater", { id: "usury", title: "Interest cap", kind: "interest-cap", value: { maxAnnualRate: 0.12 } }, governor);
  o.adoptPolicy("council", { id: "stamp-duty", title: "Stamp duty", kind: "transfer-tax", value: { rate: 0.05 } }, mayor);
  o.adoptPolicy("council", { id: "no-shops", title: "No commercial land in town", kind: "land-use", value: { forbid: ["commercial"] } }, mayor);
  for (const [p, n] of [[ada, 5_000], [bo, 300], [cy, 0], [banker, 10_000]] as const) world.economy.openWallet(p, n);
  o.deposit("savings", banker, 8_000, "Founding capital");
  const f = world.finance;
  return { world, f, o, province, town, fields, inland, governor, mayor, banker, ada, bo, cy, until: (t: number) => new SimulationCoordinator(world).advanceTo(t) };
}
const P = (id: string) => `person:${id}`;

test("land has owners, titles and prices; the rules of the place apply to every sale, use and month", () => {
  const { world, f, town, fields, inland, ada, bo, cy, until } = setup();
  assert.throws(() => f.registerParcel({ id: "shopfront", placeId: town, areaHa: 0.1, use: "commercial", owner: P(ada) }), /Saltmarsh Council does not allow commercial land here/);
  f.registerParcel({ id: "cottage", placeId: town, areaHa: 0.5, use: "residential", owner: P(ada) });
  f.registerParcel({ id: "east-field", placeId: fields, areaHa: 20, use: "farmland", owner: P(cy) });
  f.registerParcel({ id: "hill-farm", placeId: inland, areaHa: 30, use: "farmland", owner: P(ada) });
  assert.equal(f.getParcel("cottage")!.value, 750);
  assert.throws(() => f.sell("cottage", { buyer: P(bo), price: 1_000, by: bo }), /Only the owner/);
  assert.throws(() => f.sell("cottage", { buyer: P(bo), price: 1_000, by: ada }), /Bo needs 1050, the price and transfer tax/);
  world.economy.transfer(ada, bo, 800, "Loan from a friend");
  f.sell("cottage", { buyer: P(bo), price: 1_000, by: ada });
  assert.equal(world.organizations.get("council")!.treasury, 50, "stamp duty to the town");
  assert.deepEqual(f.getParcel("cottage")!.title.map(t => [t.how, t.price]), [["Registered", null], ["Sold", 1_000]]);
  assert.throws(() => f.changeUse("cottage", "commercial", bo), /does not allow commercial/);

  until(MAY_1);
  assert.equal(world.organizations.get("tidewater")!.treasury, 1, "half a hectare at 2 a month, rounded; the inland farm is outside the province");
  const field = f.getParcel("east-field")!;
  assert.deepEqual([field.taxArrears, field.unpaidLevies, field.lien], [{ tidewater: 40 }, 1, false], "Cy cannot pay, so it is owed");
  until(monthStart(3));
  assert.equal(f.getParcel("east-field")!.lien, true, "three unpaid levies: a lien");
  assert.throws(() => f.sell("east-field", { buyer: P(ada), price: 500, by: cy }), /lien/);
  world.economy.transfer(ada, cy, 200, "Advance on the harvest");
  f.payTaxArrears("east-field", cy);
  assert.equal(f.getParcel("east-field")!.lien, false);
  assert.ok(world.accounting.audit().reconciles);
});

test("banks pay interest on deposits; loans are capped, secured, repaid — or foreclosed", () => {
  const { world, f, town, ada, bo, banker, until } = setup();
  assert.throws(() => f.openBank("savings", 0.06, ada), /cannot open a bank/);
  f.openBank("savings", 0.06, banker);
  f.deposit("savings", ada, 2_000);
  f.registerParcel({ id: "plot", placeId: town, areaHa: 1, use: "residential", owner: P(bo) });

  assert.throws(() => f.lend({ id: "dear", lender: "savings", borrower: P(bo), amount: 400, annualRate: 0.2, months: 6, by: banker }), /caps interest at 12%/);
  assert.throws(() => f.lend({ id: "big", lender: "savings", borrower: P(bo), amount: 2_000, annualRate: 0.1, months: 12, by: banker }), /need land as collateral/);
  assert.throws(() => f.lend({ id: "big", lender: "savings", borrower: P(bo), amount: 2_000, annualRate: 0.1, months: 12, collateral: "plot", by: banker }), /worth 1500, less than the loan/);
  const loan = f.lend({ id: "bo-house", lender: "savings", borrower: P(bo), amount: 1_200, annualRate: 0.1, months: 12, collateral: "plot", by: banker });
  assert.equal(loan.instalment, 106);
  assert.equal(world.economy.getWallet(bo).balance, 1_500);
  assert.throws(() => f.sell("plot", { buyer: P(ada), price: 2_000, by: bo }), /secures a loan/);

  until(MAY_1);
  assert.equal(world.economy.getWallet(ada).balance, 3_010, "a month's interest at 6% a year");
  world.economy.transfer(bo, ada, world.economy.getWallet(bo).balance - 106, "Spent on a boat");
  until(30 * TIME.DAY + 15 * TIME.HOUR);
  assert.equal(f.getLoan("bo-house")!.paidInstalments, 1);
  until(61 * TIME.DAY);
  assert.equal(f.getLoan("bo-house")!.arrears, 106);
  until(122 * TIME.DAY);
  const defaulted = f.getLoan("bo-house")!;
  assert.equal(defaulted.status, "defaulted");
  assert.match(defaulted.history.at(-1)!.event, /parcel plot passes to the lender/);
  assert.equal(f.getParcel("plot")!.owner, "organization:savings");
  assert.equal(f.getParcel("plot")!.title.at(-1)!.how, "Foreclosed for loan bo-house");
  assert.throws(() => f.lend({ id: "again", lender: "savings", borrower: P(bo), amount: 100, annualRate: 0.05, months: 2, by: banker }), /has defaulted/);
  const audit = world.accounting.audit();
  assert.ok(audit.balanced && audit.reconciles);
});

test("grants reach eligible landholders, and a farm's surplus pays its shareholders", () => {
  const { world, f, town, fields, governor, ada, bo, cy, until } = setup();
  world.markets.openMarket({ id: "saltmarsh", placeId: town, residents: 500, labourForce: 40, wage: 10 });
  world.organizations.deposit("tidewater", ada, 1_000, "Provincial levy");
  f.registerParcel({ id: "east-field", placeId: fields, areaHa: 20, use: "farmland", owner: P(cy) });
  f.offerGrant({ id: "seed-grant", grantor: "tidewater", purpose: "Seed for provincial farmland", amountEach: 400, budget: 800, requiresUse: "farmland", by: governor });
  assert.throws(() => f.claimGrant("seed-grant", P(bo)), /Only for owners of farmland within Tidewater Provincial Government's jurisdiction/);
  f.claimGrant("seed-grant", P(cy));
  assert.throws(() => f.claimGrant("seed-grant", P(cy)), /Already claimed/);

  assert.throws(() => f.farm("east-field", { marketId: "saltmarsh", good: "grain", capital: 1_000, name: "East Field Farm", by: cy }), /cannot cover 1000/);
  const farm = f.farm("east-field", { marketId: "saltmarsh", good: "grain", capital: 400, name: "East Field Farm", by: cy });
  assert.deepEqual([world.markets.producer(farm.producerId).capacityPerDay, world.markets.producer(farm.producerId).workersNeeded], [400, 10]);
  f.invest(farm.id, P(ada), 1_200, ada);
  const shares = f.getFarm(farm.id)!.shares;
  assert.deepEqual(shares, { [P(cy)]: 400, [P(ada)]: 1_200 }, "bought at book value");

  until(monthStart(2));
  const dividends = f.getFarm(farm.id)!.dividends;
  assert.ok(dividends.length >= 1 && dividends[0]!.total > 0, "the surplus above a month's wages was paid out");
  const cyCut = world.accounting.transactions({ cause: "investment" }).filter(t => t.memo === "Dividend from East Field Farm" && t.postings.some(p => p.account === P(cy)));
  const adaCut = world.accounting.transactions({ cause: "investment" }).filter(t => t.memo === "Dividend from East Field Farm" && t.postings.some(p => p.account === P(ada)));
  assert.ok(Math.abs(adaCut[0]!.postings[1]!.amount - 3 * cyCut[0]!.postings[1]!.amount) <= 3, "pro rata to shares, up to rounding");
  const worth = f.netWorth(P(cy));
  assert.equal(worth.land, 8_000);
  assert.ok(worth.shares > 0 && worth.net > worth.land);

  const copy = WorldState.fromSnapshot(JSON.parse(world.toJSON()));
  assert.deepEqual(copy.finance.netWorth(P(cy)), worth);
  assert.deepEqual(copy.accounting.audit(), world.accounting.audit());
  assert.ok(world.accounting.audit().reconciles);
});
