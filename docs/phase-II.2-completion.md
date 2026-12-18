# Phase II.2 — AI integration completion review

| Milestone | Evidence |
| --- | --- |
| II.2.1 Gateway contracts | Strict, versioned intents and authorization |
| II.2.2 Player context | Player-only facts, history and knowledge |
| II.2.3 Action execution | Engine-owned feasibility, outcomes, atomic commits, durable receipts |
| II.2.4 Dialogue and creation | Witnessed dialogue and bounded identities, with exact player approval |
| II.2.5 Context and reasoning | Bounded context, engine-only/creative/interpretive policy |
| II.2.6 Authenticated endpoints | Role-scoped local HTTP service, private credentials and request limits |
| II.2.7 Connected prototype | Local playable client and cross-session acceptance tests |

## Exit gate

The local integration prototype verifies the following through independent
clients, separate synthetic provider callbacks, and a persisted SQLite save:

- Retrieve a prior promise and dialogue on a fresh session.
- Execute a valid approved declared action once, including a delivery payout.
- Reject an impossible action with the checkpoint unchanged.
- Reopen the service and continue the interrupted campaign.
- Do not reveal NPC-only observations or allow an unapproved commitment.

The engine/client integration work is complete at prototype scope. Actual
live language-model or ChatGPT conversation-to-conversation validation is
**not yet demonstrated**. A provider must be configured and tested before
claiming the full external AI exit gate is satisfied. The previous MCP
availability evaluation is documented in II.2.6; access on the user's
actual account has not been established. Production hosting, authentication,
remote transport and operational security are also separate work.

See [II.2.7 play instructions](phase-II.2.7-cross-session-play.md).
