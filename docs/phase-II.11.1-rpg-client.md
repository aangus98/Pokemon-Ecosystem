# Phase II.11.1 — RPG client

Players get a graphical application. It is a browser interface served from
this computer, built on the same gateway contracts as the terminal client.
It holds no game rules. The engine still decides every choice, check, cost
and outcome. The client shows what the gateway returns and sends back only
what the player chose.

## Play

Requires Node.js 24. Set up and start the gateway as in Phase II.2.7:

```sh
npm ci
npm run gateway:setup
npm run gateway:start
```

In a second terminal:

```sh
npm run client:start
```

The command prints a link such as `http://127.0.0.1:8788/#key=…`. Open it in
a browser on the same computer. The link carries a private launch key that
is new each time the client starts, so do not share it. Stop the client with
Ctrl+C. The campaign is saved by the gateway after every committed action,
so you can stop and restart either program and resume.

| Setting | Default | Purpose |
| --- | --- | --- |
| `RPG_TOKENS_FILE` | `saves/runtime/gateway-demo/tokens.json` | Private model and player tokens |
| `RPG_GATEWAY_URL` | `http://127.0.0.1:8787` | Loopback gateway address |
| `RPG_CLIENT_PORT` | `8788` | Port of the graphical client |

## What the interface shows

- **Status:** your character, the in-world date, location, wallet, inventory,
  companions and agreements, exactly as the gateway's `status` view returns
  them. A "details" link opens the visible record of the entity a fact is about.
- **What will you do?** The engine's current choices for this revision.
  Choosing one registers a proposal; it does not act.
- **Review:** a dialog shows the exact canonical intent and the revision it
  applies to. Only "Approve and act" approves and executes it. If the campaign
  has moved on, the proposal is marked stale and cannot be approved.
- **Journal:** the results of this session's actions, newest first, with any
  decision the world is waiting on.
- **History and Knowledge:** the player's known records, by topic, with
  paging.
- **Advanced:** declare any supported intent as JSON, recover a proposal by
  ID, and preview then apply an audited name correction.

If the page is reloaded while a proposal is under review, the review comes
back. A proposal that was already approved can be completed again safely:
it returns the original result rather than acting twice.

## Design

```
browser ──(same-origin JSON, launch key)──▶ client host ──(gateway clients, bearer tokens)──▶ gateway ──▶ engine + SQLite
```

- `engine/client/web/` holds the static page, stylesheet and script. They
  contain no campaign data, and the script inserts all text with
  `textContent`, never as HTML.
- `engine/client/web-host.ts` is a small loopback server. It holds the model
  and player gateway clients, so **the browser never sees a gateway
  credential**. It forwards only these typed requests:

  | Route | Gateway use |
  | --- | --- |
  | `GET /app/session` | both sessions; checks they name one campaign and character |
  | `POST /app/view` | model `query` (status, choices, entity, knowledge, history) |
  | `POST /app/propose` | intent parsed by the gateway's own validator, then model `register` and player `review` |
  | `POST /app/review` | player `review`, plus a digest of what is shown |
  | `POST /app/decide` | re-review, digest check, player `approve` if needed, model `execute` |
  | `POST /app/correction/preview`, `/apply` | player correction preview and apply |

- **Consent is bound to what was shown.** The review returns a SHA-256 digest
  of the proposal ID, revision and exact intent. `decide` approves only if the
  browser sends back that digest, so a proposal that changed after review
  approves nothing.
- **Browser protections.** Every API request needs the per-launch key in an
  `X-Client-Key` header. The host also requires the exact `127.0.0.1:<port>`
  Host header, which defeats DNS rebinding. It refuses other origins and any
  cross-site Fetch Metadata, and the API accepts only same-origin requests.
  Responses carry a strict Content Security Policy (`default-src 'none'`,
  scripts and connections only from the page itself, no framing), plus
  `no-referrer` and `no-store`. Bodies are JSON only and limited to 16 KB.
- **No duplicated rules.** Feasibility, costs, durations, outcomes and
  visibility all stay in the gateway and engine. Any intent the browser sends
  is parsed by the same validator the gateway uses before registration.

The terminal client (`npm run gateway:play`) and the graphical client can be
used on one campaign at the same time. Each sees the other's committed actions
and can recover the other's proposals. A proposal goes stale if the other
client commits first.

## Verification

`tests/web-client.test.ts`:

1. The static assets are served with the strict policy, contain no inline
   script, no HTML injection APIs, no engine imports and no campaign data.
2. The host refuses a missing or wrong key, other Host names, foreign origins
   and cross-site requests. It also refuses wrong media types, oversized
   bodies, unknown views and unsupported intents, and never returns a token.
3. The graphical and terminal clients play one campaign. A wrong digest
   approves nothing. Approval commits once, and repeating it recovers the
   original receipt. The terminal sees the browser's revision. A proposal
   recorded by the terminal is finished in the browser. A browser proposal goes
   stale when the terminal commits first. History and an audited correction
   both work through the host.

A Chromium run against a demo campaign checked that the page loads, a choice
opens the review, approval commits, and a reload during review brings the
proposal back. It produced no console errors.

The static files are read from `engine/client/web/` next to the source, so
start the client with `npm run client:start` (tsx), as with the other local
tools. The canon source register still holds zero claims.
