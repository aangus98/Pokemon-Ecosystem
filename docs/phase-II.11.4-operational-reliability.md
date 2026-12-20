# Phase II.11.4 — Operational reliability

Campaigns now survive changes to software and services. This milestone adds:
- backups, restore and restore drills;
- isolation between campaigns that share a database;
- module upgrades for running campaigns;
- AI providers that can be replaced or fail over;
- monitoring.

Each part has its own test in `tests/operations.test.ts`.

## Backups and restore

```sh
npm run backup -- create      # RPG_DB_PATH, optional RPG_BACKUP_DIR (default saves/backups/<time>)
npm run backup -- verify      # RPG_BACKUP_DIR
npm run backup -- drill       # RPG_BACKUP_DIR
npm run backup -- restore     # RPG_BACKUP_DIR, RPG_RESTORE_PATH (a new path)
```

**Create.** `create` takes a transactionally consistent copy with SQLite
`VACUUM INTO`, so it is safe while the gateway is running. A backup is a new
private directory (mode 0700, files 0600) holding:
- `campaign.sqlite`;
- `manifest.json`, which pins the copy's size and SHA-256, its persistence
  schema version, and every timeline's head revision and checkpoint digest;
- the **pending decisions**: proposals recorded against each head and not yet
  executed, with whether the player has approved them.

**No credentials.** A backup holds no credentials. Tokens and their digests
live in `auth.json` and `tokens.json`, never in the database, and a test
checks that no backup file contains either. Keep your credential-digest file
with your own records. Restoring a backup grants no access by itself.

**Verify.** `verify` changes nothing. It checks:
- the digest;
- SQLite's `integrity_check` and `foreign_key_check`;
- the schema version;
- every timeline head and pending decision against the manifest.

Tampering with the copy or editing the manifest is caught.

**Restore.**
- `restore` verifies first and **never replaces an existing database**.
- It writes the copy privately, flushes it to disk and links it into place in
  one step.
- Opening it applies any newer persistence migration this software supports,
  so a backup from older software restores into newer software.
- To use it, point `RPG_DB_PATH` at the restored file and start the gateway
  with your existing `auth.json`.

**Drill.** `drill` rehearses a restore without touching the live database or
the backup:
1. It restores into a scratch directory.
2. It loads every timeline head through the repository.
3. It replays the full history through the timeline diagnostics.
4. It confirms the same pending decisions are present.
5. It deletes the scratch copy.

Run it on a schedule; it exits non-zero on any problem.

### Exit-gate evidence: a restored backup resumes the same pending decision

The test:
1. A model proposes an action and the player approves it.
2. The operator takes a backup.
3. The original campaign then executes that action.
4. The backup is restored into a new database behind a fresh gateway with the
   same credential digests.
5. There the player sees the same status and the same approved proposal.
6. Executing it commits a checkpoint **byte-identical** to the original's.

The restored timeline passes diagnostics.

## Account isolation

Several campaigns can share one database and one credential file. A test runs
two campaigns side by side:
- The same proposal ID can be used in each independently, and one campaign's
  approval does not carry to the other.
- One campaign's model, player and admin credentials are refused (403) when a
  request names the other campaign.
- Each administrator's audit log and metrics show only their own campaign.
- One backup covers both, and the drill resumes each separately.

## Module upgrades

```sh
RPG_ENABLE=families,regions RPG_REASON="…" npm run modules:upgrade   # stop the gateway first
```

A campaign's module set is fixed in ordinary play (II.3.3). An operator can
now **add** optional modules to a running campaign:
- The planner refuses:
  - unknown modules;
  - required modules;
  - modules already enabled;
  - missing dependencies;
  - an upgrade without a reason.
- A new module starts with empty state, as in a new campaign, and nothing
  else in the world is rewritten.
- The upgraded checkpoint must load before anything is committed.
- The command takes a backup first, then commits one revision with a
  `module-upgrade` ledger record. The record has no actor and lists the
  modules before and after, the reason and the operator.
- A retry returns the original commit. A plan is bound to its revision.
- An ordinary commit still cannot change the module set.

Proposals made before the upgrade must be proposed again, as after any
commit.

**Not offered:**
- **Disabling** a module would discard its history.
- **Version changes** need a migration, and no module ships one yet: every
  built-in module is still version 1. A version change is refused until a
  module provides its own migration.

## Replacing AI providers

The campaign never records which provider proposed anything. A proposal is
checked by the gateway and approved by the player on its own merits.
`ProviderChain` (`engine/client/providers.ts`) makes providers replaceable at
run time:
- It tries providers in order, each with its own timeout.
- A provider that throws, times out or returns a proposal for the wrong
  campaign, revision or action counts as failed, and the request moves to the
  next.
- `replace()` swaps the list between turns and keeps health counters by name.
- `health()` reports calls, successes, failures, timeouts and the last outcome
  for each provider.

The test runs one campaign through two turns with two different providers.
The first turn fails over past a broken provider, a slow one and one that
returns a stale proposal. With every provider down, the request fails cleanly,
nothing changes, and routine actions still work because they never need a
model. Neither the proposals nor the checkpoints nor the ledger record any
provider name.

## Monitoring

**`GET /v1/health`** takes any valid credential. It answers
`{"status":"ok","database":"ok"}` when the gateway can read that credential's
campaign, and 503 otherwise. It reveals nothing else.

**`/v1/admin/metrics`** needs the `diagnose` permission. It reports:
- uptime;
- request totals: client errors, server errors, refused credentials, rate
  limiting and commits;
- the last commit time;
- the database size and the campaign's head revision;
- per-endpoint status counts with p50, p95 and maximum latency.

The gateway keeps counts and timings only, with no bodies, tokens, principals
or campaign content.

**Admin console.** A new Monitoring view shows the same data.

**Health probe.** `npm run ops:check` runs one probe for a scheduler. It
prints a line of counts and exits 1 when:
- the gateway cannot read its campaign;
- diagnostics are not clean;
- any server error has occurred since start.

## Verification

`tests/operations.test.ts` (6 tests):
1. **Backups:** consistent while the gateway runs, private, free of
   credentials, tamper-evident and never written over. The restore drill
   cleans up after itself.
2. **Exit gate:** a restored backup resumes the same approved decision and
   commits byte-identical state.
3. **Module upgrades:** refusals, a reviewed and audited commit, an idempotent
   retry, the plan bound to its revision, nothing else rewritten, and the
   upgraded campaign loads, runs and passes diagnostics.
4. **AI providers:** failover, replacement between turns, a clean failure
   with every provider down, and no provider identity stored.
5. **Account isolation:** two campaigns isolated across the gateway, audit,
   metrics and backups.
6. **Monitoring:** health for every role; metrics gated by permission,
   accurate and holding counts only.

`tests/admin-tools.test.ts` also checks the console's Monitoring route.

**Manual run.** Against a fresh demo:
- `backup create`, `verify`, `drill` and `restore` all succeeded.
- A second restore to the same path was refused.
- `ops:check` reported healthy and release-ready.
- `modules:upgrade` refused a missing database without creating it, and
  refused a module already enabled.
- In Chromium, the console's Monitoring view loaded with no script errors.

The canon source register still holds zero claims.
