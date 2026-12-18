# Phase II.1.4 — Append-only campaign ledger

Baseline: main commit `6243cdfc04ff5def78b230eff39dd918a418d1c4` (II.1.3 merged). All 65 repository source blobs matched the pinned Git tree before implementation.

## Record model

The existing history table is the ledger; no parallel competing archive. Each entry has a campaign/timeline/revision/ordinal identity, simulation time, kind, exact JSON payload, source reference, optional actor reference, and correlation ID. The ten record kinds are command, outcome, action, event, roll, dialogue, state_change, knowledge, transaction and correction. A correlation ID groups related records, e.g. a command, its roll, state effects and outcome. It is an opaque grouping identifier, not yet a foreign key to a command receipt.

New entries must reference an explicit campaign-scoped source. Actors are optional for non-person events, but when supplied must resolve in the entry's timeline. Source locators and optional content digests/JSON remain immutable; a changed source receives a new identity. Digests are supplied by the caller, not verified against external documents in this milestone.

Entries append in consecutive ordinal order within a revision, and cannot move backward in revision or simulation time relative to existing entries. Equal timestamps are ordered by revision and ordinal. Entries cannot be later than their checkpoint. A correction references an earlier record in the same timeline; the original record remains unchanged and queryable. The ledger stores accepted facts but does not decide whether a claim or correction is authorized.

## Implementation and migration

- Storage schema v2 extends history with command/outcome kinds, correlation and correction-target fields and a correlation index.
- The transactional v1-to-v2 migration rebuilds history and its dependent knowledge table, retaining original payloads, IDs, provenance and knowledge links. Legacy missing metadata remains NULL; it is not inferred or fabricated. New rows are required to contain source and correlation references.
- SQL triggers prevent history update, deletion and replacement, prevent source mutation/replacement, reject gaps and late older-revision appends, and enforce the upper simulation-time bound. Scoped foreign keys enforce actor, source, checkpoint and correction links.
- `insertLedgerSource` creates immutable provenance records. `appendLedger` validates input and appends a batch with a nested savepoint; a failure rolls back the entire batch. The caller can include it in a larger transaction. A successful standalone append does not persist game effects, reserve a command ID, or seal a revision.

## Verification

Build and typecheck passed. 116 tests passed (110 prior + 6 new). Existing schema tests were adapted to supply explicit source and correlation columns; their integrity and rollback assertions remain. New tests verify preserved v1 history and knowledge, on-disk close/reopen, chronological correlation grouping, mutation and replacement rejection, scoped corrections, invalid provenance and time bounds, rollback of failed batches and outer transactions. Existing JSON saves are unchanged.

## Limits and next milestone

This is a working storage-side ledger, not yet automatically populated by gameplay. Revision sealing, expected-revision checks, command idempotency, the lower bound on time relative to the previous checkpoint, complete world validation, random state and ledger writes within one atomic command transaction follow in II.1.5. Retrieval and visibility filtering follow II.1.8 and later knowledge milestones. Database-level immutability is not tamper-proof against a database owner who can drop triggers or rewrite files. No user save migration or live campaign writes occurred.

Next: II.1.5 — transactional state commits; persist the complete checkpoint, command receipt, entity projections and history atomically with conflict detection and safe retries.
