# Phase II.3.2 — Explicitly authorized canon corrections

## Scope

This first correction workflow repairs the **display name of an established
place**, without changing its stable identity, parent, position, historical
records or routes. The active player's current place or a visible active local
child location can be corrected. Both foundational and campaign records can
receive an authorized correction; original provenance is never replaced.
Unknown remote places and conflicts return generic failures. The four authored
Saltmarsh stops are protected because the scenario currently resolves them by
name. The workflow also refuses corrections during a pending action.

This is an administrative retcon, not a simulated event. It does not advance
time, spend money, affect rolls/relationships, create player commitments or
change prior observations. More general corrections to NPC identities,
geography, dates, finances, dialogue, or other domains need domain-specific
validation and dependency handlers; this implementation does not pretend to
provide unrestricted JSON editing.

## Local use

Use `npm run gateway:start` and `npm run gateway:play` against an existing
private demo. `status` shows IDs for current and visible local locations.
For example, first create a non-reserved local location through the usual
approved creation proposal, then correct its name:

```text
correct {"entityId":"<visible location ID>","newName":"Meadow Station","reason":"Correct a spelling error in established campaign notes."}
```

The player client displays the exact old/new names, reason, revision and
impact. Type **CORRECT** only to authorize the exact proposal; other input
leaves the campaign unchanged. It prints the exact approval JSON before
execution. If a network interruption occurs after approval, use
`retry-correction <approval JSON>` and explicitly confirm again; a committed
request returns the original receipt instead of applying the change again.
Do not share private credentials or administrative records with a model.

## Transport and transaction boundary

Both POST endpoints require the independently authenticated player role.
Neither model nor admin credentials can invoke them.

- `/v1/correction/preview`: version 1, kind `correction_preview`, campaignId,
  timelineId, proposalId, expectedRevision, entityId, newName, reason.
- `/v1/correction/apply`: same fields, kind `correction_apply`, plus the
  exact `approvalDigest` from the preview.

A preview is read-only and deterministic; the digest binds the timeline,
revision, proposal, player, authenticated principal, before/after values and
impact report. The digest is not a secret or a substitute for player-role
authentication; it ensures the trusted UI submits the exact reviewed input.
The apply endpoint passes only the approved proposal through a separate
trusted repository operation, never a caller-provided snapshot or patch.
The repository independently rebuilds the change from the original revision,
validates the digest, checks the current revision atomically and stores the
checkpoint, identity projection, audit and receipt together. Stale approvals
cannot silently rebase. Repeated exact approvals deduplicate by a
timeline-scoped deterministic command ID. Preview proposals are not separately
persisted until authorized/committed; the client can retain the exact approval
to recover after reconnect.

## Impact and audit

The preview identifies the player's relationship to the affected visible
location and reports which dependency classes are preserved and which historic
text is not rewritten. A detailed exact-ID/old-name reference inventory is
computed from the prior snapshot and preserved in the administrative audit,
rather than revealing private NPC records, schedules or counts to a player
or model. The inventory is a diagnostic of exact string references, not
semantic analysis of prose or external records.

The immutable canon registry retains the original establishment record plus
an append-only, ordered correction chain: scope, original revision, identity,
before/after, reason, in-world time, player/principal, proposal and command IDs,
and approval digest. The current place name must match the latest correction.
The ledger stores a typed `state_change` with topic `canon-correction`, linked
to the prior checkpoint revision; revision-zero identities may have no earlier
ledger entry. The existing `correctionOf` mechanism for correcting earlier
ledger *records* remains unchanged. Admin checkpoint and history tools can
inspect the audit; player queries expose only appropriate current-world facts.
Ordinary commits cannot inject corrections or rewrite/remove the audit. Older
checkpoints need no migration; the correction materializes their original
canonical provenance if required.

## Verification

Tests exercise authenticated HTTP/terminal preview, decline and exact approval,
modified/stale proposals and different principals, hidden locations, normalized
name conflicts, scenario name protections, original and current values, route
preservation, unchanged time/RNG/event state, chained corrections, database
reopen and idempotency, fork isolation, ordinary-commit denial and rollback
when the ledger insert fails. Administrative impact counts are not projected
into model context.

Next: II.3.3 — formal module interfaces, dependencies, versions and configuration.
