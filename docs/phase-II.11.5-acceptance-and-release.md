# Phase II.11.5 — Acceptance and release

This milestone adds the means to decide whether the platform meets its design
contract, and applies them honestly. **The release is not yet acceptable.**
The reasons are listed below, and `npm run acceptance` reports them.

## The acceptance check

```sh
npm run acceptance                      # optional: RPG_ACCEPTANCE_REPORT=report.md
```

1. It runs the whole test suite with a reporter that records each top-level
   test's file and outcome.
2. It matches those results against the evidence ledger in
   `acceptance/decision-evidence.json`.
3. It prints a Markdown report and exits non-zero unless the release is
   acceptable.

The rules (`engine/acceptance.ts`):

**For each of the 29 approved decisions,** the outcome is one of:
- **accepted:** the register's text confirms the cited tests cover it, and
  every cited test passed in this run;
- **excepted:** a written exception names the decision, gives a reason, and
  records who approved it and when;
- **unconfirmed:** cited tests passed, but without the register's text no one
  can confirm they cover the decision;
- **failing:** a cited test failed or did not run. Evidence must be current.
  An exception never hides a failing test;
- **no evidence:** nothing is mapped yet.

**Release blockers:**
- any decision that is not accepted or excepted;
- any failing evidence;
- any open item of **critical** or **high** severity.

Medium items are reported but don't block.

**Ledger checks.** The ledger itself is validated strictly:
- decisions are numbered 001–029, in order;
- a decision may have a title only when the register's text is available;
- evidence must name a test file under `tests/` and an exact test name;
- an exception needs an approver and a date;
- an item marked resolved needs test evidence.

## What the ledger holds today

**The register is missing.** The decision register
(`project:product-vision-and-design-decision-register-v1.0`) is approved, but
its text is not in this repository or in anything provided so far. The
roadmap gives only the count. So:
- **No decision title is filled in.** Writing them from memory would be
  inventing requirements.
- **Evidence is mapped only where a milestone document cites a decision by
  number:**
  - II.2.4 cites 001, 005, 010, 015, 017 and 018. It is mapped to its gateway
    dialogue, creation and approval tests.
  - II.4.1 cites 001–003. It is mapped to its source-register and canon
    provenance tests.
  - Those 8 decisions are **unconfirmed**, with passing tests. The other 21
    have **no evidence** mapped yet.
- **No exception is recorded.** Approving one is the product owner's call, not
  the developer's.

**Open items:**

| Item | Phase | Severity | Status |
| --- | --- | --- | --- |
| Legacy campaign acceptance: Phase II.5 needs the six real legacy documents; nothing is invented in their place | II.5 | critical | open |
| Complete geographic hierarchy | II.4 | high | needs review |
| Regional connectivity | II.4 | high | needs review |
| Established-character creation | II.4 | high | needs review |
| Persistent businesses | II.4 | high | needs review |
| Flexible starting circumstances | II.4 | high | needs review |
| Geographic provenance | II.4 | medium | needs review |
| Organic local generation | II.4 | medium | needs review |

The II.4 items are the roadmap's recorded acceptance debt. Later phases built
related systems, such as property, organizations and regions, but no test
demonstrates each item as the roadmap states it. So they stay under review
rather than being marked resolved.

The current report reads "Release ready: no", with 0 accepted, 0 excepted,
8 unconfirmed, 0 failing and 21 with no evidence. Its blockers are the 29
unsettled decisions, the critical II.5 item and the five high II.4 items.
Every test in the suite passes.

**What would make it acceptable:**
1. Provide the decision register. Then each decision gets its title, the
   mappings are confirmed or corrected, and tests are written for any
   decision without evidence.
2. Have the product owner approve exceptions for decisions deliberately left
   out of this release.
3. Provide the legacy documents, or approve an exception for Phase II.5.
4. Demonstrate or explicitly defer each high II.4 item.

## Phase II.11 exit gate

`tests/phase-ii11-exit.test.ts` runs one campaign behind the real HTTP gateway
through every client and two AI providers:
1. **Browser client** (II.11.1 host routes): accepts the delivery job with a
   digest-bound decision.
2. **Terminal client:** travels, with the typed `APPROVE`.
3. **Two AI providers**, one turn each, through `ProviderChain`. Each proposes
   a new local person, the player approves, and the engine commits.
4. **Browser client:** records the delivery decision, which the player has not
   yet approved.
5. **The operator backs up.** The original campaign then takes the decision.
6. **Restore** to a new database behind a fresh gateway:
   - status matches the moment of backup;
   - the same decision is still awaiting the player;
   - the terminal client recovers it with `recover` and approves it;
   - the commit is **byte-identical** to the original's revision 5;
   - the timeline passes full diagnostics.

**The gate found a real bug, now fixed.** Completing the delivery early
cancels its scheduled expiry event. The timeline diagnostics wrongly flagged
that cancellation as "an event occurred before its due time". A cancelled
event is recorded when it is cancelled, which may be before it falls due, so
the check now applies only to events that ran. A regression test in
`tests/diagnostics.test.ts` covers both cases: a cancellation before the due
time passes, and one after the checkpoint is still flagged.

Gate status:
- **Same campaign across clients and AI providers:** demonstrated.
- **Restored backup resumes the same pending decision:** demonstrated, here
  and in II.11.4.
- **All 29 decisions have test evidence or approved exceptions:** **not met**,
  for the reasons above.

## Verification

- `tests/acceptance.test.ts` (4 tests):
  - the ledger covers 29 decisions;
  - no title is guessed and no exception is self-approved;
  - every cited document really cites the decision and every cited test
    exists;
  - the current report is not ready, for exactly the stated reasons;
  - the evaluation rules, including that failing or missing evidence blocks
    and that exceptions cannot mask failures;
  - the ledger validation refusals.
- `tests/phase-ii11-exit.test.ts` (1 test): the exit gate above.
- `tests/diagnostics.test.ts`: the cancelled-event regression.
- `npm test`: 434 pass, 0 fail. `tsc` is clean.
- `npm run acceptance` produced the report summarized above and exited 1, as
  it should.

The canon source register still holds zero claims.
