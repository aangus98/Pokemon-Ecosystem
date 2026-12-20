import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { WorldState } from "../saves/worldstate.js";
import { SimulationCoordinator } from "../engine/simulation.js";
import { EntityType } from "../engine/types.js";
import { SqliteCampaignRepository } from "../saves/persistence/sqlite-repository.js";
import { inspectSnapshot, WORLD_SNAPSHOT_SCHEMA_VERSION } from "../saves/persistence/contracts.js";
import { auditLedgerCompleteness } from "../saves/persistence/ledger-audit.js";

// Decision 005: the campaign ledger explains every published change.
const root = new URL("..", import.meta.url).pathname;
function sources(dir: string): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap(d =>
    d.isDirectory() ? sources(join(dir, d.name)) : d.name.endsWith(".ts") ? [join(dir, d.name)] : []);
}

test("only the repository publishes checkpoints, and every non-root publish goes through the ledgered commit", () => {
  const writers = ["engine", "saves", "systems", "scenarios"].flatMap(sources)
    .filter(f => /INSERT\s+(OR\s+\w+\s+)?INTO\s+(checkpoints|history|commands)\b/i.test(readFileSync(join(root, f), "utf8")));
  assert.deepEqual(writers.sort(), ["saves/persistence/ledger.ts", "saves/persistence/sqlite-repository.ts"]);
  const repo = readFileSync(join(root, "saves/persistence/sqlite-repository.ts"), "utf8");
  assert.equal(repo.match(/INSERT INTO checkpoints/g)?.length, 1, "one checkpoint writer");
  // Callers of the writer: three roots (seed, fork, legacy import) and the one commit path.
  const methods = [...repo.matchAll(/^ {2}(?:private |async )*(\w+)\s*\(/gm)].map(m => ({ name: m[1]!, at: m.index! }));
  const owner = (i: number) => methods.filter(m => m.at < i).at(-1)!.name;
  assert.deepEqual([...repo.matchAll(/this\.insertCheckpoint\(/g)].map(m => owner(m.index!)).sort(), ["commitInternal", "fork", "importLegacy", "initialize"]);
  assert.deepEqual([...repo.matchAll(/this\.commitInternal\(/g)].map(m => owner(m.index!)).sort(), ["commit", "commitCorrection", "commitModuleUpgrade"]);
  assert.match(repo, /request\.history\.length === 0\) throw new Error\("Commit requires ledger history\."\)/);
  assert.equal(repo.match(/appendLedger\(/g)?.length, 2, "the legacy import and the commit write the ledger");
});

test("the audit passes a ledgered campaign and reports a revision published without one", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    const repo = new SqliteCampaignRepository(db), scope = { campaignId: "audit", timelineId: "main" };
    const w = new WorldState({ name: "Audit", startDate: "2030-01-01T00:00:00Z", seed: "audit" });
    const place = w.entities.create({ name: "Depot", type: EntityType.LOCATION, currentTime: 0 });
    w.setPlayer(w.entities.create({ name: "Auditor", type: EntityType.HUMAN, locationId: place.id, currentTime: 0 }).id);
    const s = new SimulationCoordinator(w);
    await repo.initialize({ ...scope, name: "Audit", snapshot: inspectSnapshot(JSON.stringify(s.checkpoint())) });
    s.advanceTo(60);
    const next = s.checkpoint();
    await repo.commit({ ...scope, expectedRevision: 0, commandId: "wait", snapshot: inspectSnapshot(JSON.stringify(next)),
      sources: [{ sourceId: "audit-test", locator: "test:audit" }],
      history: [{ kind: "state_change", sourceId: "audit-test", correlationId: "wait", simulationTime: 60, payloadJson: "{}" }] });
    await repo.fork({ ...scope, timelineId: "side", parentTimelineId: "main", forkRevision: 1 });
    assert.deepEqual(auditLedgerCompleteness(db), { revisions: 3, records: 1, problems: [] });
    // A checkpoint smuggled in beside the repository is caught.
    db.prepare("INSERT INTO checkpoints VALUES (?, ?, ?, ?, ?, ?)").run("audit", "main", 2, WORLD_SNAPSHOT_SCHEMA_VERSION, 60, JSON.stringify(next));
    assert.deepEqual(auditLedgerCompleteness(db).problems.map(p => [p.timelineId, p.revision, p.problem]),
      [["main", 2, "revision has no command receipt"], ["main", 2, "revision has no ledger record"]]);
    // The schema itself refuses an unsourced or uncorrelated record.
    assert.throws(() => db.prepare(`INSERT INTO history (campaign_id,timeline_id,revision,ordinal,kind,simulation_time,payload_json,source_id,correlation_id)
      VALUES ('audit','main',2,0,'state_change',60,'{}',NULL,'x')`).run(), /correlation and source/);
  } finally { db.close(); }
});
