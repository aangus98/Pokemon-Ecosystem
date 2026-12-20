import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { foundCentury } from "../scenarios/century.js";
import { Expedition } from "../scenarios/expedition.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType } from "../engine/types.js";
import type { WorldState } from "../saves/worldstate.js";
import type { WorldSnapshot } from "../saves/worldstate.js";
import { SqliteCampaignRepository } from "../saves/persistence/sqlite-repository.js";
import { inspectSnapshot } from "../saves/persistence/contracts.js";
import { PlayerContextReader } from "../engine/gateway/context.js";
import { DASHBOARD_SECTIONS } from "../engine/gateway/contracts.js";
import type { Dashboard, DashboardSection } from "../engine/gateway/contracts.js";
import { parseGatewayRequest } from "../engine/gateway/validation.js";

const scope = { campaignId: "campaign", timelineId: "main" };
/** Read dashboards the way the gateway does: from a stored checkpoint, as the player. */
async function reader(snapshot: WorldSnapshot) {
  const repository = new SqliteCampaignRepository(new DatabaseSync(":memory:"));
  await repository.initialize({ ...scope, name: "Dashboards", snapshot: inspectSnapshot(JSON.stringify(snapshot)) });
  const r = new PlayerContextReader(repository);
  return async (section: DashboardSection): Promise<Dashboard> => {
    const result = await r.query({ version: 1, ...scope, kind: "query", requestId: "q", query: { kind: "dashboard", section } },
      { ...scope, currentRevision: 0, playerId: snapshot.playerId!, playerAvailable: true });
    assert.equal(result.status, "available", JSON.stringify(result));
    if (result.status !== "available") throw new Error();
    assert.deepEqual(result.view.facts, []);
    return result.view.dashboard!;
  };
}
const all = async (read: (s: DashboardSection) => Promise<Dashboard>) => Object.fromEntries(await Promise.all(DASHBOARD_SECTIONS.map(async s => [s, await read(s)] as const)));
const rows = (d: Dashboard, title: string) => d.tables.find(t => t.title === title)!.rows.map(r => r.cells);
const isoAt = (world: WorldState, t: number) => new Date(world.getCurrentDate().getTime() + (t - world.getTime()) * 1000).toISOString().slice(0, 10);

test("dashboard queries are part of the validated gateway contract", () => {
  const query = (q: unknown) => parseGatewayRequest({ version: 1, ...scope, kind: "query", requestId: "q", query: q }).status;
  for (const section of DASHBOARD_SECTIONS) assert.equal(query({ kind: "dashboard", section }), "parsed");
  assert.equal(query({ kind: "dashboard", section: "ledger" }), "rejected");
  assert.equal(query({ kind: "dashboard" }), "rejected");
  assert.equal(query({ kind: "dashboard", section: "finance", holder: "organization:council" }), "rejected");
});

test("character, family, finance and timeline dashboards show the player's own records and nothing hidden", async () => {
  const { world, founderId: me, places } = foundCentury("dashboards");
  const f = world.families;
  const partner = f.activePartnership(me)!.partners.find(x => x !== me)!;
  // A recorded child, and a neighbour with private money and a will of their own.
  const child = world.entities.create({ name: "Wren Tolle", type: EntityType.HUMAN, currentTime: 0, locationId: places.port }).id;
  f.recordPerson(child, { born: "2020-08-08", parents: [me, partner], familyName: "Tolle" });
  const neighbour = world.entities.create({ name: "Ottilie Marsh", type: EntityType.HUMAN, currentTime: 0, locationId: places.port }).id;
  f.recordPerson(neighbour, { born: "1980-03-03", canBearChildren: false });
  world.economy.openWallet(neighbour, 98_765);
  world.finance.deposit("bank", neighbour, 4_321);
  world.inheritance.makeWill(neighbour, { heirs: [{ heir: `person:${me}`, share: 1 }] });
  // The player's own skill, job, will and loan.
  const skill = world.education.skills()[0]!;
  world.education.practise(me, skill.id, 12, "Tide pool counts");
  const office = world.entities.create({ name: "Harbour office", type: EntityType.BUSINESS, currentTime: 0, locationId: places.port }).id;
  world.careers.registerEmployer(office, { name: "Harbour Office", payerId: partner, managers: [partner] });
  world.careers.postPosition({ id: "harbour-clerk", employerId: office, title: "Harbour Clerk", level: 1, wagePerWeek: 200, hoursPerWeek: 10, requirements: { credentials: [], skills: {} }, duties: ["data-recording"] });
  const application = world.careers.apply("harbour-clerk", me);
  world.careers.offer(application.id, partner);
  world.careers.respond(application.id, me, true);
  world.inheritance.makeWill(me, { heirs: [{ heir: `person:${child}`, share: 1 }] });
  world.finance.lend({ id: "boat-loan", lender: "bank", borrower: `person:${me}`, amount: 300, annualRate: 0.05, months: 12, by: world.organizations.leader("bank").personId!, borrowerBy: me });
  const sim = new SimulationCoordinator(world);
  const d = await all(await reader(sim.checkpoint()));
  const text = JSON.stringify(d);

  // Character sheet.
  const summary = Object.fromEntries(d.character!.summary.map(e => [e.label, e.value]));
  assert.equal(summary.Name, world.entities.get(me)!.name);
  assert.match(summary.Age!, /^34 \(adult\)$/);
  assert.equal(summary.Born, "1993-01-10");
  assert.equal(summary.Partner, world.entities.get(partner)!.name);
  assert.match(summary["Your will"]!, /Wren Tolle 100%/);
  assert.deepEqual(rows(d.character!, "Skills")[0]!.slice(0, 1), [skill.name]);
  assert.deepEqual(rows(d.character!, "Career").map(r => r.slice(0, 2)), [["Harbour Clerk", "Harbour Office"]]);

  // Family tree: the player, partner and child, with relations and generations.
  const family = new Map(d.family!.family!.map(m => [m.id, m]));
  assert.equal(family.get(me)!.relation, "you");
  assert.equal(family.get(partner)!.relation, "partner");
  assert.deepEqual([family.get(child)!.relation, family.get(child)!.generation, family.get(child)!.born], ["child", 1, "2020-08-08"]);
  assert.deepEqual([...family.get(child)!.parentIds].sort(), [me, partner].sort());
  assert.ok(!family.has(neighbour), "unrelated people are not family");

  // Finance: the player's money, deposits and loan; not the neighbour's.
  const money = Object.fromEntries(d.finance!.summary.map(e => [e.label, e.value]));
  assert.equal(money.Deposits, "100 coins");
  assert.equal(money.Debts, `${world.finance.getLoan("boat-loan")!.outstanding} coins`);
  assert.deepEqual(rows(d.finance!, "Loans").map(r => [r[0], r[1], r[5]]), [["Gullhaven Savings", "300 coins", "active"]]);
  assert.deepEqual(rows(d.finance!, "Bank deposits"), [["Gullhaven Savings", "100 coins", "2%"]]);
  assert.ok(rows(d.finance!, "Recent account entries").some(r => r[2] === "300 coins"));

  // Timeline: dated personal events, newest first.
  const timeline = d.timeline!.timeline!;
  assert.ok(timeline.some(t => t.text === "You were born." && t.date.startsWith("1993-01-10")));
  assert.ok(timeline.some(t => t.kind === "career" && t.text.includes("Harbour Clerk")));
  assert.ok(timeline.some(t => t.kind === "finance" && t.text.startsWith("Loan:")));
  assert.ok(timeline.every((t, i) => i === 0 || timeline[i - 1]!.at >= t.at));

  // Nothing private to others, and no fate the player cannot know.
  // Random entity IDs can contain any digits by chance (e.g. "4321"); check only the readable content.
  const withoutIds = text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<id>");
  for (const hidden of ["98765", "98 765", "4321", "Ottilie", ...world.families.exportSnapshot().people.filter(p => p.id === me || p.id === partner || p.id === child).map(p => isoAt(world, p.diesAt))])
    assert.ok(!withoutIds.includes(hidden), `dashboards reveal ${hidden}`);
  for (const p of f.exportSnapshot().partnerships) if (p.nextBirthAt !== null) assert.ok(!text.includes(isoAt(world, p.nextBirthAt)), "a planned birth is hidden");
  assert.ok(!text.includes("Fenwick Council") && !text.includes("treasury"));
});

test("map, companion and journal dashboards follow what the player has seen", async () => {
  const e = Expedition.start();
  e.world.knowledge.scheduleObservation(e.reviewerId, e.stops.office, 0, { topic: "fieldwork", text: "SECRET NPC OBSERVATION" });
  e.simulation.advanceTo(0);
  const here = e.world.getPlayer()!.locationId!;
  const d = await all(await reader(e.checkpoint()));
  const map = d.map!.map!;
  assert.deepEqual(map.places.filter(p => p.here).map(p => p.id), [here]);
  assert.ok(map.links.length > 0 && map.links.every(l => l.from === here), "routes only from where the player has stood");
  for (const l of map.links) {
    assert.equal(l.minutes, Math.round(e.world.routes.getDuration(l.from, l.to)! / 60));
    assert.equal(map.places.find(p => p.id === l.to)!.visited, false, "signposted, not yet visited");
  }
  const companion = rows(d.companions!, "Your companions")[0]!;
  assert.match(companion[3]!, /^With you: nutrition \d+\/100, energy \d+\/100/);
  assert.ok(!JSON.stringify(d).includes("SECRET NPC OBSERVATION"));

  // A companion away from the player shows no live condition.
  const turtle = e.world.companions.handledBy(e.playerId)[0]!;
  e.world.entities.update(turtle, { locationId: e.stops.office }, e.world.getTime());
  const away = await (await reader(e.checkpoint()))("companions");
  assert.equal(rows(away, "Your companions")[0]![3], "Not with you; condition unknown");
  assert.equal(d.journal!.summary[0]!.label, "Entries");
});
