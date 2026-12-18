# Phase II.3.4 — Player-defined routines and bounded time advancement

## Contract

A routine is a saved, player-approved schedule, not permission for a model to play on the player's behalf. Through the existing gateway, propose, approve and execute each of the following intents:

```json
{"kind":"set_routine","routine":{"id":"morning","name":"Morning routine","steps":[{"minuteOfDay":480,"action":{"kind":"wait","requestedSeconds":600}}]}}
```
```json
{"kind":"advance_routine","routineId":"morning","requestedSeconds":3600}
```
```json
{"kind":"remove_routine","routineId":"morning"}
```

The player can use the existing gateway CLI `propose <JSON>` and its approval flow, or the authenticated API. Status shows saved schedules; choices offer a one-hour advance for each saved routine. Neither storing a routine nor the passage of real-world time triggers it. Ordinary in-game waits do not trigger routines either.

## Scheduling and permissions

- Up to eight saved routines per player, each with one to eight ordered, unique daily slots. Slots use in-world UTC minute-of-day (0–1439). Select one routine per advance, for at most 24 in-world hours. The end of the window is exclusive for starting steps. Missed slots are not replayed.
- Only exact scheduled travel to a named location ID, companion feed/rest, and waiting are permitted. Feeding may consume one ration; durations, route access, inventory, and feasibility remain engine-owned. A disabled companion module does not accept care.
- No substitutions, spending money, jobs, promises, research submissions, dialogue, combat, captures, or major decisions are authorized by the routine. These need independent approvals. There is no automatic resumption of an interrupted action.
- The advance stops at a decision-required event, failed event, unavailable action, or before a scheduled action would overrun the advance window, next scheduled slot, or the commitment boundary. The commitment boundary is a conservative 15 minutes before the earliest accepted delivery or pending promise involving the player. It reserves attention, not an assurance of enough travel time. A player who needs more preparation must advance manually.
- A slot that started is marked once, including interrupted actions. Replacing the same routine preserves its last attempted slot. Routine state survives save, reload and timeline forks; legacy saves need no migration.
- All actual time/action outcomes and newly learned personal reports (up to 32 per receipt) are summarized through the normal committed gateway receipt. Private NPC knowledge, raw event details, and unobserved happenings remain hidden. The private ledger records actual action/event history and the routine command/outcome in the same transaction. Duplicate command IDs cannot repeat care, travel or elapsed time.

## Verification

Tests cover approval and malformed actions, persistence/idempotency, multiple timed steps, deadline cutoff, infeasible time budgets, urgent interruption, private knowledge isolation, legacy snapshots, invalid owners/markers, recurring slots, and module-disabled care.

Known scope: the schedule is daily UTC rather than location-dependent, no multi-routine scheduler or offline progression, and the supported routine action types are intentionally limited to existing deterministic mechanics. Causal event proposals and richer interruption policies are Phase II.3.5.
