# Phase II.3.5 — Causal event proposals and interruption policy

## Authority and scope

A world-event proposal is not a player intent. The trusted local world host may accept a strictly typed candidate through `CausalProposalCoordinator`, which is bound to a specific campaign and timeline. It is not available through player/model HTTP credentials or the read-only admin inspector. The host cannot submit arbitrary event types, invented causal text, event priorities, random probabilities, dates, consequences, or player actions through this proposal contract.

The initial supported template is a grounded **NPC route check**:

```json
{
  "proposalId": "check-ridge",
  "expectedRevision": 12,
  "proposal": {
    "kind": "route_check",
    "causeEventId": "event-42",
    "originId": "actual-origin-entity-id",
    "witnessId": "actual-npc-entity-id",
    "recipientId": "optional-recipient-entity-id"
  }
}
```

IDs and the revision must refer to the actual committed checkpoint, including a completed route-access event. The existing private admin history can be used by an authorized operator to identify evidence. The recipient is optional. To submit locally, with access to the private campaign database:

```sh
RPG_DB_PATH=/path/to/private/campaign.sqlite node --import tsx engine/service/causal-cli.ts campaign-id timeline-id '<proposal JSON>'
```

The host checks the exact revision and persists accepted proposals and their event ID in the same atomic checkpoint/ledger commit. Identical command retries return the original receipt; reusing a proposal ID with changed content is a conflict. Acceptance does not advance time, draw RNG, or execute the check.

## Causality and NPC resolution

- Route handlers record only genuine directed route transitions, including actual changes for both directions if applicable; no-op events are not evidence.
- The source must be completed, currently unsuperseded and no more than 24 in-world hours old, including the check's scheduled time. A same-state restoration after a later transition does not resurrect an old cause.
- The witness must be an active NPC physically at the route origin, not the player. The engine schedules one conditional check after 60 seconds, with no randomness or urgency. It rechecks the source and witness at execution. There is at most one attempt per witness and eight per cause, including attempts that were skipped or canceled.
- The engine derives the observation from route state. NPCs may handle the matter privately, or forward the report to another active human. Delivery takes 60 seconds if co-located, otherwise the open direct route's duration. If there is no such route, the NPC still records the observation privately. Recipient movement follows the established notice-delivery abstraction. The check never moves the NPC or forces a player action.
- No eligible or approved proposal means no new causal event. No quota requires a dramatic event every day. Existing NPC schedules, ecology and environmental events continue independently.

## Interruption policy

A causal report has three policy outcomes:
- **Background:** NPC recipient or private observation. No player notification or pause.
- **Informational:** report delivered to the player, but no current material commitment or action is affected; no pause. Reopening or superseded closure reports are also informational.
- **Decision:** an actual still-current closure affects the player's pending travel along that directed route or an accepted delivery or pending promise the player made to visit the destination from the origin. A separate acknowledgment event is scheduled only after delivery. It pauses a routine or ordinary action using the existing event engine. The player chooses how to proceed; acknowledgment never selects an action or resolves the commitment.

Old scripted emergency notices retain their explicit priority/acknowledgment behavior. Ordinary actions and routine receipts now include up to 32 newly learned personal reports in addition to their normal results; raw world events, source IDs and NPC-only reports are not included.

## Compatibility and limits

Legacy checkpoints load unchanged. Old route changes that predate explicit transition results are not treated as new causal evidence. The initial event family is deliberately restricted to route checks; new causal templates (ecology, institutions, combat, economic changes, etc.), automatic proposal generation and an authenticated world-host API can be added separately. The choice to trigger a pause is a conservative version-one policy and is not a general emergency severity system.

## Verification

Regression and integration tests cover pending/nonexistent/no-op causes, age and supersession, player impersonation, forged flags/text, duplicate witnesses, save/reload, NPC-only outcomes, quiet days, stale and unrelated player notices, a material commitment interruption and separate acknowledgment, transactional rollback, revision conflict, idempotence, and private causal metadata redaction.
