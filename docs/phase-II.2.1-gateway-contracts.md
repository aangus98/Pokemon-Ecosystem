# Phase II.2.1 — Typed AI gateway contracts

Baseline: Phase II.1 completion branch at `1c7f927ac7787f6b83e8cafdadd9fa257f494ea2`, PR #25. All 75 source blobs verified against the pinned tree. This milestone is stacked on that unmerged dependency; merge II.1 before this change.

## Trust boundary

The AI may request a player-scoped view or propose an intention. Only a trusted runtime can attest that the player actually approved a matching intention. Only engine code can determine feasibility, elapsed time, checks, random results or persistent effects. Public outcomes are produced by trusted adapters and published only after a successful commit; internal checkpoints and ledger payloads are not public result fields.

`engine/gateway/contracts.ts` defines API version 1 envelopes:

- query: status, known entity, knowledge or known history; no client-supplied access role, raw-world inspection or arbitrary character context.
- propose: campaign/timeline, expected revision, proposal ID and a typed intention.
- execute: campaign/timeline, matching proposal ID, expected revision, unique command ID. It cannot include a second action or approve its own proposal.
- TrustedPlayerContext and PlayerApproval: server-side identity, availability, revision and an exact approved intention. They must never be accepted from the AI request.
- GatewayValidation: rejected or approved_for_engine_validation. Approval alone does not establish feasibility.
- TrustedEngineAdapter: internal feasibility and resolution contracts. A resolved candidate includes checkpoint, associated provenance/history and a separate public outcome; the storage transaction is required before publication.
- GatewayQueryResult and GatewayExecutionResult: scoped public view/outcome or safe structured failure. No raw RNG, hidden event schedule, NPC state, full ledger, or unpublished checkpoint is returned by the public types.

Intent variants cover travel, wait, survey, companion care, accept/complete job, research submission, resume/cancel action and acknowledge event. Actor identity is taken from trusted context. The AI cannot specify travel duration, check arithmetic, DC, roll, payout, grade, effect, or success. Wait/survey requested duration is a player choice and still requires feasibility validation. Dialogue and creation proposals are intentionally deferred to II.2.4.

## Runtime contract checks

`parseGatewayRequest` validates version and exact JSON shapes, rejects unknown fields and invalid identifiers or numeric values, limits text and query page size, and emits generic safe error messages without echoing malformed data. `validateAuthorization` matches the execution envelope to the stored proposal, current scope and revision, available player, and exact server-held approval. It has no world or database mutation and performs no random draws. Approval matching is not authentication; the service layer must securely obtain the trusted context.

The intent shape does not guarantee a feasible action. An approved nonexistent destination still fails the simulation's actual route validation. The eventual trusted executor must reload the checkpoint, validate the proposal, derive engine arguments, resolve on detached state, atomically commit outcome/history, and only then return the projected public result. It must check existing command receipts before stale-revision rejection on retries, so a repeated already-committed request returns the original authoritative result. Those steps are II.2.3 and later, not implemented by these interfaces alone.

## Verification and decisions

- Build and typecheck passed; 137 tests passed (131 prior + 6 new).
- Tested all proposed intention variants, malformed and injected fields, versioning, queries refusing admin/raw context requests, exact approval, scope/actor/revision mismatch, and pure authorization with subsequent real engine rejection of an impossible trip.
- Chose a strict, versioned JSON contract and trusted approval boundary rather than allowing free-text execution, arbitrary raw engine ActionRequest fields or AI-authored outcomes.
- No changes to gameplay, storage schema or runtime dependencies.

Context retrieval/redaction, authenticated session binding, proposal persistence, execution adapters and automatic ledger capture are not implemented yet. The public types alone do not guarantee hidden-information redaction; the next milestone implements player-scoped projections. No live AI service or player-facing commands were enabled.

Next: II.2.2 — player-scoped context retrieval and separately authorized admin inspection.
