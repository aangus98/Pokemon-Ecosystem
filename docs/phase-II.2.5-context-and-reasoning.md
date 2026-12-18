# Phase II.2.5 — Bounded context and selective reasoning

Implements the roadmap's gateway context assembly, optional reasoning escalation
and replayable accepted proposal records. Phase II.2.6 still owns authentication,
network transport and service-wide rate/cost controls.

## Context assembly

The version-1 `assemble` request carries campaign/timeline, request ID,
expected revision and optional typed intent, entity IDs and topics (at most
eight of each). Player identity and availability come only from trusted
context. The reader loads one published checkpoint, rejects stale or
cross-scope requests, and builds the packet from the existing player-only
projection, never admin inspection or raw ledger rows.

Pending decisions, pending actions, current character facts and commitments
are prioritized. Relevant entity/topic matches come before unrelated history;
recent facts break ties. Exact duplicates are removed. Verbatim dialogue pairs
are kept together rather than shortened. The completed JSON packet includes
provenance, visible-fact omission count, revision, in-world time and a SHA-256
context digest. The digest covers the bounded packet and scope, not the model's
private reasoning. The packet byte limit includes the digest and envelope,
measured as serialized UTF-8, not model tokens. Oversized facts are omitted;
the existing paginated queries remain available for more detail. Omission
counts describe only deduplicated player-visible facts considered.

## Escalation policy v1

| Request | Reasoning mode | Max model calls per request | Max packet facts | Max packet bytes |
|---|---|---:|---:|---:|
| Travel, wait, survey, jobs, care, interruptions | Engine only | 0 | 24 | 8,192 |
| Dialogue, creation or open scene | Creative | 1 | 48 | 16,384 |
| Research interpretation | Interpretive | 1 | 48 | 16,384 |

The policy does not decide action feasibility, time, rewards, mechanics or
canon. The optional provider receives a detached bounded context packet and
the separately schema-validated focus request, not trusted approvals or raw
state. The coordinator bypasses the provider for engine-only requests and
makes at most one call for creative/interpretive requests. It checks returned
proposals for schema, scope, revision and requested intent kind; invalid
results or provider failure return structured rejection without retry.
It does not execute or approve anything, and registration rechecks revision
so an asynchronous provider result cannot advance old world state.

The provider interface is intentionally neutral; a live AI connection has not
been deployed. These are provisional request-level ceilings, not a token
budget or global rate limit. The internal projection currently scans snapshot
history before bounding the outward packet; indexed retrieval, context
quality tuning, provider timeouts and campaign-wide budgets need later work.

## Durable proposals and independent authorization

SQLite migration v5 adds immutable, campaign/timeline-scoped proposal and
approval tables. A trusted host registers an exact parsed AI proposal, linked
to the active player's current published checkpoint. Registration alone is
not authorization and does not advance time or alter gameplay state. The
optional origin packet is separately supplied by the trusted host, checked
against player, scope, revision and digest, and retained only as its digest
and policy. The model cannot supply origin metadata through a proposal.

The host records actual independent player approval against the proposal and
revision. The store refuses mismatches or new approvals on stale state.
When using the durable store, the gateway requires the saved approval even
if a caller supplies an approval object; a fresh trusted session may use the
already recorded decision. Legacy trusted host proposal stores are still
supported. The repository remains the only authority for committing game
actions. Approval records are not approvals of future revisions or forks.

At commit, the immutable command history records the complete canonical
accepted proposal, the policy classification of that intent, and optional
origin digest/policy alongside the existing outcome and checkpoint receipt.
The policy classification is not proof that an AI was invoked; origin records
the actual originating context when the host supplies it. Recorded receipts
and checkpoints allow deterministic recovery without re-prompting a model or
rerunning dice. The original complete model prompt and hidden chain of thought
are not stored. Existing command receipts remain compatible.

## Verification

Tests cover byte/fact limits including Unicode and oversized records, focused
context, prior dialogue and promises, hidden/future information isolation,
revision/actor/scope checks, provider bypass and single-call bounds, injected
proposal rejection, durable registration/approval across reopening, actual
committed origin provenance, idempotent retry, fork isolation, stale consent,
and v4 schema migration. Build, typecheck and 161 tests passed.
