# Phase II.8.4 — Scientific institutions

## Goal
**Research gains institutional and social consequences.** This phase adds teams, funding, ethics review, publishing, peer review, replication and disputes.

## The module
`systems/institutions.ts` adds the optional `institutions` module (version 1). It depends on `science`, `education` and `economy`. New worlds have it turned on. Campaigns that already exist keep the modules they had.

## Institutions and ethics
- **Institutions.** `register` sets up an institution with a director, a payer (the wallet its money comes from), members, an ethics board and editors. `join` admits members, and only the director can do it.
- **Placing a study.** `affiliate` places a study with an institution. Only the investigator can do it, and they must be a member. They declare whether the study involves Pokémon, whether it is invasive, how much it disturbs the animals, and what welfare measures it takes.
- **Ethics approval.** A study that involves Pokémon must be approved before any data are collected. Until then, `science.record` refuses with "Ethics approval is needed before collecting data."
- **Who reviews.** The reviewer must sit on the ethics board and must not be on the study team.
- **Rules.** Invasive work without welfare measures is rejected. High disturbance is approved with conditions. A rejected study can be amended and resubmitted.

## Funding
- **Calls.** The director opens a call with a budget and a closing date, then decides it once it has closed.
- **Scoring.** Each proposal scores for:
  - its design (controlled 2, observational 1);
  - sampling other than convenience (+1);
  - the Qualified Researcher credential (+1);
  - the applicant's standing (+1 for every 2 points, up to 3).
- **Awards.** Proposals are funded in order of score, and only while both the budget and the payer's actual funds last. The money moves from the payer to the applicant. A study still waiting for ethics approval is ineligible.

## Publishing and peer review
- **Submitting.** Only a concluded study can be submitted. The authors must be the study team, including the investigator. A manuscript states a claim for each hypothesis and lists the limitations it acknowledges.
- **Reviewers.** An editor assigns at least two reviewers. Each must be independent of the study and of the editor, and either hold Qualified Researcher or have research design at 60 or above.
- **What reviewers check.** A reviewer compares the manuscript with the recorded finding. An overclaim means claiming a status at least as strong as the finding's but different from it. An overclaim leads to major revision, and an unacknowledged limitation to minor revision. Each problem is caught with probability 0.5 + 0.5 × research design / 100, seeded, so less skilled reviewers sometimes miss things.
- **Decision.** The editor accepts the manuscript only when every reviewer recommends acceptance. Otherwise the authors revise and resubmit for another round.

## Replication and confidence
- **Registering.** `registerReplication` links a later study to the original. The later study must use the same measure and groups, and it is marked independent if its team shares no one with the original's.
- **Weighting.** `confidence` weighs concluded replications. A consistent one counts +1 and an inconsistent one −1. A replication that is not independent counts half. An inconclusive one counts 0.
- **Levels.**
  - inconclusive: the original was inconclusive (it stays so);
  - single study: no replications yet, or support worth less than 1;
  - replicated: support of at least 1;
  - well replicated: support of at least 2;
  - contested: both consistent and inconsistent results;
  - failed to replicate: more evidence against than for.
- **Nothing is rewritten.** The original raw data and finding never change. Only the confidence in them does.

## Disputes
- **Raising one.** Anyone may dispute a publication on grounds of overclaim, confound or replication. An editor who is not an author resolves it against the record.
- **Upheld overclaim or confound.** The publication is corrected to the recorded finding, and the original claims stay in its history.
- **Upheld replication dispute.** The publication is marked contested.

## Standing
`standing` is calculated as follows:

| Source | Points |
| --- | --- |
| Each publication | +2 (−1 if it was corrected) |
| Each review | +0.5 |
| Each concluded replication you led | +1 |
| Each funded grant | +1 |
| Each upheld dispute you raised | +1 |

`institutionStanding` sums the standing of the institution's members. Standing feeds into later funding decisions.

## Tests
`tests/institutions.test.ts` covers:
- the ethics gate;
- funding order, ineligibility and real payments;
- peer review catching an overclaim, then revision and publication;
- an overclaim that slips past less skilled reviewers and is later corrected by dispute;
- confidence through replication, with the observations unchanged;
- a failed replication that leaves a publication contested;
- an inconclusive original that stays inconclusive;
- reloading.
