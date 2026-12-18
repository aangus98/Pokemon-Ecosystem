# Phase II.1.3 — Stable, scoped identities

Baseline: merged II.1.2, main commit `58f24dff0d3bbf281310e41163f90d8ed9f2f446`.
All 62 source blobs matched the pinned Git tree before implementation.

## Identity rules

- A campaign has a stable opaque ID independent of the world ID. A timeline has a stable ID within its campaign; a branch receives a new timeline ID.
- Entity references are the tuple (campaign ID, timeline ID, entity ID). Unqualified engine IDs inherit the snapshot's scope when projected. Structured tuple encoding avoids delimiter collisions.
- Generate new campaign/timeline identifiers using UUIDs once and persist them. Reopening an existing checkpoint uses its existing identity, not a fresh allocation.
- Preserve all legacy engine IDs verbatim, including non-UUID IDs. Reject invalid, blank or duplicate IDs rather than silently inventing replacements.
- Display names, locations and lifecycle status are mutable; identity, classification and creation time are not. Distinct entities may share a name. A terminal entity remains referenceable by history.
- An ordinary consecutive checkpoint must retain its campaign, timeline and world identity, increment the storage revision by one and retain all prior entity identities. Newly created entities are allowed. Timeline forks and audited corrections are separate operations.

## Implementation

`saves/persistence/identity.ts` provides UUID allocation, scoped references and a collision-safe reference key, a checkpoint-derived entity projection with revision, and typed reference resolution. Construction validates the envelope, entity uniqueness, location references, the player and route endpoints. A separate continuity check compares adjacent projections. Neither mutates a snapshot nor depends on the database driver.

The II.1.2 SQLite schema already provides composite primary keys for campaign/timeline/entity, checkpoint revision foreign keys and scoped history/knowledge references. This milestone verifies that the projected rows fit those constraints and that the same legacy entity ID is independently addressable in different campaigns and timelines. A projection's updatedRevision denotes the checkpoint at which the row was evaluated, not necessarily the last revision at which mutable fields changed.

## Scope and limits

This is executable storage-side identity validation and a projection contract. It does not yet wire the projection into production writes, implement the ledger or transactions, perform a fork, or import existing saves. Runtime validation of domain state and other system-specific references (e.g. action and relationship details) remains with the engine; full import/reference auditing follows II.1.7. Legacy expedition role lookup still uses scenario display names on restoration; replacing those with explicit persisted scenario role references is outside this storage milestone. No gameplay, existing JSON schema, dependencies or SQL schema version changed.

## Verification

- Build and typecheck pass.
- 110 tests pass (104 baseline + 6 new).
- Tests cover allocation, stable identity across both immutable baseline saves, namespace and display-name collision isolation, invalid and dangling references, immutable identity continuity across revisions, and SQL uniqueness/revision constraints.
- No user saves were touched.

Next: II.1.4 — append-only persistent campaign ledger for commands, outcomes, rolls, state changes and dialogue with actor, correlation and provenance references.
