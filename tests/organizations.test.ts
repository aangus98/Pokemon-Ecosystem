import assert from "node:assert/strict";
import { test } from "node:test";

import { TIME } from "../engine/clock.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityStatus, EntityType } from "../engine/types.js";
import { WorldState } from "../saves/worldstate.js";

const MIDNIGHT = 15 * TIME.HOUR;

function setup(seed = 61) {
  const world = new WorldState({ name: "Organizations", startDate: "2027-04-01T09:00:00Z", seed });
  const place = (name: string, within: string | null = null) => world.entities.create({ name, type: EntityType.LOCATION, currentTime: 0, locationId: within }).id;
  const province = place("Tidewater Province"), town = place("Saltmarsh Town", province), harbour = place("Harbour District", town), inland = place("Inland Province");
  const person = (name: string) => world.entities.create({ name, type: EntityType.HUMAN, currentTime: 0, locationId: town }).id;
  const [governor, mayor, deputy, clerk, rector, ada, bo] = ["Governor Vale", "Mayor Reed", "Deputy Moss", "Clerk Finch", "Rector Ash", "Ada", "Bo"].map(person) as [string, string, string, string, string, string, string];
  world.setPlayer(ada);
  const until = (t: number) => new SimulationCoordinator(world).advanceTo(t);
  return { world, province, town, harbour, inland, governor, mayor, deputy, clerk, rector, ada, bo, until };
}

test("organizations are permanent world entities; a government's rules reach exactly as far as its jurisdiction", () => {
  const { world, province, town, harbour, inland, governor, mayor, rector, ada } = setup();
  const o = world.organizations;
  o.found({ id: "tidewater", name: "Tidewater Provincial Government", kind: "government", seatId: town, jurisdictionId: province, leaderId: governor, leaderTitle: "Governor" });
  assert.throws(() => o.found({ id: "council", name: "Saltmarsh Council", kind: "government", seatId: town, jurisdictionId: inland, parentId: "tidewater", leaderId: mayor }), /sits within its own jurisdiction/);
  o.found({ id: "council", name: "Saltmarsh Council", kind: "government", seatId: town, jurisdictionId: town, parentId: "tidewater", leaderId: mayor, leaderTitle: "Mayor" });
  assert.throws(() => o.found({ id: "uni", name: "Saltmarsh University", kind: "university", seatId: town, jurisdictionId: town, leaderId: rector }), /Only a government/);
  const uni = o.found({ id: "uni", name: "Saltmarsh University", kind: "university", seatId: town, leaderId: rector, leaderTitle: "Rector" });
  const shop = o.found({ id: "net-makers", name: "Saltmarsh Net Makers", kind: "company", seatId: harbour, leaderId: ada, leaderTitle: "Owner" });
  assert.equal(world.entities.get(uni.entityId)!.type, EntityType.INSTITUTION);
  assert.equal(world.entities.get(shop.entityId)!.type, EntityType.BUSINESS);

  assert.deepEqual(o.governmentsOver(harbour).map(g => g.id), ["council", "tidewater"], "innermost first");
  assert.deepEqual(o.governmentsOver(inland), []);
  o.adoptPolicy("tidewater", { id: "nesting-season", title: "Mudflat closed during nesting", kind: "habitat-closure", value: { months: [4, 5, 6] } }, governor);
  o.adoptPolicy("council", { id: "harbour-curfew", title: "No boats after dark", kind: "curfew", value: { from: 20, to: 6 } }, mayor);
  o.adoptPolicy("uni", { id: "field-safety", title: "Fieldwork in pairs", kind: "staff-rule", value: true }, rector);
  assert.throws(() => o.adoptPolicy("council", { id: "x", title: "X", kind: "curfew", value: 1 }, governor), /does not have the power to set policy/);
  assert.deepEqual(o.policiesAt(harbour).map(p => [p.organizationId, p.id]), [["council", "harbour-curfew"], ["tidewater", "nesting-season"]]);
  assert.deepEqual(o.policiesAt(inland), [], "rules stop at the border");
  o.repealPolicy("council", "harbour-curfew", mayor);
  assert.deepEqual(o.policiesAt(harbour).map(p => p.id), ["nesting-season"]);
  assert.equal(o.get("council")!.policies[0]!.repealedAt, 0, "repealed, but still on record");
});

test("leaders come and go; offices, powers and succession keep the organization running", () => {
  const { world, town, governor, mayor, deputy, clerk, bo, until } = setup();
  const o = world.organizations;
  o.found({ id: "tidewater", name: "Tidewater Provincial Government", kind: "government", seatId: town, jurisdictionId: town, leaderId: governor, leaderTitle: "Governor" });
  o.found({ id: "council", name: "Saltmarsh Council", kind: "government", seatId: town, jurisdictionId: town, parentId: "tidewater", leaderId: mayor, leaderTitle: "Mayor",
    offices: [{ title: "Deputy Mayor", powers: ["hire", "set-goals"] }, { title: "Treasurer", powers: ["spend"] }], succession: ["Deputy Mayor"] });
  assert.throws(() => o.appoint("council", "Deputy Mayor", deputy, clerk), /power to appoint/);
  o.appoint("council", "Deputy Mayor", deputy, mayor);
  assert.deepEqual(o.powersOf("council", deputy), ["hire", "set-goals"]);
  assert.throws(() => o.adoptPolicy("council", { id: "p", title: "P", kind: "rule", value: 1 }, deputy), /set policy/);
  o.hire("council", clerk, { role: "Clerk" }, deputy);

  world.entities.setStatus(mayor, EntityStatus.DECEASED, world.getTime());
  until(MIDNIGHT);
  assert.deepEqual(o.leader("council"), { personId: deputy, acting: true });
  assert.equal(o.get("council")!.offices.find(x => x.title === "Deputy Mayor")!.holderId, null);
  assert.ok(o.history("council").some(h => /steps up from Deputy Mayor as acting Mayor/.test(h.event)));
  assert.equal(o.get("council")!.staff.length, 1, "the staff and the organization carry on");

  world.entities.setStatus(deputy, EntityStatus.INACTIVE, world.getTime());
  until(TIME.DAY + MIDNIGHT);
  assert.deepEqual(o.leader("council"), { personId: null, acting: false });
  assert.ok(o.history("council").some(h => /No one is in line/.test(h.event)));
  assert.throws(() => o.appoint("council", "Mayor", bo, clerk), /power to appoint/);
  o.appoint("council", "Mayor", bo, governor);
  assert.deepEqual(o.leader("council"), { personId: bo, acting: false }, "the parent government fills the vacancy");
  assert.deepEqual(o.ofPerson(bo), [{ organizationId: "council", offices: ["Mayor"], role: null }]);
});

test("a treasury that always reconciles: deposits, payroll, arrears, transfers, goals and dissolution", () => {
  const { world, town, governor, mayor, clerk, rector, ada, until } = setup();
  const o = world.organizations;
  world.economy.openWallet(ada, 1_000);
  o.found({ id: "council", name: "Saltmarsh Council", kind: "government", seatId: town, jurisdictionId: town, leaderId: mayor, leaderTitle: "Mayor" });
  o.found({ id: "uni", name: "Saltmarsh University", kind: "university", seatId: town, leaderId: rector });
  o.setGoal("council", { id: "reserve", description: "Hold a reserve of 500", measure: "treasury", target: 500, deadline: 30 * TIME.DAY }, mayor);
  o.setGoal("council", { id: "staffing", description: "Employ three people", measure: "staff", target: 3, deadline: 10 * TIME.DAY }, mayor);
  assert.throws(() => o.deposit("council", ada, 2_000, "Rates"), /Insufficient/);
  o.deposit("council", ada, 300, "Harbour dues");
  assert.equal(world.economy.getWallet(ada).balance, 700);
  o.hire("council", clerk, { role: "Clerk", wagePerWeek: 100 }, mayor);
  until(14 * TIME.DAY + MIDNIGHT);
  assert.equal(world.economy.getWallet(clerk).balance, 200, "two weeks' wages");
  assert.equal(o.progress("council", "staffing").status, "missed");
  until(21 * TIME.DAY + MIDNIGHT);
  assert.equal(o.get("council")!.treasury, 0);
  until(28 * TIME.DAY + MIDNIGHT);
  assert.equal(o.get("council")!.staff[0]!.arrears, 100, "owed, not invented");
  assert.throws(() => o.release("council", clerk, mayor, "Budget cuts."), /Settle the 109/, "the part week is due too");
  assert.throws(() => o.pay("council", ada, 50, "Refund", mayor), /cannot cover/);

  o.deposit("uni", ada, 600, "Endowment");
  assert.throws(() => o.transfer("uni", "council", 600, "Grant", mayor), /power to spend/);
  o.transfer("uni", "council", 600, "Grant for the harbour survey", rector);
  until(29 * TIME.DAY + MIDNIGHT);
  assert.equal(o.get("council")!.staff[0]!.arrears, 0);
  assert.equal(o.progress("council", "reserve").status, "met", "600 in, 100 arrears out: 500");
  for (const id of ["council", "uni"]) assert.equal(o.reconcile(id).balanced, true);
  assert.deepEqual(o.get("council")!.ledger.map(e => e.amount), [300, -100, -100, -100, 600, -100]);

  o.release("council", clerk, mayor, "The survey is done.");
  assert.equal(o.get("council")!.ledger.at(-1)!.amount, -23, "a final part week on leaving");
  assert.throws(() => o.dissolve("council", mayor, "Merged."), /treasury/);
  o.pay("council", ada, 477, "Return of dues", mayor);
  const gone = o.dissolve("council", mayor, "Merged into the provincial government.");
  assert.equal(gone.status, "dissolved");
  assert.equal(world.entities.get(gone.entityId)!.status, EntityStatus.INACTIVE);
  assert.throws(() => o.deposit("council", ada, 1, "Late dues"), /dissolved/);
  assert.equal(o.history("council").at(-1)!.event, "Dissolved: Merged into the provincial government.");

  const copy = WorldState.fromSnapshot(JSON.parse(world.toJSON()));
  assert.deepEqual(copy.organizations.list(), o.list());
  void governor;
});
