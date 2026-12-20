# Phase II.8.5 — Knowledge sharing

## Goal
**A private finding does not instantly become public knowledge.** Results spread in plausible ways, through institutions and communication networks.

## The module
`systems/dissemination.ts` adds the optional `dissemination` module (version 1). It depends on `science` and `institutions` and uses social ties (II.6.4) when that module is present. New worlds have it turned on. Campaigns that already exist keep the modules they had.

For each person and subject, the module records what reached them: the version, its content, when it arrived, by which channel, and from whom. A subject is either a finding (`finding:<studyId>`) or a publication (`publication:<id>`).

## Channels

| Channel | Who learns | When |
| --- | --- | --- |
| Team | the study team, when a study is concluded | at once |
| In person (`share`) | someone in the same place | at once |
| Letter (`write`) | the recipient | three days later |
| Author | the authors, when a paper is published or changed | at once |
| Seminar | members of the publishing institution | from two days after the paper or its change |
| Journal (`subscribe`) | members of subscribing institutions | fourteen days after |
| Notice (`announce`) | anyone at the place where an author posted it | at the next daily round, as the version current when it was posted |
| Conversation | close ties (closeness 40+) in the same place | daily, with a chance equal to the closeness, one step a day |

**Findings are private.** Team members never pass a finding on as gossip. Only deliberate sharing moves it.

**Published papers spread gradually.** They are public, but they are not heard of everywhere at once.

## Corrections and outdated beliefs
- **A change is a new version.** When a paper is corrected or contested (II.8.4), the change reaches people through the same channels and no faster.
- **Old beliefs persist.** Anyone who heard an earlier version keeps it until the new version reaches them. `knows(person, subject)` reports whether what they hold is out of date.

## Queries
- `knows`: what a person holds about a subject.
- `audience`: everyone who knows, with the version each holds.
- `awareness(subject, place)`: the share of people present who know.
- `trace`: who told whom, back to the source.

## Determinism
- **Daily round.** `dissemination.day` is scheduled lazily at midnight.
- **Seeded draws.** Conversation draws are seeded by the world seed, the day, the subject and people's names, never entity IDs.
- **Source of truth.** Content always comes from the recorded finding or publication history, never from the person's memory of it.

## Phase II.8 exit gate
`tests/phase-ii8-exit.test.ts` follows the roadmap's example path:
- **Credentials and work:** an independent naturalist is refused a credential until every requirement is met, earns it with evidence, and is hired as a field assistant.
- **An inconclusive study:** it is published honestly, closed to more data, and still inconclusive after a replication.
- **A conclusive study:** two independent replications make it "well replicated", while its raw data and finding stay identical.
- **Reloading:** everything survives a reload.

## Tests
`tests/dissemination.test.ts` covers:
- private findings that move only by deliberate sharing, with provenance;
- the pace of seminars, journals, notices and conversation, and awareness in a place;
- a contested paper whose news travels by the same channels, while stale beliefs persist until updated;
- reloading.
