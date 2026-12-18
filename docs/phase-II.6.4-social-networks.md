# Phase II.6.4 — Social networks

## Goal
**Different inhabitants know and believe different things**, because of whom they know and what reaches them.

## The module
`systems/social.ts` adds the optional `social` module (version 1, needs `psychology`). New worlds have it turned on. Campaigns that already exist keep the modules they had.

## Directional ties
`world.social.tie(from, to, { kind, closeness })` records how one person sees another. A tie's kind is `family`, `friend`, `colleague`, `acquaintance` or `rival`, and its closeness runs from 0 to 100. Each side is set separately: Elm can count the lifeguard as a close friend while the lifeguard counts Elm as an acquaintance.

Some calls for reading ties:
- `network(from)` lists a person's ties, closest first.
- `view(from, to)` returns the tie together with the regard that `from`'s own memories give (II.6.1).

A tie is not regard. Liking still comes only from remembered deeds.

## Rumors
`world.social.newsworthy(topic, until?)` makes a topic the talk of the town. Every hour during waking hours (08:00–20:00), people who are together pass on what they believe about it:
- **Who they tell.** They tell people they have a tie to that is close enough. The bar is closeness `60 − extraversion / 2`, so talkative people tell acquaintances and reserved people tell only those close to them. Rivals are never told.
- **What they tell.** They pass on their own held account, so stories diverge along different paths. Principled people pass on only what they believe at `30 + integrity / 3` or more.
- **Not to their face.** Nobody repeats a story about someone's deed to that person.
- **Once only.** Nobody repeats the same account to the same person.
- **One hour at a time.** Everyone speaks from what they believed at the start of the hour, so a story moves at most one step per hour.

Since II.6.6, a pair in which either person is at `GLOBAL` detail talks once a day, in the last waking hour, instead of hourly.

A telling is a knowledge report (`knowledge.relay`, face to face, arriving a minute later). It records its source and its **hops**, the number of tellings since the first account. A listener's confidence starts at 60, is adjusted by their regard for the teller, and **drops by 10 for each extra telling**.

## Deeds, hearsay and reputation
A claim can name a deed: `{ agentId, value, effect }`. How much the deed counts toward the listener's regard for its doer depends on how they learned it:

| How it was learned | Weight |
| --- | --- |
| Seen firsthand (an observation) | 100% |
| Shown as evidence | 80% |
| Heard | half the confidence placed in the report, so at most about 43% |

The teller is not blamed for the news. Nobody's regard changes on hearing of their own deeds.

`world.social.reputation(subject, scopeId, facet?)` gives what the people currently in a place think of someone:
- the number of members;
- the number who are aware of the subject at all;
- the mean regard among those who are aware, with its band.

The `facet` option restricts this to memories that appraise one value, such as honesty. A rumor that spreads through Sandgem changes the subject's reputation in Sandgem, not in Jubilife.

## Differing accounts and provenance
`world.social.accounts(npc, topic)` lists every account the person has met on a topic, with its confidence and whether they hold it. Each account comes with its chain of sources, nearest first. A chain step is one of:
- `told` (by whom);
- `witnessed` (by whom, and where);
- `shown` (evidence, and by whom);
- `prior` (someone's belief from before the simulation);
- `authored`.

For example: *told by Fisher, told by Lifeguard, witnessed by Lifeguard at the beach*.

## Evidence
- `createEvidence({ id, kind, description, claim, holderId })` creates a document, photo, specimen or recording that carries a claim, which may include a deed.
- `present(id, viewer)` has the holder show it to someone with them. The viewer forms an `evidence` memory at confidence 85, more than any telling (at most 85) and less than seeing it themselves (90).
- `handOver(id, to)` passes it to someone with them.

A holder shows matching evidence when the topic comes up in conversation, instead of telling. Each person is shown a piece of evidence only once.

## Supporting changes
- `knowledge`:
  - claims may carry a `deed`;
  - reports passed on in conversation carry `hops`;
  - adds `relay(...)`.

  Existing reports and notices are unchanged.
- `psychology`:
  - an appraisal may carry a `weight` (percent);
  - adds the memory kind `evidence` and `recordEvidence(...)`;
  - told confidence takes hops into account;
  - observed and told deeds are appraised.

## Saves
The snapshot key `social` holds ties, newsworthy topics, evidence and the log of tellings. Every record is checked on restore. A reload, or stepping time differently, gives the same history.

## Tests
`tests/social.test.ts` covers:
- directional ties;
- a rumor spreading along ties into differing beliefs, with provenance;
- talkative, reserved and principled tellers, and quiet nights;
- hearsay shaping reputation in one place and not another;
- evidence outranking a prior belief, being handed on and being shown in gossip;
- reload and stepping determinism.
