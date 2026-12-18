# Phase II.6.6 — Social continuity

## Goal
**An NPC keeps their social history after changing tiers.** Their identity, dialogue, memories and relationships stay the same whatever level of simulation detail they are at, and the engine checks this rather than assuming it.

## The module
`systems/continuity.ts` adds the optional `continuity` module (version 1, needs `tiers`). New worlds have it turned on. Campaigns that already exist keep the modules they had.

## Fingerprints at every tier change
`TierSystem.onTransition(listener)` reports each batch of promotions and demotions. At every change, continuity records a fingerprint of the person:

| Part | Recorded |
| --- | --- |
| Memories | how many they had formed, and a digest of each one's creation number and source (read without perceiving, so taking a fingerprint has no side effects) |
| Ties | who they had ties to (II.6.4) |
| Commitments | their commitments (II.6.3) |
| Impressions | for Pokémon, how many they held (II.6.5) |

`world.continuity.verify(entityId?)` checks every fingerprint against the person now and reports any breach:
- memories lost or altered;
- a tie missing;
- a commitment vanished;
- Pokémon impressions shrunk, unless they are at capacity.

A breach is reported and never silently repaired. An entity that has left the world is skipped, because its history stays in the records.

## Picking someone up again
- `recap(entityId)` gives the spans the person spent below local detail and the memories they formed during them. A promoted person can then be picked up where the world left them.
- `lastConversation(npc, other)` gives the person's own verbatim memory of the last conversation between the two, and how long ago it took place.

## Coarse detail for distant talk
Gossip (II.6.4) now follows simulation detail. A pair in which either person is at `GLOBAL` detail talks once a day, in the last waking hour (19:00), instead of every hour. News still moves among people far from the player, only more coarsely. When the listener is promoted, their memory of it and its provenance are intact.

## Phase II.6 exit gate
`tests/phase-ii6-exit.test.ts` checks the whole gate in one synthetic world:

| Gate item | How the test shows it |
| --- | --- |
| Greetings do not award trust | After "Good morning, Professor!" Elm's regard for the player is still 0. |
| An official remains high-tier without player contact | With the player in another region, the supervisor stays at `LOCAL` detail with no transitions. They approve a funding proposal, decline a permit application that would jump the queue, and hold an agreed meeting with a colleague. |
| Two NPCs learn different accounts and respond differently | Elm saw the red tide notice and the barista believes it is a film shoot. Asked to help warn swimmers about the red tide, Elm agrees and the barista refuses, citing their own belief. |
| A promoted NPC remembers prior dialogue | When the player returns, Elm is promoted. Elm recalls the morning's exact words, and the recap shows what Elm saw meanwhile. `verify()` is clean, and all of this survives a reload. |

## Tests
`tests/continuity.test.ts` covers:
- fingerprints, and verification catching a save that lost memories and ties;
- coarse once-a-day gossip in another region;
- the recap and provenance after promotion.
