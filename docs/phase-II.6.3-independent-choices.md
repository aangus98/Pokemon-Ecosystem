# Phase II.6.3 — Independent choices

## Goal
**People have agendas they keep, can say no, and bargain.** They work toward their own goals and refuse requests, with or without a player prompting them.

## The module
`systems/agency.ts` adds the optional `agency` module (version 1, needs `psychology`). New worlds have it turned on. Campaigns that already exist keep the modules they had.

## Agendas
Commitments take up a person's time. There are four kinds:

| Source | Where it comes from |
| --- | --- |
| `obligation` | Authored: `world.agency.oblige(npc, { activity, locationId, start, durationSeconds })`. |
| `agreement` | A negotiation the person agreed to. |
| `pursuit` | A step of the person's own plan. |
| `duty` | Each daily session of an office they hold (II.6.2), treated as one hour. This is worked out from the office; it is not stored. |

When a commitment starts, the person goes to its place and stays for its length. While it runs, their daily routine and activity choices give way to it; a skipped event records why ("NPC is committed to: …"). If the person is unavailable when a commitment starts, the commitment is marked `missed`.

These calls read the agenda:
- `agenda(npc, from, to)` lists the commitments in that window.
- `engagedIn(npc)` gives the commitment running now.
- `nextFree(npc, from, seconds)` finds the first free waking slot (08:00–20:00) within a week.

## Negotiation
```ts
const n = world.agency.propose(npcId, requesterId, { description, serves, offends, advancesGoalIds, hindersGoalIds, premise, costs,
  locationId, start, durationSeconds, offer? });
world.agency.accept(n.id);  world.agency.counter(n.id, terms);  world.agency.withdraw(n.id);
```

A request is made face to face. The person asked answers at once. They weigh the request in character with `psychology.consider`, counting what is offered in return. They also check it against their agenda. There are four possible answers:
- **Refuse**, if their values, regard, beliefs or needs are against it. The reasons are kept.
- **Agree**, if they are persuaded and free. The time goes on their agenda.
- **Counter with another time**, if they are persuaded but busy. They name their next free time and say what they are busy with.
- **Counter with a price**, if they are unpersuaded but not opposed. They ask for help with their most important goal that the request does not already offer.

Some details of how a negotiation runs:
- A counter can also come with a new time.
- Accepting a counter binds the person who made it, unless that time has since been taken. In that case they answer again.
- **What the asker gives in return is a real promise** (`relationships.makePromise`), made by the asker to the person asked. The promise can be kept or missed, and psychology appraises it either way.
- After three requests in one negotiation, the person stops bargaining and refuses.
- The person remembers every agreement, counter and refusal as a dated `decision` memory, linked to the person who asked.

## Pursuits
```ts
world.agency.pursue(npcId, { id, goalId, steps: [
  { kind: "work", activity, locationId, durationSeconds, satisfies? },
  { kind: "ask", targetId, terms } ] });
```

The person works toward one of their own active goals, with no prompting:
- Each morning at 06:00, and straight after finishing a step, they fit the next step into that day's free waking hours. A step that fits nowhere waits for the next day.
- **Work** steps take the time, may meet a need, and are remembered.
- **Ask** steps take the person to the place to ask someone else in person. The other person answers in their own right, through the same negotiation.
  - The asker accepts another time readily.
  - The asker pays a price only if they would not refuse to.
  - A refusal, or a price too high, ends the plan as `failed`. The goal stays active; a refusal does not end what someone wants.
  - If the person to ask is not there, the attempt counts against the plan, and the plan fails after two attempts.
- When the last step is done, the plan is `achieved` and so is its goal.

The player is never asked on someone's behalf. A plan that needs the player's answer fails, so the player always answers for themselves.

## Saves
The snapshot key `agency` holds commitments, negotiations, pursuits and the next ID. Pending start and end events are ordinary world events. A restore checks every record. A reload partway through a plan ends the same way as an uninterrupted run.

## Not yet
- The player gateway has no request intent yet. What a free-text request serves or offends has to be judged by trusted code, so this waits on later work. Scenario code can already call `propose` on the player's behalf.
- Pursuits run at every simulation tier.

## Tests
`tests/agency.test.ts` covers:
- agreements and routines giving way to commitments;
- counteroffers of another time, around obligations and office hours;
- counteroffers of a price, and the reciprocal promise;
- refusal in character;
- the limit on bargaining rounds;
- NPC-to-NPC pursuits with an agreement and a refusal, with no player involved;
- reload mid-plan.
