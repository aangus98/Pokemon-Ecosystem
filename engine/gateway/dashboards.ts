import type { SimulationCoordinator } from "../simulation.js";
import { EntityStatus, EntityType } from "../types.js";
import type { Dashboard, DashboardEntry, DashboardSection, DashboardTable, FamilyMember, MapLink, MapPlace, TimelineItem, VisibleFact } from "./contracts.js";

type World = SimulationCoordinator["world"];
/** What the player-facing projection already knows; dashboards add nothing hidden. */
export interface KnownRecords {
  knownIds(): readonly string[];
  history(): VisibleFact[];
}

const MAX_ROWS = 200;
const coins = (n: number) => `${Math.round(n * 100) / 100} coins`;
const words = (id: string) => id.replace(/[-_:]+/g, " ").replace(/^\w/, c => c.toUpperCase());

/** Phase II.11.2 — personal dashboards.
 *
 * Each section is read from the player's own records, at the current
 * revision, under the same rules as the status view:
 * - **Map:** places the player is at, has been to, has seen signposted or has
 *   records naming, and routes from places they have stood at. A remote
 *   route's present closure is not shown: they would not know it.
 * - **Character:** their name, age, self-authored history, skills,
 *   credentials, career and their own will.
 * - **Companions:** their companions. Live condition only when the companion
 *   is with them, as in the status view.
 * - **Journal:** their known history, newest first.
 * - **Family:** their recorded relatives, with births and deaths. Never a
 *   lifespan, a planned birth or anyone's private records.
 * - **Finance:** their wallet, deposits, land, loans, inheritances and own
 *   account statement. Other people's and organisations' books stay private.
 * - **Timeline:** their dated life events, newest first.
 */
export function playerDashboard(world: World, playerId: string, section: DashboardSection, records: KnownRecords): Dashboard {
  const now = world.getTime(), today = world.getCurrentDate().getTime();
  // Dates before play began are negative: births and history are in the past too.
  const occurred = (t: number | null | undefined): t is number => typeof t === "number" && Number.isSafeInteger(t) && t <= now;
  const dateAt = (t: number) => new Date(today + (t - now) * 1000).toISOString();
  const day = (t: number | null | undefined) => occurred(t) ? dateAt(t).slice(0, 10) : "—";
  const nameOf = (id: string) => world.entities.get(id)?.name ?? "Unknown";
  const holderName = (holder: string) => {
    const [kind, ...rest] = holder.split(":"), id = rest.join(":");
    if (kind === "person") return id === playerId ? "You" : nameOf(id);
    if (kind === "organization") return world.optionalModule("organizations")?.get(id)?.name ?? "An organisation";
    if (kind === "business") { try { return world.optionalModule("markets")?.producer(id).name ?? "A business"; } catch { return "A business"; } }
    return "Another party";
  };
  const table = (title: string, columns: string[], rows: { cells: string[]; subjectId?: string }[]): DashboardTable =>
    ({ title, columns, rows: rows.slice(0, MAX_ROWS) });
  const player = world.entities.get(playerId)!;
  const families = world.optionalModule("families");
  const person = families?.person(playerId);

  switch (section) {
    case "map": {
      const visited = new Set<string>();
      if (player.locationId) visited.add(player.locationId);
      for (const r of world.actions.exportSnapshot().history) {
        if (r.action.request.actorId !== playerId || !occurred(r.endedAt)) continue;
        if (r.action.originId) visited.add(r.action.originId);
        if (r.action.request.kind === "move" && r.status === "succeeded") visited.add(r.action.request.destinationId);
      }
      const isPlace = (id: string) => { const e = world.entities.get(id); return !!e && e.status === EntityStatus.ACTIVE && (e.type === EntityType.LOCATION || e.type === EntityType.HABITAT); };
      const links: MapLink[] = [];
      for (const origin of [...visited].sort()) {
        if (!isPlace(origin)) continue;
        for (const route of world.routes.getRoutesFrom(origin)) {
          if (!isPlace(route.destinationId)) continue;
          const here = origin === player.locationId;
          if (route.closed && !here) continue;
          links.push({ from: origin, to: route.destinationId, minutes: Math.round(route.durationSeconds / 60),
            ...(route.transport && { mode: route.transport.mode, fare: route.transport.fareCoins }), ...(here && route.closed && { closed: true }) });
        }
      }
      const ids = new Set([...records.knownIds().filter(isPlace), ...[...visited].filter(isPlace), ...links.map(l => l.to)]);
      const places: MapPlace[] = [...ids].sort().map(id => {
        const e = world.entities.get(id)!;
        return { id, name: e.name, kind: e.type, parentId: e.locationId !== null && ids.has(e.locationId) ? e.locationId : null, here: id === player.locationId, visited: visited.has(id) };
      });
      const here = player.locationId ? nameOf(player.locationId) : "Nowhere recorded";
      return { section, title: "Map", summary: [{ label: "You are at", value: here, ...(player.locationId && { subjectId: player.locationId }) },
        { label: "Places known", value: String(places.length) }, { label: "Places visited", value: String(places.filter(p => p.visited).length) }],
        tables: [table("Known routes", ["From", "To", "Minutes", "Transport"], links.map(l => ({ cells: [nameOf(l.from), nameOf(l.to), String(l.minutes),
          `${l.mode ? `${l.mode}${l.fare ? `, ${l.fare} coins` : ""}` : "on foot"}${l.closed ? " (closed now)" : ""}`], subjectId: l.to })))],
        map: { places, links } };
    }
    case "character": {
      const summary: DashboardEntry[] = [{ label: "Name", value: player.name, subjectId: playerId }];
      if (person && families) {
        summary.push({ label: "Age", value: `${families.ageOf(playerId)} (${families.stageOf(playerId)})` }, { label: "Born", value: day(person.bornAt) });
        if (person.familyName) summary.push({ label: "Family name", value: person.familyName });
        const p = families.activePartnership(playerId);
        if (p) summary.push({ label: p.kind === "marriage" ? "Married to" : "Partner", value: nameOf(p.partners.find(x => x !== playerId)!), subjectId: p.partners.find(x => x !== playerId)! });
      }
      const profile = world.getCharacterProfile();
      if (profile?.entityId === playerId) {
        summary.push({ label: "Occupation", value: profile.occupation.slice(0, 200) }, { label: "Upbringing", value: profile.upbringing.slice(0, 400) });
        profile.ambitions.slice(0, 3).forEach((a, i) => summary.push({ label: i ? "Also aiming" : "Ambition", value: a.slice(0, 200) }));
      }
      if (player.locationId) summary.push({ label: "Location", value: nameOf(player.locationId), subjectId: player.locationId });
      const inheritance = world.optionalModule("inheritance");
      const will = inheritance?.will(playerId);
      if (will) summary.push({ label: "Your will", value: `Version ${will.version}, made ${day(will.madeAt)}; heirs ${will.heirs.map(h => `${holderName(h.heir.includes(":") ? h.heir : `person:${h.heir}`)} ${Math.round(h.share * 100)}%`).join(", ")}` });
      if (inheritance?.hasRetired(playerId)) summary.push({ label: "Retired", value: "Yes" });
      const tables: DashboardTable[] = [];
      const education = world.optionalModule("education");
      if (education) {
        tables.push(table("Skills", ["Skill", "Proficiency", "Practice h", "Study h"], education.skills().flatMap(s => {
          const h = education.hours(playerId, s.id), total = Object.values(h).reduce((a, x) => a + x, 0);
          return total > 0 ? [{ cells: [s.name, String(education.proficiency(playerId, s.id)), String(h.practice ?? 0), String(h.study ?? 0)] }] : [];
        })));
        tables.push(table("Credentials", ["Qualification", "Issued", "Status"], education.credentialsOf(playerId).filter(c => occurred(c.issuedAt)).map(c =>
          ({ cells: [education.qualification(c.qualificationId)?.name ?? words(c.qualificationId), day(c.issuedAt), c.revoked && occurred(c.revoked.at) ? `Revoked ${day(c.revoked.at)}` : "Valid"] }))));
      }
      const careers = world.optionalModule("careers");
      if (careers) tables.push(table("Career", ["Role", "Employer", "From", "To", "Earned"], careers.career(playerId).filter(c => occurred(c.startedAt)).map(c =>
        ({ cells: [c.title, c.employer, day(c.startedAt), c.endedAt !== null && occurred(c.endedAt) ? day(c.endedAt) : "Present", coins(c.earned)] }))));
      return { section, title: "Character sheet", summary, tables };
    }
    case "companions": {
      const physiology = world.optionalModule("physiology"), evolution = world.optionalModule("evolution");
      const rows: { cells: string[]; subjectId?: string }[] = [], changes: { cells: string[]; subjectId?: string }[] = [];
      for (const c of world.optionalModule("companions")?.exportSnapshot() ?? []) {
        if (c.handlerId !== playerId) continue;
        const e = world.entities.get(c.companionId);
        const present = !!e && e.status === EntityStatus.ACTIVE && player.locationId !== null && e.locationId === player.locationId;
        const body = physiology?.hasBody(c.companionId) ? physiology.state(c.companionId) : undefined;
        const life = families?.lifeOf(c.companionId);
        rows.push({ subjectId: c.companionId, cells: [e?.name ?? "Your companion", body ? words(body.speciesId) : "—",
          body ? `${Math.floor(body.ageDays)} days${life ? ` (${life.stage})` : ""}` : "—",
          present ? `With you: nutrition ${c.nutrition}/100, energy ${c.energy}/100${body ? `, health ${Math.round(body.health)}` : ""}` : "Not with you; condition unknown",
          evolution ? String(evolution.experience(c.companionId)) : "—"] });
        for (const h of evolution?.history(c.companionId) ?? []) if (occurred(h.completedAt))
          changes.push({ subjectId: c.companionId, cells: [e?.name ?? "Your companion", words(h.from), words(h.into), day(h.completedAt)] });
      }
      return { section, title: "Pokémon records", summary: [{ label: "Companions", value: String(rows.length) }],
        tables: [table("Your companions", ["Name", "Species", "Age", "Condition", "Experience"], rows), table("Evolutions", ["Companion", "From", "Into", "Completed"], changes)] };
    }
    case "journal": {
      const facts = records.history().filter(f => f.learnedAt === undefined || occurred(f.learnedAt)).reverse();
      const topics = new Map<string, number>();
      for (const f of facts) topics.set(f.topic ?? "other", (topics.get(f.topic ?? "other") ?? 0) + 1);
      return { section, title: "Journal", summary: [{ label: "Entries", value: String(facts.length) }],
        tables: [table("Entries", ["When", "Entry", "Source"], facts.map(f => ({ cells: [f.learnedAt !== undefined ? dateAt(f.learnedAt).slice(0, 16).replace("T", " ") : "—", f.text, f.provenance ?? ""], ...(f.subjectId && { subjectId: f.subjectId }) }))),
          table("By topic", ["Topic", "Entries"], [...topics].sort((a, b) => b[1] - a[1]).map(([t, n]) => ({ cells: [t, String(n)] })))] };
    }
    case "family": {
      if (!families || !person) return { section, title: "Family tree", summary: [{ label: "Family records", value: "None recorded" }], tables: [], family: [] };
      const born = (id: string) => { const p = families.person(id), l = families.lifeOf(id); const at = p?.bornAt ?? l?.bornAt; return at === undefined || occurred(at); };
      const members = new Map<string, number>([[playerId, 0]]);
      const add = (id: string, g: number) => { if (!members.has(id) && born(id)) members.set(id, g); };
      for (const p of families.parentsOf(playerId)) { add(p, -1); for (const gp of families.parentsOf(p)) add(gp, -2); }
      for (const s of families.siblingsOf(playerId)) add(s, 0);
      for (const p of families.partnershipsOf(playerId)) if (occurred(p.since)) add(p.partners.find(x => x !== playerId)!, 0);
      for (const c of families.childrenOf(playerId)) { add(c, 1); for (const g of families.childrenOf(c)) add(g, 2); }
      const family: FamilyMember[] = [...members].map(([id, generation]) => {
        const p = families.person(id), at = p?.bornAt ?? families.lifeOf(id)?.bornAt;
        const died = p?.diedAt ?? families.lifeOf(id)?.diedAt ?? null;
        return { id, name: nameOf(id), relation: id === playerId ? "you" : families.relation(id, playerId) ?? "partner", generation,
          born: at !== undefined && occurred(at) ? day(at) : null, died: occurred(died) ? day(died) : null,
          parentIds: families.parentsOf(id).filter(x => members.has(x)) };
      }).sort((a, b) => a.generation - b.generation || (a.born ?? "").localeCompare(b.born ?? "") || a.id.localeCompare(b.id));
      return { section, title: "Family tree", summary: [{ label: "Relatives recorded", value: String(family.length - 1) }, { label: "Living", value: String(family.filter(m => !m.died && m.id !== playerId).length) }],
        tables: [table("Relatives", ["Name", "Relation", "Born", "Died"], family.filter(m => m.id !== playerId).map(m => ({ subjectId: m.id, cells: [m.name, m.relation, m.born ?? "—", m.died ?? "—"] })))], family };
    }
    case "finance": {
      const holder = `person:${playerId}`, finance = world.optionalModule("finance"), wallet = world.optionalModule("economy")?.getWallet(playerId);
      const summary: DashboardEntry[] = [];
      if (finance) {
        const w = finance.netWorth(holder);
        summary.push({ label: "Cash", value: coins(w.cash) }, { label: "Deposits", value: coins(w.deposits) }, { label: "Land", value: coins(w.land) },
          { label: "Farm shares", value: coins(w.shares) }, { label: "Debts", value: coins(w.debts) }, { label: "Net worth", value: coins(w.net) });
      } else if (wallet) summary.push({ label: "Cash", value: coins(wallet.balance) });
      const tables: DashboardTable[] = [];
      if (wallet) tables.push(table("Inventory", ["Item", "Quantity"], wallet.inventory.map(i => ({ subjectId: i.itemId, cells: [nameOf(i.itemId), String(i.quantity)] }))));
      if (finance) {
        const snap = finance.exportSnapshot();
        tables.push(table("Bank deposits", ["Bank", "Balance", "Rate"], snap.banks.filter(b => (b.deposits[holder] ?? 0) > 0).map(b =>
          ({ cells: [holderName(`organization:${b.orgId}`), coins(b.deposits[holder]!), `${Math.round(b.depositRate * 1000) / 10}%`] }))));
        tables.push(table("Land", ["Parcel", "Place", "Area ha", "Use", "Value", "Notes"], finance.parcelsOf(holder).map(p =>
          ({ subjectId: p.placeId, cells: [p.id, nameOf(p.placeId), String(p.areaHa), p.use, coins(p.value), [p.lien ? "lien" : "", Object.keys(p.taxArrears).length ? "tax arrears" : ""].filter(Boolean).join(", ") || "—"] }))));
        tables.push(table("Loans", ["Lender", "Principal", "Outstanding", "Instalment", "Next due", "Status"], finance.loansOf(holder).filter(l => occurred(l.startedAt)).map(l =>
          ({ cells: [holderName(l.lender.includes(":") ? l.lender : `organization:${l.lender}`), coins(l.principal), coins(l.outstanding), coins(l.instalment), l.status === "active" ? dateAt(l.nextDue).slice(0, 10) : "—", l.status] }))));
      }
      const inheritance = world.optionalModule("inheritance");
      if (inheritance) tables.push(table("Inheritances", ["From", "What", "Received"], inheritance.inherited(holder).concat(inheritance.inherited(playerId)).filter(i => occurred(i.at)).map(i =>
        ({ subjectId: i.from, cells: [nameOf(i.from), i.what, day(i.at)] }))));
      const accounting = world.optionalModule("accounting");
      if (accounting) {
        const lines = accounting.statement(holder).lines.filter(l => occurred(l.at));
        tables.push(table("Recent account entries", ["Date", "Memo", "Amount", "Balance"], lines.slice(-25).reverse().map(l => ({ cells: [day(l.at), l.memo, coins(l.amount), coins(l.balance)] }))));
      }
      return { section, title: "Finance", summary, tables };
    }
    case "timeline": {
      const items: TimelineItem[] = [];
      const push = (at: number | null | undefined, kind: string, text: string, subjectId?: string) => { if (occurred(at)) items.push({ at, date: dateAt(at), kind, text, ...(subjectId && { subjectId }) }); };
      if (person) push(person.bornAt, "life", "You were born.");
      for (const e of families?.events(playerId) ?? []) push(e.at, "life", e.text);
      for (const c of world.optionalModule("education")?.credentialsOf(playerId) ?? []) {
        push(c.issuedAt, "credential", `Awarded ${world.optionalModule("education")!.qualification(c.qualificationId)?.name ?? words(c.qualificationId)}.`);
        if (c.revoked) push(c.revoked.at, "credential", `Credential revoked: ${c.revoked.reason}`);
      }
      for (const c of world.optionalModule("careers")?.career(playerId) ?? []) {
        push(c.startedAt, "career", `Started as ${c.title} at ${c.employer}.`);
        if (c.endedAt !== null) push(c.endedAt, "career", `Left ${c.title} at ${c.employer}${c.endReason ? `: ${c.endReason}` : ""}.`);
      }
      for (const l of world.optionalModule("finance")?.loansOf(`person:${playerId}`) ?? []) for (const h of l.history) push(h.at, "finance", `Loan: ${h.event}`);
      for (const p of world.optionalModule("finance")?.parcelsOf(`person:${playerId}`) ?? []) for (const t of p.title) if (t.owner === `person:${playerId}`) push(t.at, "finance", `Acquired parcel ${p.id} at ${nameOf(p.placeId)} (${t.how}).`, p.placeId);
      for (const i of world.optionalModule("inheritance")?.inherited(`person:${playerId}`).concat(world.optionalModule("inheritance")!.inherited(playerId)) ?? []) push(i.at, "inheritance", `Inherited from ${nameOf(i.from)}: ${i.what}.`, i.from);
      // Records from before play resumed carry their own dates in their text, not a simulation time.
      for (const f of records.history()) if (f.learnedAt !== undefined && !f.topic?.startsWith("legacy.")) push(f.learnedAt, f.topic ?? "record", f.text, f.subjectId);
      items.sort((a, b) => b.at - a.at || a.kind.localeCompare(b.kind) || a.text.localeCompare(b.text));
      return { section, title: "Timeline", summary: [{ label: "Events", value: String(items.length) }, ...(items.length ? [{ label: "Earliest", value: items.at(-1)!.date.slice(0, 10) }] : [])],
        tables: [], timeline: items.slice(0, MAX_ROWS) };
    }
  }
}
