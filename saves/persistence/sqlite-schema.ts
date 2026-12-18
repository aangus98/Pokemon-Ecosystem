import type { DatabaseSync } from "node:sqlite";
import { PERSISTENCE_SCHEMA_VERSION } from "./contracts.js";

/**
 * Proposed SQLite v1 layout. A checkpoint is authoritative for simulation
 * reload; relational records are scoped history and query projections.
 * This milestone provisions the schema, not a production repository adapter.
 */
export const SQLITE_SCHEMA_V1 = `
CREATE TABLE campaigns (
  campaign_id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL CHECK(length(trim(name)) > 0),
  world_id TEXT NOT NULL
) STRICT;
CREATE TABLE timelines (
  campaign_id TEXT NOT NULL,
  timeline_id TEXT NOT NULL,
  parent_timeline_id TEXT,
  fork_revision INTEGER,
  PRIMARY KEY (campaign_id, timeline_id),
  FOREIGN KEY (campaign_id) REFERENCES campaigns(campaign_id),
  FOREIGN KEY (campaign_id, parent_timeline_id, fork_revision)
    REFERENCES checkpoints(campaign_id, timeline_id, revision),
  CHECK ((parent_timeline_id IS NULL AND fork_revision IS NULL) OR
         (parent_timeline_id IS NOT NULL AND fork_revision IS NOT NULL AND
          fork_revision >= 0 AND parent_timeline_id <> timeline_id))
) STRICT;
CREATE TABLE checkpoints (
  campaign_id TEXT NOT NULL,
  timeline_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(revision BETWEEN 0 AND 9007199254740991),
  snapshot_schema_version INTEGER NOT NULL CHECK(snapshot_schema_version > 0),
  simulation_time INTEGER NOT NULL CHECK(simulation_time BETWEEN 0 AND 9007199254740991),
  snapshot_json TEXT NOT NULL CHECK(json_valid(snapshot_json) AND json_type(snapshot_json) = 'object'),
  PRIMARY KEY (campaign_id, timeline_id, revision),
  FOREIGN KEY (campaign_id, timeline_id) REFERENCES timelines(campaign_id, timeline_id)
) STRICT;
CREATE TABLE commands (
  campaign_id TEXT NOT NULL,
  timeline_id TEXT NOT NULL,
  command_id TEXT NOT NULL,
  request_digest TEXT NOT NULL,
  committed_revision INTEGER NOT NULL CHECK(committed_revision > 0),
  PRIMARY KEY (campaign_id, timeline_id, command_id),
  UNIQUE (campaign_id, timeline_id, committed_revision),
  FOREIGN KEY (campaign_id, timeline_id, committed_revision)
    REFERENCES checkpoints(campaign_id, timeline_id, revision)
) STRICT;
CREATE TABLE sources (
  campaign_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  locator TEXT NOT NULL,
  content_digest TEXT,
  source_json TEXT CHECK(source_json IS NULL OR json_valid(source_json)),
  PRIMARY KEY (campaign_id, source_id),
  FOREIGN KEY (campaign_id) REFERENCES campaigns(campaign_id)
) STRICT;
CREATE TABLE entities (
  campaign_id TEXT NOT NULL,
  timeline_id TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  name TEXT NOT NULL,
  updated_revision INTEGER NOT NULL,
  entity_json TEXT NOT NULL CHECK(json_valid(entity_json) AND json_type(entity_json) = 'object'),
  PRIMARY KEY (campaign_id, timeline_id, entity_id),
  FOREIGN KEY (campaign_id, timeline_id, updated_revision)
    REFERENCES checkpoints(campaign_id, timeline_id, revision)
) STRICT;
CREATE TABLE history (
  campaign_id TEXT NOT NULL,
  timeline_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  ordinal INTEGER NOT NULL CHECK(ordinal >= 0),
  kind TEXT NOT NULL CHECK(kind IN ('action','event','roll','dialogue','state_change','knowledge','transaction','correction')),
  simulation_time INTEGER NOT NULL CHECK(simulation_time BETWEEN 0 AND 9007199254740991),
  actor_id TEXT,
  source_id TEXT,
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
  PRIMARY KEY (campaign_id, timeline_id, revision, ordinal),
  FOREIGN KEY (campaign_id, timeline_id, revision)
    REFERENCES checkpoints(campaign_id, timeline_id, revision),
  FOREIGN KEY (campaign_id, timeline_id, actor_id)
    REFERENCES entities(campaign_id, timeline_id, entity_id),
  FOREIGN KEY (campaign_id, source_id) REFERENCES sources(campaign_id, source_id)
) STRICT;
CREATE TABLE knowledge (
  campaign_id TEXT NOT NULL,
  timeline_id TEXT NOT NULL,
  character_id TEXT NOT NULL,
  knowledge_id TEXT NOT NULL,
  learned_revision INTEGER NOT NULL,
  learned_ordinal INTEGER NOT NULL,
  topic TEXT NOT NULL,
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
  PRIMARY KEY (campaign_id, timeline_id, character_id, knowledge_id),
  FOREIGN KEY (campaign_id, timeline_id, character_id)
    REFERENCES entities(campaign_id, timeline_id, entity_id),
  FOREIGN KEY (campaign_id, timeline_id, learned_revision, learned_ordinal)
    REFERENCES history(campaign_id, timeline_id, revision, ordinal)
) STRICT;
CREATE INDEX entities_by_name ON entities(campaign_id, timeline_id, name);
CREATE INDEX history_by_time ON history(campaign_id, timeline_id, simulation_time, revision, ordinal);
CREATE INDEX history_by_actor ON history(campaign_id, timeline_id, actor_id, revision, ordinal);
CREATE INDEX knowledge_by_topic ON knowledge(campaign_id, timeline_id, character_id, topic);
CREATE VIEW actions AS SELECT * FROM history WHERE kind = 'action';
CREATE VIEW events AS SELECT * FROM history WHERE kind = 'event';
CREATE VIEW dialogue AS SELECT * FROM history WHERE kind = 'dialogue';
`;

/** Install only an empty v0 schema. Refuse newer versions rather than downgrade. */
export function provisionSqliteSchema(db: DatabaseSync): void {
  db.exec("PRAGMA foreign_keys = ON");
  if (db.prepare("PRAGMA foreign_keys").get()?.foreign_keys !== 1) {
    throw new Error("Foreign key enforcement is required.");
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    const version = db.prepare("PRAGMA user_version").get()?.user_version;
    if (version !== 0 && version !== PERSISTENCE_SCHEMA_VERSION) {
      throw new Error("Unsupported persistence schema version.");
    }
    if (version === 0) {
      const existing = db.prepare("SELECT name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' LIMIT 1").get();
      if (existing) throw new Error("Refusing to initialize a nonempty unversioned database.");
      db.exec(SQLITE_SCHEMA_V1);
      db.exec(`PRAGMA user_version = ${PERSISTENCE_SCHEMA_VERSION}`);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
