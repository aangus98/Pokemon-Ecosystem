# Phase II.10.4 — Adaptive time

Roadmap: *Minute, day, month, year and event-driven advancement; no advancement during real-world inactivity.* Consequence: *long skips remain efficient and faithful.*

No canon claims are added. The tests use synthetic places.

## Advancing

`new SimulationCoordinator(world).advance(request)` advances idle time in one of three ways:

| Request | Stops at |
|---|---|
| `{ kind: "span", unit, count? }` | `count` (1–1,000) minutes, hours, days, weeks, months or years from now |
| `{ kind: "until", date }` | an ISO date in the future |
| `{ kind: "next-event", within?, types? }` | just after the next notable event, or at the end of `within` (default one year) |

- **Calendar months and years:** a month from 31 January ends on 28 or 29 February, and a year from 29 February ends on 28 February. The time of day is kept.
- **Notable events:** by default, any event that requires the player. With `types`, the next event of those types or prefixes instead; for example `["markets"]` stops at the next market day.

Every advance stops early in two cases:

- **A decision:** an event awaits the player's decision. Time stops just before it, and the player still makes the decision with `acknowledgeEvent`.
- **A failure:** an event handler failed. Time stops where it failed.

Like `advanceTo`, advance refuses to run while an action is pending. A refused request moves nothing and logs nothing.

## The advance log

The optional `timekeeping` module keeps each advance:

- what was asked and its label (for example "1 month, to 29 February 2028 18:30");
- the start, target and end times;
- why it stopped, and the event that stopped it;
- how many events were recorded in history and how many routine ticks ran.

`history({ since? })` and `elapsed()` read the log back. The log is saved and restored with the world.

## Faithful and efficient long skips

Long skips go through the ordinary event queue, so one command produces exactly the same world as many short ones. The tests show that a year skipped in one command leaves the world identical to 366 daily steps or 12 monthly steps.

Module ticks are now marked `routine` on their event handlers. There are fourteen of them: the regions hourly tick, the physiology and evolution ticks, and the daily ticks of markets, populations, families, inheritance, development, finance, careers, governance, organizations, dissemination and welfare.

- **Not stored one by one:** completed and skipped routine runs are tallied per type (`events.getRoutineTally()`: count, first and last run) instead of entering event history. Failures are still recorded in full.
- **No limit on long skips:** routine runs don't count towards the runaway-event limit of 10,000 per call, because each run reschedules itself a whole interval later. Before, a two-year skip of a small town threw at that limit.
- **Smaller saves:** one year of a small town used to add about 2.8 MB of event history to the save. Now the saved event queue stays under 2 KB.

Nothing read those tick records back. Module state remains the record of what happened (market records, chronicles and so on). How much those records grow over decades is measured in II.10.5.

## No advancement during real-world inactivity

The world moves only when a command asks it to. Nothing in `engine/` (apart from the I/O shells in `engine/service` and `engine/client`), `systems/`, `saves/` or `scenarios/` reads the wall clock or schedules work on a timer, and a test scans for this. Another test fakes ninety real days passing and finds the world unchanged.

## Gateway

The new player intent `{ kind: "advance_time", unit, count }` waits by the calendar. It becomes an ordinary wait action, which a notice can interrupt and which can then be resumed. The choices menu now offers "Wait until this time tomorrow".

## Tests

`tests/timekeeping.test.ts`:

1. Calendar spans, labels and refused requests.
2. A year in one command against daily and monthly steps.
3. A two-year skip, its routine tally and the event queue's size.
4. Next-event advances: a notice, a named event type, a quiet horizon and a decision.
5. Inactivity: fake wall-clock time, and the source scan for wall-clock reads and timers.
6. A calendar wait through the gateway, then save and reload.
