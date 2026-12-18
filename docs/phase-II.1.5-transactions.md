# Phase II.1.5 — Transactional state commits

Baseline: main commit `c8a067b2dc55dca9fc8b4b18290429839b3954b6` (II.1.4 merged). All 68 source blobs matched the pinned Git tree before implementation.

## Concrete repository

`SqliteCampaignRepository` implements the existing asynchronous CampaignRepository contract using Node's synchronous SQLite connection. The caller owns the database connection and closes it. The adapter provisions schema v3 and uses a five-second busy timeout and BEGIN IMMEDIATE writer transaction. The existing CLI and simulation remain independent of the storage driver.

- Initialize campaign, root timeline, revision zero and entity projection in one transaction. The entire input JSON remains authoritative.
- Load a specific published revision or the newest published revision scoped to campaign/timeline. Revision zero is the root; subsequent revisions require a command receipt. Unsealed low-level orphan checkpoints are not promoted automatically.
- Commit an already-resolved world checkpoint against an expected revision. The repository restores through the core simulation validator and checks identity continuity; callers may also supply a scenario validator (the tests use Expedition restoration). Validate non-regressing simulation time and ledger timestamps within the old-to-new checkpoint interval.
- Register immutable sources (reuse only byte-identical source metadata), write a complete checkpoint and its entity projections, append the provided ledger batch, then insert the command receipt last. Commit all writes together or roll back all of them. The full checkpoint contains clock, RNG, event queue, action history, economy, inventory and scenario state, including opaque extension fields supplied by the caller.
- A command ID is unique per campaign/timeline. An identical commit retry (SHA-256 of an ordered, scoped request tuple including exact snapshot and payload bytes) returns its original checkpoint even after newer revisions. A different payload under the same command ID returns command_conflict. A stale expected revision returns revision_conflict; a missing campaign/timeline returns not_found. Invalid state or a database failure throws without publishing changes. A caller must retry the original request rather than execute a fresh action.

## Schema v3

The transactional v2-to-v3 migration adds triggers that protect checkpoints and command receipts against update, delete or replacement and prevent further append to a revision sealed by a receipt. Existing v1 databases upgrade through v2 then v3. Existing v2 records, including receipts, retain their original digest and content; the adapter does not invent a new digest for legacy receipts. Root ledger history is not sealed by a command receipt (reserved for future legacy import); repository initialization creates only the root checkpoint/projection, never backfills historical claims.

## Verification

- Build/typecheck pass and 124 tests pass (116 prior + 8 new).
- Tests cover both baseline saves, scope isolation, initialization and disk reopen; a real delivery payout and later companion care; exact retry and rejection of changed command contents; rollback of checkpoint/projections/new provenance/history on a failed ledger insert; two database connections with stale state; real consequential roll/RNG rollback and retry; rejected invalid state, backwards time and conflicting sources; migration and sealing; committed disk reopen with unknown JSON fields.
- The earlier rollback unit test now writes its receipt last, as required by sealing. No dependency or gameplay changes.
- No actual user save files were migrated, modified or replaced.

## Remaining scope

This is a local storage adapter, not automatic live gameplay wiring. The caller resolves actions against detached state using the trusted simulation and submits the resulting checkpoint and genuine ledger records. Shape/restore validation and identity checks cannot prove an arbitrary supplied state or ledger was actually produced by the engine; a trusted action service and automatic event capture are later integration work. No in-memory object is rolled back by a database failure: discard the speculative state or reload the last committed snapshot. Tests use two connections and sequential stale writes; parallel-process contention and hosted deployment are not characterized. Database ownership is trusted; a privileged operator could drop triggers. Existing scenario-specific role references and complete legacy import audits remain future work.

Next: II.1.6 — checkpoint creation, reload, replay, isolated forks and interruption recovery.
