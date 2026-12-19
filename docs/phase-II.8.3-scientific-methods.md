# Phase II.8.3 — Scientific methods

## Goal
**Good evidence matters more than sheer survey counts.** Studies have plans, sampling, raw data, controlled designs, competing hypotheses, confounds and revision.

## The module
`systems/science.ts` adds the optional `science` module (version 1), which depends on `education`. New worlds have it turned on. Campaigns that already exist keep the modules they had. The earlier `research` module (field reports, Phase 5) is unchanged.

## Plans
`plan` must come before any data. A plan sets out:
- the question and the measure;
- a control and a treatment group;
- observational or controlled design;
- random, systematic or convenience sampling;
- the target number of units per group (at least 3);
- a margin: the smallest difference that would matter;
- at least two competing hypotheses, each predicting `higher`, `lower` or `none` for the treatment compared with the control.

## Raw data
- **Who records.** Only the study team can record.
- **What a record holds.** The observer, the unit, the group, the value and its conditions. The observer and the time of day are always recorded.
- **No editing.** Records are never changed. `correct` adds a correction with a reason, and `rawData` shows the original value beside it.
- **Controlled studies.** `assign` places each unit in a group by a seeded, balanced draw. A record that puts a unit in a different group is refused.
- **Field counts.** `sampleCensus` counts a population from II.7.4. How many animals the observer sees depends on their field-observation proficiency from II.8.1, so a count is evidence, not the true number. The season and any storm are recorded as conditions.

## Analysis
`analyse` compares the two group means using a 95% Welch interval.

**Verdicts**
- **No meaningful difference:** the whole interval lies within ± the margin.
- **Difference:** the interval excludes zero.
- **Inconclusive:** anything else.
- **Insufficient data:** fewer than 3 units in a group.

**Hypotheses**

Hypotheses are about differences that matter.
- **Supported:** the interval settles the hypothesis.
- **Contradicted:** the interval rules out the hypothesis.
- **Not distinguished:** the interval does neither.

**Confounds**

A recorded condition is a confound when its levels are split unevenly between the groups (a gap of more than 50 points). If there is a confound, the difference cannot be attributed to the comparison, and no hypothesis is supported.

**Evidence grade**

The grade is strong, moderate, weak or none.
- **What raises it:** a controlled design, non-convenience sampling, and reaching the planned sample.
- **What lowers it:** a post-hoc change to the margin, and confounding (which caps the grade at weak).
- **What does not count:** the number of records alone. In the tests, a confounded convenience survey with 80 records is weak evidence, while a controlled study with 12 records is strong.

## Revision and conclusions
- **Revising.** `revise` (investigator only, with a reason) creates a new plan version. Every version is kept.
- **Changing the measure or groups.** The study starts afresh: earlier data are kept but not pooled.
- **Changes after data were seen.** These are disclosed. A hypothesis added late is exploratory and can at most be "suggested". A margin changed late is listed as a limitation and lowers the grade.
- **Concluding.** `conclude` records the analysis as a finding and closes the study, so an inconclusive study stays inconclusive. More data needs a new study.

## Tests
`tests/science.test.ts` covers the plan rules, the raw data and corrections, random assignment, a large confounded survey against a small controlled study, an inconclusive finding that stays inconclusive, disclosed revisions, skill-dependent field counts, determinism, and reloading.
