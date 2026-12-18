# Phase II.2.6 — Authenticated service endpoints

The local service exposes the existing gateway over versioned HTTP JSON. It
does not reproduce game mechanics or permit a model to create consent.
No external server, OAuth deployment or live ChatGPT plugin is enabled.

## Run an isolated new demo

From the repository root:

```sh
npm install
npm run gateway:setup
npm run gateway:start
```

Setup creates a new Saltmarsh campaign in the ignored
`saves/runtime/gateway-demo/` directory. It refuses to overwrite any existing
directory. The resulting `campaign.sqlite` and `auth.json` are private local
files. `tokens.json` contains three different random bearer credentials and
must remain private; never paste its contents into a conversation or commit
it. Only the model credential belongs in a model-facing transport, and even
that should be held by the trusted integration client rather than by the model
itself. The independent player credential belongs to the player's client;
the administrator credential belongs only to the operator.

The server binds to **127.0.0.1** (default port 8787). To run against an existing
private campaign database, set `RPG_DB_PATH`, `RPG_AUTH_FILE` and optionally
`RPG_PORT`; the auth file contains a JSON array of objects with `principal`
and hexadecimal SHA-256 `tokenDigest`, not raw tokens. Each principal binds a
role, principalId, campaignId and timelineId; player/model principals also
bind the active playerId. The initial local setup is a demonstration, not a
migration or replacement of a real campaign.

## Version 1 API

Every request requires `Authorization: Bearer <credential>`. The server
creates trusted context from the credential's fixed principal and the latest
published checkpoint, not from caller-supplied player IDs, claims, role or
approval. Bodies are strict UTF-8 JSON objects with `version: 1`, matching
`kind`, campaignId and timelineId (except GET session). No browser cross-origin
requests or cookie authentication are enabled.

| Method / endpoint | Role | Purpose |
|---|---|---|
| GET /v1/session | Model, player, admin | Bound role and scope; player/model also receive current player ID and revision |
| POST /v1/query | Model, player | Existing player-visible queries |
| POST /v1/assemble | Model, player | Bounded context assembly |
| POST /v1/propose | Model, player | Register an immutable proposal without approval |
| POST /v1/review | Player | Retrieve exact proposal and whether approval was recorded |
| POST /v1/approve | Player | Submit the exact approved intent and original revision |
| POST /v1/execute | Model, player | Execute only an independently approved proposal |
| POST /v1/admin/checkpoint | Admin | Authorized snapshot inspection |
| POST /v1/admin/history | Admin | Authorized history query |

The body kind for admin inspection is `admin_checkpoint` or `admin_history`.
Checkpoint accepts optional revision; history accepts a nested query with
existing filters/pagination. Authorized fork history may include ancestors
only through their immutable fork points. Admin credentials cannot play the
campaign, and the player/model credentials cannot use the admin endpoints.
The model may not use review or approval endpoints. Current player's identity
is verified in the checkpoint and proposal lookup is scoped to that player.

An approval's body is deliberately the same as the corresponding proposal
except for its kind. Client consent must be genuine: the player client should
display the exact registered proposal before sending the independently
approved intent. The server derives the actor from the player credential.
Registering a proposal or making an execute request cannot create approval.

Example workflow: retrieve session, propose a wait at revision 0, review and
approve from the independent player client, execute with the model credential.
Repeat the same command ID and original proposal/revision to retrieve the
durable receipt rather than advance time again. Query session after any
committed command to get its current revision.

All responses use `{version:1, requestId, result}`. A valid optional
`X-Request-Id` (1–80 ASCII letters/digits/underscore/hyphen) is echoed;
otherwise the server creates a UUID. Successful responses are HTTP 200,
including already-recorded or already-committed results. Malformed input,
missing credentials, forbidden scope/role, stale state or missing approval,
unsupported/infeasible actions, storage errors and rate limits map to
structured 4xx/5xx responses without raw exceptions or SQL. The transport
also enforces JSON content type, a 64 KiB request body cap (including
chunked uploads), no compression, bounded headers and request timeouts,
no-store responses and an in-memory per-principal quota of 120 requests per
60 seconds by default.

## ChatGPT / MCP evaluation

An HTTP JSON API is not an MCP server. A later adapter can map player-safe
query, assemble, propose and execute tools onto these endpoints; review and
approval must remain separately controlled by the player, and admin inspection
must never be exposed as model tools. A tool confirmation alone does not
replace the explicit player-approval boundary.

OpenAI's current documentation for connecting custom MCP servers describes a
public HTTPS MCP endpoint or Secure MCP Tunnel and account/workspace controls.
Its Help Center availability section lists full custom MCP support for
Business and Enterprise/Edu customers on ChatGPT web. Direct custom connector
availability for a personal Plus account is not established by this source.
An external client using the OpenAI API (separately billed/configured) or a
local client is an alternative; neither is deployed by this milestone.
For II.2.7, first verify capability in the actual account and preserve the
provider-independent transport regardless of which connector is available.

Sources:
- https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt
- https://developers.openai.com/plugins/deploy/connect-chatgpt
- https://developers.openai.com/api/docs/guides/tools-connectors-mcp

## Limits and verification

The local bearer credentials are randomly generated and digest-matched; this
is not OAuth, a full user-account system, or production security review.
Credential changes require restarting the server with a new config. The quota
is process-local, not a distributed rate limiter. TLS, secure hosting,
short-lived/revocable user sessions, secret rotation, operational audit,
distributed quotas and abuse monitoring must be addressed before remote
deployment. No arbitrary world setup, admin writes, external reasoning
provider, public network or browser UI is exposed.

Tests use real loopback HTTP requests and check role separation, cross-campaign
denial, exact approval, stale requests, durable idempotency after reopen,
request IDs, malformed/oversized/chunked bodies, invalid UTF-8, credential
rejection, rate limiting, safe admin inspection and non-overwriting private
local setup. Existing gameplay and persistence tests continue to pass.
