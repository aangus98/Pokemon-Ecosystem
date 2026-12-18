# Phase II.3.6 — Diagnostics, permissions and release gates

## Scope and authority
This phase closes the Phase II.3 P0 infrastructure work by introducing a **private, read-only-at-the-gameplay-level audit** of saved checkpoints and the committed timeline. It does not certify the full 29-decision product vision and does not implement a new game mechanic.

The diagnostic code is deliberately not registered with the model/player gateway. Only the operator with local database access may run it. The report includes revision numbers and bounded issue codes, never raw event payloads, NPC schedules, rolls, or checkpoint JSON. A report is not a replacement for the automated permission tests.

## Checks
- **Restore and integrity:** Validate the snapshot envelope, module configuration, reconstructed world, player identity, and entity timestamps.
- **Event/action chronology:** Flag events processed outside their valid window, impossible action durations, malformed pending actions and potentially overdue non-player events.
- **Committed replay:** Paginate committed revisions, compare every historical checkpoint with direct historical load, verify sequential revisions and non-decreasing simulation time, and detect changed world IDs.
- **Fail closed:** Missing heads, incomplete audits, replay drift and storage failures are blockers. A warning does not block readiness, but is preserved for investigation.
- **Security regressions:** Dedicated tests enforce separation between private NPC observations, player-safe knowledge views and authenticated admin inspection. The gateway's existing negative-permission and player-approval suites remain part of the CI gate.
- **Continuous integration:** A pull request to main runs `npm ci`, `npm run typecheck`, `npm run build` and `npm test`.

## Run the audit
From a private trusted terminal with a local campaign database:

```sh
RPG_DB_PATH=/path/to/private/campaign.sqlite node --import tsx engine/service/diagnose-cli.ts campaign-id timeline-id
```

The program outputs a private JSON report, exits nonzero on blockers and never advances simulation time. The repository constructor may perform schema initialization/migrations, so back up older databases and use a separately provisioned, current-schema working copy for an operational review. Never expose RPG_DB_PATH or the CLI to player/model credentials.

## Exit criteria
Phase II.3 is implementation-complete only after the PR passes CI and a representative live campaign has a ready diagnostic report. Test fixtures provide regression evidence; they are **not** proof that every imported legacy campaign is valid. This audit does not independently prove that every old action was authorized, nor does it prove total absence of knowledge leakage. Those requirements remain enforced by consent boundaries and targeted redaction tests. Flag unresolved findings instead of rewriting canonical history.

## Next phase
II.4 — world foundations, provenance rules, permanent region/geography hierarchy and unrestricted player-driven character creation.
