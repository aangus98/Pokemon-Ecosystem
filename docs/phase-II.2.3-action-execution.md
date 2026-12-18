# Phase II.2.3 — Action adapters and transactional execution

## Authority and execution flow

1. A trusted host retrieves the stored proposal and supplies the player's approval and scoped player context.
2. The gateway parses the request and verifies proposal, approval, actor, campaign and timeline.
3. It checks for a durable receipt; an identical authorized retry returns the original public result even after a newer checkpoint or process restart.
4. A fresh command must match the current revision. The adapter restores a detached engine snapshot, verifies the active player and pending action, and derives engine requests from the approved intent.
5. The existing simulation determines time, checks, disruptions, world changes, job payouts, care and research outcomes. No model-specified roll, modifier, payout, elapsed time or state patch is accepted.
6. A single SQLite transaction publishes the new checkpoint, private command/event/action/roll/transaction history and the public outcome receipt. Failed storage does not expose an uncommitted outcome.
7. The player receives only the projected result. Further queries use the player context reader; raw history and snapshots stay internal.

The command ID is scoped to a timeline. The receipt fingerprint includes scope, player, proposal, original revision and canonical approved intent. A command ID reused for another execution is rejected. An identical authorized request racing with another request receives the original result rather than a second commit.

## Supported actions

- Route-based travel, wait, surveys and companion feeding/rest.
- Saltmarsh delivery acceptance, existing delivery completion and Saltmarsh research submission.
- Resume and cancel the player's persisted pending action.
- Acknowledge a due player-specific notice already delivered to that player.
- Saltmarsh blind survey uses the scenario's fixed 15-minute action and its existing permit rules.

Existing engine rules remain authoritative. A rejected intention is not a published command; a resolved interruption, cancellation, blocked action or failed check may be a legitimate committed outcome.

## Scope and limitations

This is a trusted local service, not a network endpoint or an authentication mechanism. Proposal storage and approval are supplied by the host through a trusted interface; this milestone does not provide durable proposal registration, user identity, or a conversational client. Retrying requires the original trusted approval and stored proposal. The adapter supports the current scenario's existing job and research methods rather than a generalized catalog. Other urgent event types are not acknowledged through this interface yet. No new dice or skill rules are introduced. Unknown top-level snapshot extensions are retained; arbitrary nested engine schema extensions are not guaranteed to round-trip. The existing engine controls scenario restoration.

The private transaction history captures player wallet changes; it is not a new global accounting subsystem. Player-facing results intentionally use conservative summaries, avoiding hidden event reasons, raw RNG and unrestricted ledger objects.

## Verification

Run `npm run build`, `npm run typecheck` and `npm test`. Integration tests cover real delivery and payout, durable retry after database reopening, conflicting approval/scope/revision, concurrent duplicate writes, care/survey/research, delivered interruptions and SQLite rollback with a failing command insert.
