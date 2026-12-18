# Phase II.1.2 — Campaign persistence contract and storage schema

## Scope and decision

Baseline: main commit `35bfd2e6de44103f4b6eb86c123b50f90c23b661` (merged II.1.1).
Use SQLite as the initial local backend candidate, with the async CampaignRepository interface as the portability boundary. Node 24's built-in SQLite supports a local, disk-backed database without new packages, foreign keys, transactions and indexed reads. This proof does not settle the hosted deployment architecture: a multi-user service may later need a server database, authentication, backups, concurrent connections and an equivalent adapter. SQLite-specific DDL is intentionally isolated.

The engine remains the authority on world rules and feasibility. A database stores accepted state, history and provenance; it must not invent gameplay outcomes. The existing JSON save path remains unchanged.

## Versioning and responsibilities

- Storage schema v1 is independent of engine snapshot schema v3.
- Checkpoint JSON is authoritative for exact simulation restoration (including RNG, scheduled events, pending actions, scenario-specific and unknown fields). Envelope inspection validates only version, world ID and simulation time; the domain engine must still validate the complete state.
- A storage revision is not a turn or timestamp. Each accepted persistent command increments the revision even if simulation time is unchanged.
- Relational rows are scoped history and query projections, not an alternative source of world state.
- Provisioning is transactional and repeatable for a v1 database; it refuses unversioned nonempty databases and unknown versions. Full schema integrity verification and data migrations are future work.

## Initial relational model

| Table | Purpose |
|---|---|
| campaigns | Stable campaign identity and associated world |
| timelines | Campaign-scoped timeline, optional parent and exact fork checkpoint |
| checkpoints | Immutable-by-contract revision, simulation time, snapshot schema and raw JSON |
| commands | Timeline-scoped unique command ID, request digest and committed revision |
| sources | Campaign-scoped origin and content digest for provenance |
| entities | Timeline-scoped entity projection and revision |
| history | Ordered typed records for actions, events, rolls, dialogue, state changes, knowledge, transactions and corrections |
| knowledge | Character-scoped knowledge linked to a historical record |

Composite foreign keys prevent a record in one campaign or timeline from referencing another's entities or checkpoints. Shared source references are campaign-scoped. Indexed reads support history by time/actor and knowledge by topic; action, event and dialogue views filter history by kind. Future retrieval must also distinguish character-accessible knowledge from GM-only world truth.

## Repository semantics (contract, not yet a production implementation)

1. Initialize a new campaign and root timeline with revision zero; reject existing identity.
2. Load only the requested campaign/timeline, optionally at a specific revision.
3. Commit against an expected revision. A successful command stores checkpoint, command receipt and associated history atomically. An identical command replay returns its original committed checkpoint without applying effects twice; a conflicting command ID or stale revision is rejected.
4. A failed commit publishes neither state nor history.

Future adapters must enforce world identity, immutable history, command digest normalization, validation of complete state, monotonic simulation time, revision continuity, and projection consistency. SQL constraints alone do not establish these rules. Fork inheritance, correction policy, projection population, source ingestion, authorization and the real save migration are deferred to subsequent milestones.

## Verification

- Node 24.24.0; no package or lockfile changes.
- `npm run build`, `npm run typecheck`, and `npm test` passed.
- 104 tests passed (99 baseline + 5 new).
- New tests cover strict envelope parsing and unknown field retention; versioned schema provisioning; reopening an on-disk database with both baseline checkpoints; campaign/timeline/provenance reference isolation; rollback and unique command constraints.
- No real player saves are moved or altered. No production adapter, runtime persistence wiring, hosted database or gameplay feature is introduced.

## Next milestone

II.1.3: establish stable campaign, timeline and entity identity and reference integrity. Build on the contract without replacing the engine's existing identifiers or guessing missing identities in legacy saves.
