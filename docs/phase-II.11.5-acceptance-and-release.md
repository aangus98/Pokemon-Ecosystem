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
- **accepted:** every cited test passed in this run, the decision has no open
  gaps, and the owner has recorded a confirmation (who and when) that the
  evidence satisfies the register's full wording;
- **excepted:** a written exception names the decision, gives a reason, and
  records who approved it and when. An exception can settle gaps;
- **awaiting confirmation:** cited tests passed and no gaps are known, but the
  owner has not yet confirmed it;
- **partial:** cited tests passed, but known gaps remain;
- **failing:** a cited test failed or did not run. Evidence must be current.
  An exception never hides a failing test;
- **no evidence:** nothing is mapped yet.

**Release blockers:**
- any decision that is not accepted or excepted;
- any failing evidence;
- any open item of **critical** or **high** severity, unless the owner has
  deferred it.

Medium items, and items the owner deferred, are reported as notes and don't
block. A **deferral** is the owner's signed decision to ship without an open
item for now. It sets the item's status to `deferred` and needs a reason, an
approver and a date. It never marks the work as done.

**Ledger checks.** The ledger itself is validated strictly:
- decisions are numbered 001–029, in order, with every field present;
- titles must come from a named register source;
- evidence must name a test file under `tests/` and an exact test name;
- a confirmation or exception needs an approver and a date;
- a decision with gaps cannot be confirmed: it needs the work done or an
  exception;
- an item marked resolved needs test evidence;
- an item marked deferred needs a signed deferral, and only a deferred item
  may carry one.

## The decision map

**Source of the titles.** The titles and numbering come from the Product
Vision and Design Decision Register v1.0 (November 28, 2026), as reproduced in
the owner's crosswalk of December 20, 2026. The crosswalk summarizes each
decision and assesses Phases II.1–II.5 only. It says it is not a substitute
for the register's full normative wording.

**The mapping.** `acceptance/decision-evidence.json` maps every decision
across **all** phases. For each one it records:
- the crosswalk's coverage label, phases and pull requests, kept for
  traceability. A test pins the crosswalk's own tally of 8 substantial,
  10 partial, 1 pipeline-only and 10 later-phase;
- three to eight current tests as evidence, 129 in all, each checked to exist;
- known **gaps**.

**Review sheet.** `docs/decision-evidence-map.md` is the owner's review sheet,
generated from the ledger (`npm run acceptance -- --map`). A test keeps it in
sync.

**Since the crosswalk.** Many decisions the crosswalk marked "later phase" or
"partial" are now covered by later work:
- tiers and cognition (II.6) for 004, 007 and 017;
- biology, tactics and welfare (II.7) for 022, 023 and 026;
- education, careers and science (II.8) for 008 and 024;
- markets, organizations and governance (II.9) for 020 and 025;
- families, inheritance and adaptive time (II.10) for 006 and 013;
- social networks (II.6.4 and II.6.6) for 019.

**Known gaps (8 decisions, all partial; updated by the gap closure below and by the III.0 audit):**

| Decision | Gap |
| --- | --- |
| 001 Collaborative AI Game Master | No hosted AI provider exercised; all test reasoners are synthetic |
| 002 Hybrid World Generation | Nine-region connectivity not built; settlements unverified (II.4 debt) |
| 003 Grounded Reinterpretation of Pokémon Canon | No official claim verified yet (zero claims in the canon register) |
| 011 Platform-Independent Architecture | Loopback-only; no hosted deployment or remote client transport |
| 012 Emergent Storytelling with Controlled Narrative Intervention | Only route-change grounds; the owner's plan calls for broader causal events (III.5) |
| 014 Fully Customized Character Creation | Family, qualifications, property and history not in the creation request; policy limits can refuse owner choices (III.0) |
| 021 Hierarchical Geography and Spatial Simulation | Connectivity is illustrative, not a verified network (II.4 debt) |
| 027 Structured Legacy Campaign Import | The real six-document campaign is not imported or accepted |

The other 21 are **awaiting confirmation**: their evidence passes and no gap
is known, but this is a developer's assessment against summaries, not the
full wording. **Nothing is confirmed or excepted on the owner's behalf.**

**Open items:**

| Item | Phase | Severity | Status |
| --- | --- | --- | --- |
| Legacy campaign acceptance: Phase II.5 needs the six real legacy documents; nothing is invented in their place | II.5 | critical | open |
| Complete geographic hierarchy | II.4 | high | resolved, with test evidence |
| Regional connectivity | II.4 | high | needs review |
| Established-character creation | II.4 | high | resolved, with test evidence |
| Persistent businesses | II.4 | high | resolved, with test evidence |
| Flexible starting circumstances | II.4 | high | resolved, with test evidence |
| Geographic provenance | II.4 | medium | needs review |
| Organic local generation | II.4 | medium | resolved, with test evidence |

The current report reads "Release ready: no", with 0 accepted, 0 excepted,
21 awaiting confirmation, 8 partial, 0 failing and 0 with no evidence. Every
test in the suite passes.

**What would make it acceptable:**
1. The owner reviews `docs/decision-evidence-map.md` against the register and
   records a confirmation on each decision whose evidence satisfies it.
2. For each gap, either the work is done (with tests) or the owner approves an
   exception for this release.
3. The legacy documents are provided, or an exception is approved for
   Phase II.5.
4. Regional connectivity (the last high II.4 item) is verified against
   sources or explicitly deferred.

See [docs/phase-II.11.5-gap-closure.md](phase-II.11.5-gap-closure.md) for
the work that closed the other II.4 items and the decision 005 audit.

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
  - the ledger holds the 29 register titles in order and the crosswalk's
    tally;
  - every cited test exists, and the review sheet is in sync;
  - nothing is confirmed or excepted on the owner's behalf;
  - the current report is not ready, for exactly the stated reasons;
  - the evaluation rules, including that failing evidence blocks, gaps need
    work or an exception, and only a confirmation accepts;
  - the ledger validation refusals.
- `tests/phase-ii11-exit.test.ts` (1 test): the exit gate above.
- `tests/diagnostics.test.ts`: the cancelled-event regression.
- `npm test`: 434 pass, 0 fail. `tsc` is clean.
- `npm run acceptance` produced the report summarized above and exited 1, as
  it should.

The canon source register still holds zero claims.
