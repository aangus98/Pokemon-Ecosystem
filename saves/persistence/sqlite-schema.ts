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

/**
 * Migrate v1 history in place by rebuilding it and its dependent knowledge table.
 * Legacy correlation/correction metadata remains NULL rather than being invented.
 * Call inside the provisioning transaction with foreign keys enabled.
 */
export const SQLITE_MIGRATION_V2 = `
DROP VIEW actions;
DROP VIEW events;
DROP VIEW dialogue;
CREATE TABLE history_v2 (
  campaign_id TEXT NOT NULL,
  timeline_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  ordinal INTEGER NOT NULL CHECK(ordinal BETWEEN 0 AND 9007199254740991),
  kind TEXT NOT NULL CHECK(kind IN ('command','outcome','action','event','roll','dialogue','state_change','knowledge','transaction','correction')),
  simulation_time INTEGER NOT NULL CHECK(simulation_time BETWEEN 0 AND 9007199254740991),
  actor_id TEXT,
  source_id TEXT,
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
  correlation_id TEXT,
  correction_revision INTEGER,
  correction_ordinal INTEGER,
  PRIMARY KEY (campaign_id, timeline_id, revision, ordinal),
  FOREIGN KEY (campaign_id, timeline_id, revision)
    REFERENCES checkpoints(campaign_id, timeline_id, revision),
  FOREIGN KEY (campaign_id, timeline_id, actor_id)
    REFERENCES entities(campaign_id, timeline_id, entity_id),
  FOREIGN KEY (campaign_id, source_id) REFERENCES sources(campaign_id, source_id),
  FOREIGN KEY (campaign_id, timeline_id, correction_revision, correction_ordinal)
    REFERENCES history_v2(campaign_id, timeline_id, revision, ordinal),
  CHECK ((correction_revision IS NULL AND correction_ordinal IS NULL) OR
    (kind = 'correction' AND correction_revision IS NOT NULL AND correction_ordinal IS NOT NULL AND
      (correction_revision < revision OR (correction_revision = revision AND correction_ordinal < ordinal))))
) STRICT;
INSERT INTO history_v2 (
  campaign_id, timeline_id, revision, ordinal, kind, simulation_time, actor_id, source_id, payload_json
) SELECT campaign_id, timeline_id, revision, ordinal, kind, simulation_time, actor_id, source_id, payload_json FROM history;
CREATE TABLE knowledge_v2 (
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
    REFERENCES history_v2(campaign_id, timeline_id, revision, ordinal)
) STRICT;
INSERT INTO knowledge_v2 SELECT * FROM knowledge;
DROP TABLE knowledge;
DROP TABLE history;
ALTER TABLE history_v2 RENAME TO history;
ALTER TABLE knowledge_v2 RENAME TO knowledge;
CREATE INDEX history_by_time ON history(campaign_id, timeline_id, simulation_time, revision, ordinal);
CREATE INDEX history_by_actor ON history(campaign_id, timeline_id, actor_id, revision, ordinal);
CREATE INDEX history_by_correlation ON history(campaign_id, timeline_id, correlation_id, revision, ordinal);
CREATE INDEX knowledge_by_topic ON knowledge(campaign_id, timeline_id, character_id, topic);
CREATE VIEW actions AS SELECT * FROM history WHERE kind = 'action';
CREATE VIEW events AS SELECT * FROM history WHERE kind = 'event';
CREATE VIEW dialogue AS SELECT * FROM history WHERE kind = 'dialogue';

CREATE TRIGGER history_append_guard BEFORE INSERT ON history BEGIN
  SELECT CASE WHEN NEW.correlation_id IS NULL OR length(trim(NEW.correlation_id)) = 0 OR
    NEW.source_id IS NULL OR length(trim(NEW.source_id)) = 0
    THEN RAISE(ABORT, 'Ledger requires correlation and source') END;
  SELECT CASE WHEN NEW.kind = 'correction' AND NEW.correction_revision IS NULL
    THEN RAISE(ABORT, 'Correction must reference an earlier record') END;
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM history WHERE campaign_id = NEW.campaign_id AND timeline_id = NEW.timeline_id
      AND revision = NEW.revision AND ordinal = NEW.ordinal
  ) THEN RAISE(ABORT, 'Ledger record already exists') END;
  SELECT CASE WHEN NEW.ordinal <> COALESCE((
    SELECT MAX(ordinal) + 1 FROM history WHERE campaign_id = NEW.campaign_id AND timeline_id = NEW.timeline_id AND revision = NEW.revision
  ), 0) THEN RAISE(ABORT, 'Ledger ordinal must be consecutive') END;
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM history WHERE campaign_id = NEW.campaign_id AND timeline_id = NEW.timeline_id
      AND (revision > NEW.revision OR simulation_time > NEW.simulation_time)
  ) THEN RAISE(ABORT, 'Ledger cannot move backward') END;
  SELECT CASE WHEN NEW.simulation_time > (
    SELECT simulation_time FROM checkpoints WHERE campaign_id = NEW.campaign_id AND timeline_id = NEW.timeline_id AND revision = NEW.revision
  ) THEN RAISE(ABORT, 'Ledger time is after checkpoint') END;
END;
CREATE TRIGGER history_no_update BEFORE UPDATE ON history BEGIN
  SELECT RAISE(ABORT, 'Ledger is append-only');
END;
CREATE TRIGGER history_no_delete BEFORE DELETE ON history BEGIN
  SELECT RAISE(ABORT, 'Ledger is append-only');
END;
CREATE TRIGGER source_no_replace BEFORE INSERT ON sources WHEN EXISTS (
  SELECT 1 FROM sources WHERE campaign_id = NEW.campaign_id AND source_id = NEW.source_id
) BEGIN
  SELECT RAISE(ABORT, 'Source identity already exists');
END;
CREATE TRIGGER source_no_update BEFORE UPDATE ON sources BEGIN
  SELECT RAISE(ABORT, 'Source provenance is immutable');
END;
CREATE TRIGGER source_no_delete BEFORE DELETE ON sources BEGIN
  SELECT RAISE(ABORT, 'Source provenance is immutable');
END;
`;

/** A command receipt seals its checkpoint's ledger and cannot be rewritten. */
export const SQLITE_MIGRATION_V3 = `
CREATE TRIGGER history_sealed_revision BEFORE INSERT ON history WHEN EXISTS (
  SELECT 1 FROM commands WHERE campaign_id=NEW.campaign_id AND timeline_id=NEW.timeline_id AND committed_revision=NEW.revision
) BEGIN
  SELECT RAISE(ABORT, 'Ledger revision is sealed');
END;
CREATE TRIGGER checkpoints_no_replace BEFORE INSERT ON checkpoints WHEN EXISTS (
  SELECT 1 FROM checkpoints WHERE campaign_id=NEW.campaign_id AND timeline_id=NEW.timeline_id AND revision=NEW.revision
) BEGIN
  SELECT RAISE(ABORT, 'Checkpoint already exists');
END;
CREATE TRIGGER checkpoints_no_update BEFORE UPDATE ON checkpoints BEGIN
  SELECT RAISE(ABORT, 'Checkpoint is immutable');
END;
CREATE TRIGGER checkpoints_no_delete BEFORE DELETE ON checkpoints BEGIN
  SELECT RAISE(ABORT, 'Checkpoint is immutable');
END;
CREATE TRIGGER commands_no_replace BEFORE INSERT ON commands WHEN EXISTS (
  SELECT 1 FROM commands WHERE campaign_id=NEW.campaign_id AND timeline_id=NEW.timeline_id
    AND (command_id=NEW.command_id OR committed_revision=NEW.committed_revision)
) BEGIN
  SELECT RAISE(ABORT, 'Command receipt already exists (UNIQUE)');
END;
CREATE TRIGGER commands_no_update BEFORE UPDATE ON commands BEGIN
  SELECT RAISE(ABORT, 'Command receipt is immutable');
END;
CREATE TRIGGER commands_no_delete BEFORE DELETE ON commands BEGIN
  SELECT RAISE(ABORT, 'Command receipt is immutable');
END;
`;

/** Indexed history subjects and topics; lineage is immutable after creation. */
export const SQLITE_MIGRATION_V4 = `
ALTER TABLE history ADD COLUMN event_id TEXT;
ALTER TABLE history ADD COLUMN topic TEXT;
CREATE INDEX history_by_event ON history(campaign_id,timeline_id,event_id,revision,ordinal);
CREATE INDEX history_by_topic ON history(campaign_id,timeline_id,topic,revision,ordinal);
CREATE TABLE history_entities (
  campaign_id TEXT NOT NULL,
  timeline_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  ordinal INTEGER NOT NULL,
  entity_id TEXT NOT NULL,
  PRIMARY KEY(campaign_id,timeline_id,revision,ordinal,entity_id),
  FOREIGN KEY(campaign_id,timeline_id,revision,ordinal) REFERENCES history(campaign_id,timeline_id,revision,ordinal),
  FOREIGN KEY(campaign_id,timeline_id,entity_id) REFERENCES entities(campaign_id,timeline_id,entity_id)
) STRICT;
CREATE INDEX history_entities_by_entity ON history_entities(campaign_id,timeline_id,entity_id,revision,ordinal);
CREATE TRIGGER history_subject_guard BEFORE INSERT ON history_entities BEGIN
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM commands WHERE campaign_id=NEW.campaign_id AND timeline_id=NEW.timeline_id AND committed_revision=NEW.revision
  ) THEN RAISE(ABORT, 'Ledger revision is sealed') END;
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM history_entities WHERE campaign_id=NEW.campaign_id AND timeline_id=NEW.timeline_id
      AND revision=NEW.revision AND ordinal=NEW.ordinal AND entity_id=NEW.entity_id
  ) THEN RAISE(ABORT, 'History subject already exists') END;
END;
CREATE TRIGGER history_subject_no_update BEFORE UPDATE ON history_entities BEGIN
  SELECT RAISE(ABORT, 'History subject is immutable');
END;
CREATE TRIGGER history_subject_no_delete BEFORE DELETE ON history_entities BEGIN
  SELECT RAISE(ABORT, 'History subject is immutable');
END;
CREATE TABLE sealed_roots (
  campaign_id TEXT NOT NULL,
  timeline_id TEXT NOT NULL,
  root_revision INTEGER NOT NULL DEFAULT 0 CHECK(root_revision=0),
  PRIMARY KEY(campaign_id,timeline_id),
  FOREIGN KEY(campaign_id,timeline_id,root_revision) REFERENCES checkpoints(campaign_id,timeline_id,revision)
) STRICT;
INSERT INTO sealed_roots(campaign_id,timeline_id) SELECT campaign_id,timeline_id FROM checkpoints WHERE revision=0;
CREATE TRIGGER history_sealed_root BEFORE INSERT ON history WHEN NEW.revision=0 AND EXISTS (
  SELECT 1 FROM sealed_roots WHERE campaign_id=NEW.campaign_id AND timeline_id=NEW.timeline_id
) BEGIN SELECT RAISE(ABORT,'Ledger root is sealed'); END;
CREATE TRIGGER subjects_sealed_root BEFORE INSERT ON history_entities WHEN NEW.revision=0 AND EXISTS (
  SELECT 1 FROM sealed_roots WHERE campaign_id=NEW.campaign_id AND timeline_id=NEW.timeline_id
) BEGIN SELECT RAISE(ABORT,'Ledger root is sealed'); END;
CREATE TRIGGER root_seal_no_update BEFORE UPDATE ON sealed_roots BEGIN
  SELECT RAISE(ABORT,'Root seal is immutable');
END;
CREATE TRIGGER root_seal_no_delete BEFORE DELETE ON sealed_roots BEGIN
  SELECT RAISE(ABORT,'Root seal is immutable');
END;
CREATE TRIGGER timeline_no_replace BEFORE INSERT ON timelines WHEN EXISTS (
  SELECT 1 FROM timelines WHERE campaign_id=NEW.campaign_id AND timeline_id=NEW.timeline_id
) BEGIN SELECT RAISE(ABORT, 'Timeline already exists'); END;
CREATE TRIGGER timeline_no_update BEFORE UPDATE ON timelines BEGIN
  SELECT RAISE(ABORT,'Timeline lineage is immutable');
END;
CREATE TRIGGER timeline_no_delete BEFORE DELETE ON timelines BEGIN
  SELECT RAISE(ABORT,'Timeline lineage is immutable');
END;
`;

/** Durable proposal and independent player approval records. These are not world
 * history until the transactional gateway commits the accepted command. */
export const SQLITE_MIGRATION_V5 = `
CREATE TABLE gateway_proposals (
  campaign_id TEXT NOT NULL,
  timeline_id TEXT NOT NULL,
  proposal_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  expected_revision INTEGER NOT NULL CHECK(expected_revision BETWEEN 0 AND 9007199254740991),
  proposal_json TEXT NOT NULL CHECK(json_valid(proposal_json) AND json_type(proposal_json)='object'),
  origin_json TEXT CHECK(origin_json IS NULL OR (json_valid(origin_json) AND json_type(origin_json)='object')),
  PRIMARY KEY(campaign_id,timeline_id,proposal_id),
  FOREIGN KEY(campaign_id,timeline_id,expected_revision) REFERENCES checkpoints(campaign_id,timeline_id,revision),
  FOREIGN KEY(campaign_id,timeline_id,player_id) REFERENCES entities(campaign_id,timeline_id,entity_id)
) STRICT;
CREATE TABLE gateway_approvals (
  campaign_id TEXT NOT NULL,
  timeline_id TEXT NOT NULL,
  proposal_id TEXT NOT NULL,
  approval_json TEXT NOT NULL CHECK(json_valid(approval_json) AND json_type(approval_json)='object'),
  PRIMARY KEY(campaign_id,timeline_id,proposal_id),
  FOREIGN KEY(campaign_id,timeline_id,proposal_id) REFERENCES gateway_proposals(campaign_id,timeline_id,proposal_id)
) STRICT;
CREATE TRIGGER proposal_no_replace BEFORE INSERT ON gateway_proposals WHEN EXISTS (
  SELECT 1 FROM gateway_proposals WHERE campaign_id=NEW.campaign_id AND timeline_id=NEW.timeline_id AND proposal_id=NEW.proposal_id
) BEGIN SELECT RAISE(ABORT,'Proposal identity already exists'); END;
CREATE TRIGGER proposal_no_update BEFORE UPDATE ON gateway_proposals BEGIN SELECT RAISE(ABORT,'Proposal is immutable'); END;
CREATE TRIGGER proposal_no_delete BEFORE DELETE ON gateway_proposals BEGIN SELECT RAISE(ABORT,'Proposal is immutable'); END;
CREATE TRIGGER approval_no_replace BEFORE INSERT ON gateway_approvals WHEN EXISTS (
  SELECT 1 FROM gateway_approvals WHERE campaign_id=NEW.campaign_id AND timeline_id=NEW.timeline_id AND proposal_id=NEW.proposal_id
) BEGIN SELECT RAISE(ABORT,'Approval already exists'); END;
CREATE TRIGGER approval_no_update BEFORE UPDATE ON gateway_approvals BEGIN SELECT RAISE(ABORT,'Approval is immutable'); END;
CREATE TRIGGER approval_no_delete BEFORE DELETE ON gateway_approvals BEGIN SELECT RAISE(ABORT,'Approval is immutable'); END;
`;

/** Provision an empty database or migrate v1–v4; refuse unknown versions. */
export function provisionSqliteSchema(db: DatabaseSync): void {
  db.exec("PRAGMA foreign_keys = ON");
  if (db.prepare("PRAGMA foreign_keys").get()?.foreign_keys !== 1) {
    throw new Error("Foreign key enforcement is required.");
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    const version = db.prepare("PRAGMA user_version").get()?.user_version;
    if (version !== 0 && version !== 1 && version !== 2 && version !== 3 && version !== 4 && version !== PERSISTENCE_SCHEMA_VERSION) {
      throw new Error("Unsupported persistence schema version.");
    }
    if (version === 0) {
      const existing = db.prepare("SELECT name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' LIMIT 1").get();
      if (existing) throw new Error("Refusing to initialize a nonempty unversioned database.");
      db.exec(SQLITE_SCHEMA_V1);
    }
    if (version === 0 || version === 1) {
      db.exec(SQLITE_MIGRATION_V2);
    }
    if (version === 0 || version === 1 || version === 2) {
      db.exec(SQLITE_MIGRATION_V3);
    }
    if (version === 0 || version === 1 || version === 2 || version === 3) {
      db.exec(SQLITE_MIGRATION_V4);
    }
    if (version === 0 || version === 1 || version === 2 || version === 3 || version === 4) {
      db.exec(SQLITE_MIGRATION_V5);
      db.exec(`PRAGMA user_version = ${PERSISTENCE_SCHEMA_VERSION}`);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
