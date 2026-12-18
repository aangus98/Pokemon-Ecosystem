import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { atlasEntityId } from "../engine/geography.js";
import { buildLegacyImportFromFiles } from "../engine/legacy-import.js";
import type { LegacyImportReport } from "../engine/legacy-import.js";
import { activateLegacyCampaign } from "../engine/legacy-activation.js";
import type { LegacyChainPaths } from "../engine/legacy-activation.js";
import { applyCampaignAuthoring } from "../engine/campaign-authoring.js";
import { proposalDigest } from "../engine/legacy-mechanics.js";
import type { ConversionProposal } from "../engine/legacy-mechanics.js";
import { extractionDigest } from "../engine/legacy-reconciliation.js";
import { archiveLegacySource, createLegacyArchive } from "../engine/legacy-sources.js";
import { SqliteCampaignRepository } from "../saves/persistence/sqlite-repository.js";
import { SqliteProposalStore } from "../saves/persistence/sqlite-proposals.js";
import { CampaignHistoryReader } from "../saves/persistence/retrieval.js";
import { TokenAuthenticator } from "../engine/service/auth.js";
import { createGatewayServer } from "../engine/service/http.js";
import { AdminInspector } from "../engine/gateway/admin-inspection.js";
import { ModelGatewayClient, PlayerApprovalClient } from "../engine/client/gateway-client.js";
import type { GatewayProposal, PlayerIntent, VisibleFact } from "../engine/gateway/contracts.js";
import { WorldState } from "../saves/worldstate.js";

// A synthetic stand-in for a legacy campaign. The real documents are never fixtures.
const journal = [
  "June 1. Rowan reached Sandgem Town with his Turtwig, Bramble.",                 // p0001
  "Professor Elm said, \"Bring your pond notes to my lab on June 2 at ten.\"",     // p0002
  "Rowan had 80 coins and five Oran Berries.",                                     // p0003
  "Bramble is rested but peckish.",                                                // p0004
  "Elm's Lab sits at the edge of Sandgem. Reed Pond lies just north of town.",     // p0005
  "Rowan and Elm have been studying the pond's Bidoof since May.",                // p0006
  "Elm told Rowan, \"Your notes are the best I have seen.\"",                      // p0007
  "Elm met Dawn in town to discuss funding.",                                      // p0008
  "Rowan borrowed a boat at Reed Pond; the owner is not named.",                   // p0009
].join("\n\n") + "\n";
const ev = (n: number, quote: string) => [{ passageId: `journal:p${String(n).padStart(4, "0")}`, quote }];
type Rec = Record<string, unknown>;
const records = (): Rec[] => [
  { id: "rowan", kind: "character", certainty: "stated", fields: { name: "Rowan" }, evidence: ev(1, "Rowan reached Sandgem Town") },
  { id: "elm", kind: "character", certainty: "stated", fields: { name: "Professor Elm", role: "professor" }, evidence: ev(2, "Professor Elm said") },
  { id: "dawn", kind: "character", certainty: "stated", fields: { name: "Dawn" }, evidence: ev(8, "Elm met Dawn") },
  { id: "sandgem", kind: "location", certainty: "stated", fields: { name: "Sandgem Town" }, evidence: ev(1, "Sandgem Town") },
  { id: "lab", kind: "location", certainty: "stated", fields: { name: "Elm's Lab", withinRef: "sandgem" }, evidence: ev(5, "Elm's Lab sits at the edge of Sandgem.") },
  { id: "pond", kind: "location", certainty: "stated", fields: { name: "Reed Pond", withinRef: "sandgem" }, evidence: ev(5, "Reed Pond lies just north of town.") },
  { id: "bramble", kind: "pokemon", certainty: "stated", fields: { species: "Turtwig", nickname: "Bramble", keeperRef: "rowan", recordedMechanics: ["rested", "peckish"] },
    evidence: [...ev(1, "his Turtwig, Bramble"), ...ev(4, "Bramble is rested but peckish.")] },
  { id: "arrival", kind: "event", certainty: "stated", storyTime: { label: "June 1", date: "2026-06-01" },
    fields: { summary: "Rowan reaches Sandgem Town with Bramble.", participantRefs: ["rowan", "bramble"], locationRef: "sandgem" }, evidence: ev(1, "June 1. Rowan reached Sandgem Town") },
  { id: "lab-visit", kind: "appointment", certainty: "stated", storyTime: { label: "June 2 at ten", date: "2026-06-02", time: "10:00" },
    fields: { summary: "Bring the pond notes to Elm's lab.", status: "scheduled", participantRefs: ["rowan", "elm"], locationRef: "lab" }, evidence: ev(2, "Bring your pond notes to my lab on June 2 at ten.") },
  { id: "purse", kind: "balance", certainty: "stated", storyTime: { label: "June 1", date: "2026-06-01" },
    fields: { holderRef: "rowan", amount: 80, currency: "coins" }, evidence: ev(3, "Rowan had 80 coins") },
  { id: "berries", kind: "inventory", certainty: "stated", storyTime: { label: "June 1", date: "2026-06-01" },
    fields: { holderRef: "rowan", item: "Oran Berry", quantity: 5 }, evidence: ev(3, "five Oran Berries") },
  { id: "bidoof-study", kind: "study", certainty: "stated", storyTime: { label: "since May" },
    fields: { title: "Bidoof at Reed Pond", status: "active", investigatorRefs: ["rowan", "elm"], locationRef: "pond" }, evidence: ev(6, "studying the pond's Bidoof since May") },
  { id: "partners", kind: "relationship", certainty: "stated", fields: { fromRef: "rowan", toRef: "elm", nature: "research partners" },
    evidence: ev(6, "Rowan and Elm have been studying") },
  { id: "praise", kind: "dialogue", certainty: "stated", fields: { speakerRef: "elm", listenerRefs: ["rowan"], utterance: "Your notes are the best I have seen." },
    evidence: ev(7, "Your notes are the best I have seen.") },
  { id: "funding", kind: "event", certainty: "stated", fields: { summary: "Elm and Dawn discuss funding.", participantRefs: ["elm", "dawn"], locationRef: "sandgem" },
    evidence: ev(8, "Elm met Dawn in town to discuss funding.") },
  { id: "boat", kind: "event", certainty: "stated", fields: { summary: "Rowan borrows a boat at Reed Pond.", participantRefs: ["rowan"], locationRef: "pond" },
    evidence: ev(9, "Rowan borrowed a boat at Reed Pond") },
];
const decisions = (): Rec[] => [
  { id: "boat-owner", type: "unresolved", recordIds: ["boat"], passageIds: ["journal:p0009"], rationale: "Who owns the boat is never stated." },
];
const proposals = (): ConversionProposal[] => [
  { id: "energy", kind: "convert", subjectId: "bramble", mechanicIds: ["bramble:m1"], target: "pokemon.condition.energy", value: 90, method: "\"rested\" → 90", rationale: "Rested." },
  { id: "nutrition", kind: "convert", subjectId: "bramble", mechanicIds: ["bramble:m2"], target: "pokemon.condition.nutrition", value: 55, method: "\"peckish\" → 55", rationale: "A little hungry." },
];
const manifest = (conversionSha256: string) => ({
  version: 1, campaign: "campaign", conversionSha256, preparedBy: "Preparer",
  resume: { at: "2026-06-02T08:00:00Z", basisRecordIds: ["lab-visit"], rationale: "The morning of the lab visit." },
  player: { identityId: "rowan", locationId: "lab", basisRecordIds: ["lab-visit"], rationale: "He is at the lab early." },
  locations: [
    { identityId: "sandgem", atlasPlaceId: "settlement:sinnoh:sandgem-town" },
    { identityId: "lab", originalWithin: "sandgem", slug: "elms-lab", kind: "landmark" },
    { identityId: "pond", originalWithin: "sandgem", slug: "reed-pond", kind: "habitat", habitatProfileId: "freshwater-pond" },
  ],
  placements: [
    { identityId: "bramble", locationId: "lab", basisRecordIds: ["arrival"], rationale: "Travels with Rowan." },
    { identityId: "elm", locationId: "lab", basisRecordIds: ["lab-visit"], rationale: "Host of the visit." },
    { identityId: "dawn", locationId: "sandgem", basisRecordIds: ["funding"], rationale: "Last recorded in town." },
  ],
  companions: [{ pokemonId: "bramble", rationItem: "Oran Berry", basisRecordIds: ["arrival"], rationale: "His only Pokémon." }],
});

/** Prepare the archive and every chain file, as an operator would with the CLIs. */
function prepareChain(root: string): LegacyChainPaths {
  const archiveDir = join(root, "archive");
  createLegacyArchive(archiveDir, "campaign", 1);
  const source = join(root, "journal.md"); writeFileSync(source, journal);
  archiveLegacySource(archiveDir, { path: source, id: "journal", title: "Campaign journal", kind: "notes", archivedAt: "2026-12-18T12:00:00.000Z" });
  const write = (name: string, value: unknown) => { const path = join(root, name); const bytes = Buffer.from(JSON.stringify(value)); writeFileSync(path, bytes); return { path, sha: extractionDigest(bytes) }; };
  const extraction = write("extraction.json", { version: 1, campaign: "campaign", extractedBy: "Extractor", nonHistoricalPassages: [], records: records() });
  const reconciliation = write("reconciliation.json", { version: 1, campaign: "campaign", extractionSha256: extraction.sha, reconciledBy: "Reviewer", decisions: decisions() });
  const ps = proposals();
  const conversion = write("conversion.json", { version: 1, campaign: "campaign", reconciliationSha256: reconciliation.sha, proposedBy: "Proposer", proposals: ps,
    approvals: ps.map(p => ({ proposalId: p.id, decision: "approved", decidedBy: "Owner", proposalSha256: proposalDigest(p) })) });
  const m = write("manifest.json", manifest(conversion.sha));
  return { archiveDir, extraction: extraction.path, reconciliation: reconciliation.path, conversion: conversion.path, manifest: m.path };
}
function dryRun(chain: LegacyChainPaths, dir: string): LegacyImportReport {
  const { checkpointJson, report } = buildLegacyImportFromFiles(chain);
  mkdirSync(dir);
  writeFileSync(join(dir, "candidate-checkpoint.json"), checkpointJson);
  writeFileSync(join(dir, "import-report.json"), JSON.stringify(report, null, 2));
  return report;
}
const approve = (r: LegacyImportReport, path: string) => writeFileSync(path, JSON.stringify({ version: 1, campaign: r.campaign,
  decisions: r.corrections.map(c => ({ correctionId: c.id, correctionSha256: c.sha256, decision: "approved", decidedBy: "Owner" })) }));

async function serve(dbPath: string, authPath: string) {
  const db = new DatabaseSync(dbPath), repository = new SqliteCampaignRepository(db);
  const server = createGatewayServer({ repository, proposals: new SqliteProposalStore(db), auth: new TokenAuthenticator(JSON.parse(readFileSync(authPath, "utf8"))),
    inspector: new AdminInspector(repository, new CampaignHistoryReader(db)) });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); assert.ok(address && typeof address !== "string");
  return { base: `http://127.0.0.1:${address.port}`, close: async () => {
    server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve())); db.close();
  } };
}
/** One conversation: a fresh model client and player approval client. */
async function conversation(base: string, tokens: { model: string; player: string }) {
  const model = await ModelGatewayClient.connect(base, tokens.model), player = await PlayerApprovalClient.connect(base, tokens.player);
  const commit = async (p: GatewayProposal) => {
    const review = await player.review(p.proposalId); assert.deepEqual(review.proposal, p);
    await player.approve(review.proposal);
    return model.execute(p.proposalId, p.expectedRevision);
  };
  const choose = async (match: (i: PlayerIntent, label: string) => boolean) => {
    const q = await model.query({ kind: "choices" });
    const choice = q.view.choices?.find(c => match(c.intent, c.label));
    assert.ok(choice, `expected a choice; have ${q.view.choices?.map(c => c.label).join(" | ")}`);
    return commit(await model.register(choice.intent, q.revision));
  };
  const history = async (topic?: string) => {
    const facts: VisibleFact[] = [];
    let after: string | undefined;
    do {
      const page = await model.query({ kind: "known_history", ...(topic && { topic }), limit: 25, ...(after && { after }) });
      facts.push(...page.view.facts); after = page.view.continuation;
    } while (after);
    return facts;
  };
  return { model, commit, choose, history };
}

test("a reviewed legacy import resumes through the gateway and play continues across conversations", async () => {
  const root = mkdtempSync(join(tmpdir(), "legacy-continuation-"));
  try {
    const chain = prepareChain(root);
    const candidate = join(root, "candidate"), reviewPath = join(root, "review.json"), live = join(root, "live");
    const report = dryRun(chain, candidate);
    assert.deepEqual(report.blockers, []);
    assert.deepEqual(report.continuity.chronicle, { entryIds: ["arrival", "lab-visit", "bidoof-study", "partners", "praise", "boat"], gapIds: ["boat-owner"], withheldIds: ["funding"] });
    assert.ok(report.corrections.some(c => c.id === "player_records"));
    const name = new Map(report.entities.map(e => [e.identityId, e.entityId]));

    // Activation refuses an unreviewed import and leaves nothing behind.
    writeFileSync(reviewPath, JSON.stringify({ version: 1, campaign: "campaign", decisions: [] }));
    await assert.rejects(activateLegacyCampaign({ chain, candidateDir: candidate, review: reviewPath, outDir: live }), /needs_review/);
    assert.equal(existsSync(live), false);
    approve(report, reviewPath);
    // ... a candidate that is not the one described ...
    const checkpointPath = join(candidate, "candidate-checkpoint.json"), original = readFileSync(checkpointPath, "utf8");
    writeFileSync(checkpointPath, original.replace("\"Legacy campaign campaign\"", "\"Tampered\""));
    await assert.rejects(activateLegacyCampaign({ chain, candidateDir: candidate, review: reviewPath, outDir: live }), /not the one the report describes/);
    writeFileSync(checkpointPath, original);
    // ... and evidence that changed after the dry run.
    const manifestBytes = readFileSync(chain.manifest, "utf8");
    writeFileSync(chain.manifest, manifestBytes.replace("He is at the lab early.", "He is at the lab."));
    await assert.rejects(activateLegacyCampaign({ chain, candidateDir: candidate, review: reviewPath, outDir: live }), /changed since the dry run/);
    writeFileSync(chain.manifest, manifestBytes);

    const activated = await activateLegacyCampaign({ chain, candidateDir: candidate, review: reviewPath, outDir: live });
    assert.equal(activated.revision, 1);
    assert.equal(activated.playerId, name.get("rowan"));
    assert.equal(statSync(activated.tokensPath).mode & 0o077, 0);
    await assert.rejects(activateLegacyCampaign({ chain, candidateDir: candidate, review: reviewPath, outDir: live }), /EEXIST/, "never overwrites");
    const scope = { campaignId: activated.campaignId, timelineId: activated.timelineId };

    // Source documents are retained in the campaign's provenance, and the whole reconciled history is in its ledger.
    {
      const db = new DatabaseSync(activated.dbPath);
      try {
        const sources = db.prepare("SELECT source_id,locator,content_digest FROM sources WHERE campaign_id=? ORDER BY source_id").all(scope.campaignId);
        const archived = JSON.parse(readFileSync(join(chain.archiveDir, "inventory.json"), "utf8")).sources[0];
        assert.ok(sources.some(s => s.source_id === "legacy-source:journal" && s.content_digest === archived.sha256 && s.locator === `legacy-archive:campaign/${archived.file}`));
        const reader = new CampaignHistoryReader(db);
        const funding = await reader.query({ ...scope, topic: "legacy.event", entityId: name.get("dawn")! } as never);
        assert.equal(JSON.stringify(funding).includes("Elm and Dawn discuss funding."), true, "operators keep records the player was not party to");
      } finally { db.close(); }
    }

    // Operator authoring: what the sources never described, added explicitly.
    const lab = report.resume.locationEntityId, pond = report.entities.find(e => e.identityId === "pond")!.entityId, town = atlasEntityId("settlement:sinnoh:sandgem-town");
    {
      const db = new DatabaseSync(activated.dbPath);
      try {
        const authored = await applyCampaignAuthoring(new SqliteCampaignRepository(db), scope, {
          version: 1, authoredBy: "Operator", rationale: "Local paths and the day's errand, not in the journal.",
          routes: [
            { originId: lab, destinationId: town, distanceKm: 0.5, terrain: "urban", mode: "walk", fareCoins: 0, bidirectional: true, signposted: true },
            { originId: lab, destinationId: pond, distanceKm: 1, terrain: "forest", mode: "walk", fareCoins: 0, bidirectional: true, signposted: true },
          ],
          workOffers: [{ id: "sample-case", description: "Carry Elm's sample case into town", pickupId: lab, destinationId: town,
            recipientId: name.get("dawn")!, deadline: "2026-06-02T12:00:00Z", payout: 30 }],
        });
        assert.equal(authored.revision, 2);
      } finally { db.close(); }
    }
    const tokens = JSON.parse(readFileSync(activated.tokensPath, "utf8"));

    // Conversation 1: resume, check what Rowan knows, then care and work.
    let service = await serve(activated.dbPath, activated.authPath);
    try {
      const a = await conversation(service.base, tokens);
      const status = await a.model.query({ kind: "status" });
      const said = status.view.facts.map(f => f.text);
      assert.ok(said.includes("In-world date: 2026-06-02T08:00:00.000Z."), "correct time");
      assert.ok(said.includes("Current location: Elm's Lab."), "correct place");
      assert.ok(said.includes("Balance: 80 coins."), "finances");
      assert.ok(said.includes("Inventory: Oran Berry × 5."));
      assert.ok(said.includes("Companion present: Bramble; nutrition 55/100, energy 90/100."), "companions");
      assert.ok(said.includes("Recorded appointment: Bring the pond notes to Elm's lab.; 2026-06-02 at 10:00 UTC (upcoming)."), "appointments");
      const legacy = await a.history();
      const texts = legacy.map(f => f.text).join("\n");
      assert.match(texts, /Rowan → Professor Elm: research partners/, "relationships");
      assert.match(texts, /since May: Study "Bidoof at Reed Pond" \(active\)/, "research");
      assert.match(texts, /Professor Elm: "Your notes are the best I have seen\."/);
      assert.match(texts, /Not settled by your campaign records: Who owns the boat is never stated\./, "gaps stay gaps");
      assert.ok(legacy.filter(f => f.topic?.startsWith("legacy.")).every(f => /passages journal:p\d{4}/.test(f.provenance ?? "")), "every record cites its source");
      assert.ok(!texts.includes("funding") && !texts.includes("Dawn"), "records Rowan was not party to stay hidden");

      // Care.
      const fed = await a.choose(i => i.kind === "care" && i.task === "feed");
      assert.equal(fed.outcome.status, "succeeded");
      // Work: take the posted errand, walk into town, hand it over.
      await a.choose((i, label) => i.kind === "accept_job" && label.startsWith("Posted work: Carry Elm's sample case"));
      await a.choose(i => i.kind === "travel" && i.destinationId === town);
      const paid = await a.choose(i => i.kind === "complete_job");
      assert.match(paid.outcome.facts.map(f => f.text).join(" "), /Received 30 coins/);
    } finally { await service.close(); }

    // Conversation 2: a new server and new clients pick up where the last left off.
    service = await serve(activated.dbPath, activated.authPath);
    try {
      const b = await conversation(service.base, tokens);
      const said = (await b.model.query({ kind: "status" })).view.facts.map(f => f.text);
      assert.ok(said.includes("Balance: 110 coins."));
      assert.ok(said.includes("Inventory: Oran Berry × 4."), "the feeding used a berry");
      assert.ok(said.some(t => t.startsWith("Recorded appointment: Bring the pond notes")), "the appointment is still remembered");
      // Research: back past the lab to the pond, survey, then write it up.
      await b.choose(i => i.kind === "travel" && i.destinationId === lab);
      await b.choose(i => i.kind === "travel" && i.destinationId === pond);
      const survey = await b.choose(i => i.kind === "survey");
      assert.equal(survey.outcome.status, "succeeded");
      const q = await b.model.query({ kind: "status" });
      let calls = 0;
      const research = await b.model.proposeWith({ propose: async packet => {
        calls++;
        assert.ok(packet.facts.some(f => f.text.includes("Bidoof at Reed Pond")), "the earlier study informs the write-up");
        return { ...scope, version: 1, kind: "propose", proposalId: "pond-report", expectedRevision: packet.revision,
          intent: { kind: "submit_research", question: "Do Bidoof at Reed Pond feed in the morning?", hypothesis: "They forage at the reed line after dawn." } };
      } }, q.revision, { intent: { kind: "submit_research", question: "Do Bidoof at Reed Pond feed in the morning?", hypothesis: "They forage at the reed line after dawn." } });
      assert.equal(calls, 1);
      const submitted = await b.commit(research);
      assert.match(submitted.outcome.facts.map(f => f.text).join(" "), /Report submitted citing 1 survey interval\(s\)\. No reviewer is present/);
      const after = await b.history();
      assert.ok(after.some(f => f.topic === "research" && f.text.includes("Do Bidoof at Reed Pond feed")));
      assert.ok(after.some(f => f.topic === "legacy.study"), "legacy history still sits alongside new play");
    } finally { await service.close(); }

    // The chronicle never changes in play.
    const db = new DatabaseSync(activated.dbPath);
    try {
      const latest = (await new SqliteCampaignRepository(db).load(scope))!;
      const world = WorldState.fromSnapshot(JSON.parse(latest.snapshot.json));
      assert.deepEqual(world.getLegacyChronicle(), WorldState.fromSnapshot(JSON.parse(readFileSync(checkpointPath, "utf8"))).getLegacyChronicle());
    } finally { db.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("the legacy chronicle cannot be rewritten and authored work cannot be backdated", async () => {
  const root = mkdtempSync(join(tmpdir(), "legacy-immutable-"));
  try {
    const chain = prepareChain(root);
    const candidate = join(root, "candidate"), reviewPath = join(root, "review.json");
    approve(dryRun(chain, candidate), reviewPath);
    const activated = await activateLegacyCampaign({ chain, candidateDir: candidate, review: reviewPath, outDir: join(root, "live") });
    const scope = { campaignId: activated.campaignId, timelineId: activated.timelineId };
    const db = new DatabaseSync(activated.dbPath);
    try {
      const repository = new SqliteCampaignRepository(db);
      const latest = (await repository.load(scope))!;
      const edited = JSON.parse(latest.snapshot.json);
      edited.legacyChronicle.gaps = [];
      const { inspectSnapshot } = await import("../saves/persistence/contracts.js");
      await assert.rejects(repository.commit({ ...scope, expectedRevision: latest.revision, commandId: "rewrite-history", snapshot: inspectSnapshot(JSON.stringify(edited)),
        history: [{ kind: "state_change", simulationTime: 0, payloadJson: "{}", sourceId: "legacy-import:campaign", correlationId: "x" }] }), /legacy chronicle cannot change/);
      const town = atlasEntityId("settlement:sinnoh:sandgem-town");
      await assert.rejects(applyCampaignAuthoring(repository, scope, { version: 1, authoredBy: "Operator", rationale: "Late errand.", routes: [],
        workOffers: [{ id: "late", description: "Too late", pickupId: town, destinationId: atlasEntityId("settlement:sinnoh:jubilife-city"),
          recipientId: activated.playerId, deadline: "2026-06-01T12:00:00Z", payout: 5 }] }), /whole second after the current campaign time/);
      assert.equal((await repository.load(scope))!.revision, latest.revision, "nothing was committed");
    } finally { db.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
