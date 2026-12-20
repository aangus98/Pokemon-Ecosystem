# Phase II.11.3 — Admin tools

Administrators can now investigate a campaign and correct its canon without
leaking hidden data to the player. The admin tools are:
- **permissioned** per credential;
- **audited** request by request, in a log that cannot be changed;
- **separate** from player knowledge, with their own console, port, key and
  credential.

## Permissions

An administrator credential lists what it may do:

| Permission | Endpoints | Purpose |
| --- | --- | --- |
| `inspect` | `admin/checkpoint`, `admin/history`, `admin/places` | The raw checkpoint, ledger history and place lookup |
| `diagnose` | `admin/summary`, `admin/diagnostics` | World overview, timeline replay and world audit |
| `correct` | `admin/correction/preview`, `admin/correction/apply`, `admin/places` | Audited canon corrections |
| `audit` | `admin/audit` | The administrator audit log |

Credential digests carry them in `auth.json`:

```json
{"principal":{"campaignId":"…","timelineId":"…","principalId":"admin-ops","role":"admin","permissions":["diagnose","audit"]},"tokenDigest":"…"}
```

An administrator entry written before II.11.3 has no `permissions`. It keeps
exactly what it could do before, which is inspection only. `npm run
gateway:setup` gives the local operator's administrator all four. A shared
deployment should grant fewer, for example an auditor with `audit` alone.

Player and model credentials are refused at every admin endpoint, and an
administrator credential still cannot play (`query`, `propose`, `execute` and
the rest answer 403). The session endpoint reports an administrator's
permissions.

## Audit log

The gateway records every administrator request in the `admin_audit` table
beside the campaign. That includes requests refused for lacking a permission,
malformed requests and requests outside the administrator's timeline. Each
entry records:
- the time, the administrator and the operation;
- the outcome (`available`, `committed`, `forbidden`, `malformed`,
  `infeasible`, …) and the revision;
- a bounded detail: the identifiers and query shape, never record contents.

Database triggers refuse any update or deletion. `admin/audit` pages through
the log, oldest first.

## Investigating

- **`admin/summary`:** world name, revision, in-world date, snapshot size,
  player, enabled modules, entity counts by type and status, pending events by
  type, the next event and any pending action, plus every canon correction and
  who made it.
- **`admin/diagnostics`:** replays every committed revision through the
  Phase II.3.6 timeline diagnostics, audits the head world with the II.10.5
  world audit, and reports whether the campaign is release-ready. It is
  read-only.
- **`admin/history`** and **`admin/checkpoint`:** as before. The full snapshot
  includes hidden state, which is why it needs `inspect`.

None of these commit anything or touch a player projection. A test reads
every player view (status, choices, knowledge, history and all seven
dashboards) before and after a full investigation and finds them
byte-identical.

## Canon corrections by an administrator

A player may correct only a place they are at or can see (II.3.2). An
administrator may correct the recorded name of **any** active place or
habitat, through the same reviewed flow:

1. `admin/correction/preview` returns the before and after names, the impact
   and an approval digest bound to the administrator, the proposal and the
   revision.
2. `admin/correction/apply` commits only with that digest. A forged or
   player-issued digest is refused, and a retry returns the original receipt.

The canon registry records the correction with `role: "admin"` and the
administrator's principal. It is filed against the campaign's character,
whose timeline it changes, but the ledger entry has no actor, so it is not
recorded as the character's own act. The player sees the place's new name and
nothing else: not the audit, the reason or who made it. The demo expedition
still protects the names of its authored stops, so there an administrator
can correct only other places.

## Admin console

```sh
npm run admin:start
```

This starts a second loopback host, on port 8789 (`RPG_ADMIN_PORT`), using
only the administrator token from the private tokens file. It prints a launch
link with its own key. It shares the protections of the player client: the
launch key, the exact Host check, same-origin requests and a strict content
policy. II.11.1's host was split into a shared core (`loopback-host.ts`) for
this. The player client does not serve the console, and the player's key
opens nothing in it.

| View | Contents |
| --- | --- |
| Overview | Summary, checkpoint identity, entities, pending events, modules, corrections |
| Diagnostics | Release readiness, timeline findings, world-audit issues and counts |
| History | Ledger search by kind, topic and entity |
| Corrections | Find a place by name, preview, confirm and apply |
| Audit log | Every administrator request |

The console shows a checkpoint's revision, world ID, schema, size and SHA-256,
**never its raw contents**. A shared screen therefore does not spill hidden
state. The snapshot stays behind `admin/checkpoint` for deliberate inspection.

## Verification

`tests/admin-tools.test.ts` (4 tests):

1. Permissions per credential: a legacy admin can inspect only, an auditor
   can audit only, and player and model credentials are refused everywhere.
   Administrators cannot play. Every refusal, malformed request and scope
   mismatch is audited, and the log refuses updates and deletions.
2. Summary, places, diagnostics, history and the checkpoint all work, and the
   checkpoint does contain hidden state. Every player view is byte-identical
   before and after, and nothing is committed.
3. An administrator corrects a place the character cannot. A forged digest
   is refused, and a retry recovers the receipt. The canon registry validates
   with an `admin` record, the ledger entry has no actor, and the summary
   names the administrator. Player views show neither the reason, the
   administrator nor the old name. The audit log has the preview, the refused
   apply and the commit.
4. The console host has its own key, does not accept the player's key, is not
   served by the player client, returns only checkpoint metadata and runs a
   correction end to end.

A Chromium run of the console against the demo campaign loaded every view. A
correction of a protected demo stop was refused and shown as such, and the
audit log listed each request. There were no script errors.

The canon source register still holds zero claims.
