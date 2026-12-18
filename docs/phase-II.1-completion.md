# Phase II.1 — Persistent campaign infrastructure: exit gate

Baseline: main commit `c2e99190c7e0ce02e46b7e58633d8c27f8604634` (II.1.5 merged). All 71 source blobs verified against the pinned Git tree. Roadmap: Pokémon Living World RPG — Implementation Roadmap, II.1.6–II.1.8.

## II.1.6 — Checkpoints, recovery and isolated timelines

The SQLite repository creates immutable checkpoints with the full simulation JSON. Load by campaign/timeline/revision, or load the latest published revision. A fork transaction creates a new timeline in the same campaign, referencing an exact published parent checkpoint; its revision zero is the byte-identical parent state with independent entity projections. IDs, RNG, scheduled events, pending actions, economy and scenario state are retained. Each branch has independent commands and subsequent revisions. No parent history or checkpoint is rewritten. Nested forks are supported.

`replay(ref, afterRevision, limit)` pages through the timeline's committed checkpoints without applying effects or rerolling. This is historical snapshot playback, not a general command re-execution engine: older command records may not contain an executable declaration. The recovery test separately restores the same paused expedition twice, acknowledges its notice and resumes it to equivalent outcomes. Command receipts prevent reapplying previously committed effects. To recover after failed speculative execution, discard uncommitted in-memory state and reload.

## II.1.7 — Legacy JSON import

`importLegacy` takes exact JSON plus a source locator; `importLegacyFile` reads UTF-8 without writing the original. In one transaction it validates the schema/engine restoration, audits known event/action/promise/favor references, creates the campaign and root projection, records the SHA-256 source digest, imports documented event and action history plus actual recorded rolls, and seals the imported root ledger. The original JSON is retained verbatim with all scenario and unknown fields, including original pending events and RNG. The ledger does not invent missing facts, dialogue or transactions; other historical state remains in the checkpoint. Same-time legacy action/event ordering is a deterministic projection, not an inferred total ordering of original events.

Supported imports use the engine's schema 3 (including both immutable pre-database MVP expedition fixtures). Earlier incompatible schema versions, malformed UTF-8, invalid state and dangling known references are refused rather than guessed; dedicated conversion rules are required if actual schema 1/2 saves appear. Existing domain validation covers economy, jobs, companions, research and routes; custom event payloads or extension fields are retained but cannot have arbitrary reference semantics inferred.

## II.1.8 — Retrieval

`CampaignHistoryReader.query` is a trusted GM-side query with campaign/timeline scope, stable actor or subject entity ID, event ID, topic, record kind, simulation-time range and inclusive in-world date/timestamp bounds. Date-only strings mean midnight UTC. New ledger entries can explicitly index event IDs, topics and subject entities; recognized older event payload paths are supported without inventing metadata. Rows retain original timeline/revision/ordinal, actor, subjects, raw JSON, correlation, correction target and immutable source locator/digest/content. Legacy missing provenance remains null.

Keyset pagination freezes the published head of the requested timeline; cursors are bound to the query scope/filters and original horizon. Ancestor history is returned only through each fork's exact source revision, in lineage order before the child; siblings and post-fork parent events never leak. Set includeAncestors=false for timeline-local data. Checkpoint replay is separately paged and may include new checkpoints appended between pages. These are trusted storage queries, not player-facing knowledge permissions or authorization: II.2 and later knowledge milestones must filter results before sending them to the AI/player.

## Storage schema v4

Adds indexed event/topic fields, scoped history subject references and immutable timeline/root-sealing safeguards. Migrates v1–v3 transactionally, sealing published existing roots while preserving old contents. Optional metadata is included in new command digests only when present, maintaining exact retry compatibility for old receipt requests. Checkpoint start date cannot be changed by an ordinary commit. No runtime dependency or gameplay rules changed.

## Exit gate verification

| Roadmap gate | Verified behavior |
|---|---|
| Reload paused expedition after simulated crash | Close an on-disk connection with an abandoned transaction; reopen original checkpoint; acknowledge pending notice and resume to equivalent results. |
| Repeat payout without duplication | Commit and retry the delivery receipt; retain 36 coins without a second award. |
| Branch before a delivery, original unchanged | Fork revision zero, choose a detour with 12 coins; original stays at 36 coins and original JSON is unchanged. Ancestor retrieval excludes post-fork payout. |
| Migrate older save and compare state/RNG | Import both frozen schema-3 MVP fixtures with opaque extension fields, retained source file bytes, exact state, events and RNG. |

Build and typecheck pass; 131 tests pass (124 prior + 7 new). New tests also cover replay paging, nested forks, invalid import rollback, event/entity/date/topic query, fixed-head cursor isolation across branches/campaigns and v3 receipt digest compatibility. Tests use synthetic fixtures; no live campaign files were modified.

## Phase status and next steps

II.1.1 through II.1.8 are implemented at the local repository/storage level. Automatic live action capture, a trusted command executor, player-visible context filtering, complete legacy import support for unknown schemas, backups/retention, hosted database selection and multi-process load testing are not included. These are explicit limitations, not claimed completed features. The concrete SQLite backend remains the provisional local choice.

Next: II.2 — Transactional AI gateway and cross-session play. Route AI action proposals through engine validation and execution, generate authoritative outcomes and ledger events, then use the repository for atomic commits and safe contextual retrieval.
