# Phase II.2.7 — Connected gameplay prototype

## Play locally

Requires Node.js 24. From the repository root, run once:

```sh
npm ci
npm run gateway:setup
npm run gateway:start
```

In a second terminal (same repository):

```sh
npm run gateway:play
```

If the demo already exists, skip setup. The gateway uses its existing SQLite
campaign; each successful command is saved transactionally. Quit and restart
the client or stop/restart the server to resume the same campaign. Never share
the private tokens file or expose the development port to the internet.

- `status` shows the character, date, location, wallet and personal records.
- `choices` lists contextual action candidates; `choose 3` or `3` selects one.
  The menu is revision-bound, and a candidate is not a guaranteed outcome.
- `history dialogue`, `history fieldwork`, and `knowledge` retrieve known records;
  `next` reads the next page when available.
- `context` builds the bounded player-visible reasoning packet.
- `propose {"kind":"wait","requestedSeconds":900}` submits a supported intent directly.
  All other supported intent shapes are defined in the gateway contracts.
- Every proposal displays the exact canonical intent before you type
  `APPROVE`. Anything else leaves the proposal unapproved.
- If a notice interrupts travel or waiting, use `choices` to acknowledge it,
  then choose resume or cancel.
- `recover <proposal ID>` retrieves a recorded proposal after reconnecting.
  An already approved proposal requires explicit `EXECUTE` to obtain the
  original result or complete the previously authorized command. The saved
  original revision and deterministic command ID prevent duplicate effects.
- `quit` exits without resetting the campaign.

The trusted terminal client reads only the model and player credentials from
a private local file (default `saves/runtime/gateway-demo/tokens.json`;
override with `RPG_TOKENS_FILE`). Use `RPG_GATEWAY_URL` to select a different
loopback port. No network other than localhost is permitted by this client.
The admin role is not used by the playable client.

## AI integration seam

`ModelGatewayClient` connects using only the model credential and provides
session, query, bounded assembly, proposal registration and execution.
`proposeWith` skips reasoning for ordinary engine-only intents and allows
one provider call for creative or interpretive requests. Provider callbacks
receive detached player-visible packets and focus hints, not credentials,
approval functions, engine internals or a raw checkpoint. Returned proposals
are parsed and checked for scope, revision and action kind. The independently
authenticated `PlayerApprovalClient` handles exact review and approval.
This is a provider adapter boundary, not a sandbox for arbitrary executable
third-party code. Treat model output as untrusted data. The HTTP proposal
registration does not attach trusted context-digest provenance.

## Acceptance scenario

The real loopback service and on-disk SQLite campaign test two independent
synthetic reasoners and separate player/model clients. They retrieve a prior
promise, record dialogue, approve and complete a paid delivery once, reject
an impossible destination without advancing state, preserve an interrupted
wait across a service restart, retrieve previously committed evidence and
resume the action. The second reasoner cannot see a private NPC observation
or execute a creative proposal without player approval. Replaying the
original delivery returns its receipt without awarding money again.

The local terminal UI is tested for explicit consent, decline, and durable
proposal recovery. The acceptance drivers are deterministic substitutes for
language models. No real model API, live ChatGPT connector, hosted MCP server
or deployed campaign is included or claimed tested. Choices for trail signs
and the offer are specific to the public Saltmarsh demo; arbitrary campaign
navigation and new-world generation require later work.
