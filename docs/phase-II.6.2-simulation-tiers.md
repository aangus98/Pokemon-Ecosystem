# Phase II.6.2 — Simulation tiers

## Goal
Give each inhabitant the level of detail their situation calls for. **People with a job keep doing it while the player is away.** Detail can go up or down without anything being lost.

## The tiers
`systems/tiers.ts` adds the optional `tiers` module (version 1, needs `psychology`). New worlds have it turned on. A campaign that already exists keeps the modules it has.

Every human and Pokémon has a tier, and it is re-checked whenever something relevant happens:

| Situation | Tier | Reason logged |
| --- | --- | --- |
| The player | `ACTIVE` | `player` |
| In the same place as the player | `ACTIVE` | `proximity` |
| In the same town or area (a shared place that is not a region root) | `LOCAL` | `proximity` |
| In the same region | `REGIONAL` | `proximity` |
| Anywhere else | `GLOBAL` | `distance` |

A **responsibility's minimum tier** and a **pin** set floors: the person never gets less detail than these, wherever the player is.

Tiers are re-checked when an entity appears, moves or changes status, and when the player changes. They are never re-checked on a timer. This means the transition log is the same however finely time is stepped. Restoring a save writes nothing to the log.

Every change goes in the log as `{ entityId, from, to, at, reason }`, readable with `world.tiers.history(entityId?)`. A tier change does not count as an event in the world, so it leaves `updatedAt` alone.

## Nothing is lost
A tier controls how much detail a person gets. It does not decide what they are. Their memories, goals, beliefs, conversations, promises and relationships stay as they are in every tier. A person who is demoted and later promoted still remembers, word for word, what the player said to them earlier.

## Responsibilities
```ts
world.tiers.assign({ id, holderId, title, jurisdictionId, postId, minimumTier, workingTier, sessions: [secondsAfterMidnight] });
world.tiers.submitMatter({ id, responsibilityId, submittedBy, description, serves, offends, premise, costs });
```

Every day at each session time, the holder deals with the matters waiting for them. This happens only if all of the following are true:
- they are active;
- they are at their post;
- their detail is at least the `workingTier`.

If the holder does not have enough detail, the session returns `out_of_detail` and the matters stay untouched.

The holder considers each matter in character, using `world.psychology.consider`:
- **agree** approves the matter.
- **refuse** declines it.
- Anything else defers it to a later session. After two deferrals, the matter is declined rather than left waiting forever.

Each decision keeps its reasons. The holder also remembers every decision and every deferral as a dated `decision` memory, linked to the person who submitted the matter.

An official whose `minimumTier` is `LOCAL` or better keeps working with no contact from the player. For example, a regional supervisor reviews funding proposals from colleagues before the player ever visits.

## Pins
`world.tiers.pin(id, tier, reason)` keeps someone at or above a tier, for example a character the story needs tonight. `unpin(id)` removes the pin, and the tier is re-checked straight away.

## Saves
The snapshot key `tiers` holds responsibilities, matters, pins and the transition log. A restore checks every record and rejects malformed ones.

## Tests
`tests/tiers.test.ts` checks:
- detail following the player;
- an official working independently;
- work waiting while out of detail and resuming afterwards;
- memory surviving demotion and promotion;
- pins;
- save round trips;
- the same history regardless of stepping granularity.
