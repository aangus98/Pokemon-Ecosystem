# III.2 — Gateway coverage inventory

Status: **working inventory, updated slice by slice.** It records which engine
domains a player can act on through the validated gateway, and which are
still engine-only. It is not an acceptance record and signs nothing off.

The Phase III plan asks III.2 to "inventory gateway coverage for ordinary
activity, dialogue, education, employment, research, companion care, combat,
property, creation, schedules and long time skips", and to expose missing
validated domain operations in small vertical slices, with no generic
state-write endpoint. Each slice adds one typed intent that runs the full
path: parse, plan, check feasibility, commit atomically with ledger history,
and report only committed facts.

`tests/gateway-coverage.test.ts` keeps both tables below in step with the code:
every player intent and every optional module must appear exactly once.

## Player intents

| Intent | Domain | Needs module | Time |
| --- | --- | --- | --- |
| `set_routine` | Schedules | core | none |
| `remove_routine` | Schedules | core | none |
| `advance_routine` | Schedules, long time skips | core | routine |
| `travel` | Ordinary activity | core | route duration |
| `travel_transport` | Ordinary activity | core | quoted journey, fare paid |
| `wait` | Ordinary activity | core | requested |
| `advance_time` | Long time skips | core | calendar span |
| `survey` | Research fieldwork | wildlife (companions for a tracker) | requested |
| `care` | Companion care | companions | fixed per task |
| `accept_job` | Employment (courier offers) | jobs | none |
| `complete_job` | Employment (courier offers) | jobs | none |
| `submit_research` | Research | research | none |
| `learn` | Education: study or practise a skill | education | requested, quarter hours credited |
| `buy` | Purchases at a shop the player is in | economy | none |
| `resume_action` | Interrupted actions | core | remaining |
| `cancel_action` | Interrupted actions | core | none |
| `acknowledge_event` | Notices | core | none |
| `dialogue` | Dialogue | core | fixed |
| `create_entity` | Creation (person, place, business) | core | none |

## Engine modules

"Exposed" means at least one typed player intent acts on the module.
"Engine only" means the module runs with the simulation (time passing, events,
consequences of other actions) but the player has no intent of its own for it
yet. Planned slices are proposals for III.2 and may be reordered.

| Module | Gateway exposure | Intents | Planned slice |
| --- | --- | --- | --- |
| `timekeeping` | Exposed | `advance_time`, `wait` | — |
| `human` | Exposed | every intent acts as the player | — |
| `relationships` | Engine only | — | III.2: relationship-aware dialogue outcomes |
| `ecology` | Engine only | — | — |
| `wildlife` | Exposed | `survey` | — |
| `economy` | Exposed | `buy`; fares and job payouts also move money | III.2: payments between people |
| `companions` | Exposed | `care`, `survey` with a tracker | — |
| `jobs` | Exposed | `accept_job`, `complete_job` | — |
| `research` | Exposed | `submit_research` | — |
| `psychology` | Engine only | — | — |
| `tiers` | Engine only | — | — |
| `agency` | Engine only | — | — |
| `social` | Engine only | — | — |
| `cognition` | Engine only | — | — |
| `continuity` | Engine only | — | — |
| `biology` | Engine only | — | — |
| `physiology` | Engine only | — | — |
| `evolution` | Engine only | — | — |
| `populations` | Engine only | — | — |
| `welfare` | Engine only | — | — |
| `tactics` | Engine only | — | III.2: combat |
| `medicine` | Engine only | — | III.2: treatment |
| `competition` | Engine only | — | III.2: combat and competitions |
| `education` | Exposed | `learn` | III.2: enrolment, assessments, qualifications |
| `careers` | Engine only | — | III.2: applying for and leaving posts |
| `science` | Engine only | — | III.2: publications and review |
| `institutions` | Engine only | — | — |
| `dissemination` | Engine only | — | — |
| `organizations` | Engine only | — | III.2: founding and joining organizations |
| `accounting` | Engine only | — | — |
| `markets` | Engine only | — | III.2: buying and selling |
| `finance` | Engine only | — | III.2: property and finance |
| `governance` | Engine only | — | — |
| `regions` | Engine only | — | III.4 spatial simulation |
| `families` | Engine only | — | III.2: family actions |
| `inheritance` | Engine only | — | III.2: with property and families |
| `development` | Engine only | — | — |

## Slice III.2.1 — learning

- `learn {skillId, method: "study"|"practice", requestedMinutes}` plans 15 to
  720 minutes in quarter hours. The engine refuses unknown skills, non-humans
  and more than 16 hours of learning in a calendar day.
- Time passes as an ordinary timed action, so alerts and events can interrupt
  it. Only whole quarter hours actually spent are credited. An interrupted
  session ends there and is not left as a resumable wait.
- Each committed session adds an `education` state change to the ledger and
  survives reload. Choices offer an hour of study or practice in skills the
  player already has history in.

## Slice III.2.2 — purchases

- `buy {shopId, itemId, quantity}` buys 1 to 99 of an item at the shop's posted
  price. There is no price in the request: the engine sets it.
- The engine refuses unless the player is at the open shop, it stocks enough,
  the player can pay and no action is in progress. Nothing changes when it
  refuses.
- Money, stock and inventory change together. The ledger gets the wallet
  transaction and an `economy` state change with the shop's stock before and
  after. Choices offer one of each item the player can afford at shops here.
