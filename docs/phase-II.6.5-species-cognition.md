# Phase II.6.5 — Species cognition

## Goal
**Pokémon behavior reflects their species and their individuality.** Model reasoning is used only for the rare choice that rules cannot cover well.

## The module
`systems/cognition.ts` adds the optional `cognition` module (version 1, needs only `core`). New worlds have it turned on. Campaigns that already exist keep the modules they had.

## Species capacities
`data/cognition.json` gives each bundled species (Wingull, Wooper, Krabby, Poliwag):

| Field | What it means |
| --- | --- |
| `capacities` | `memory` (how long individuals are remembered: 1–60 days), `learning` (habituation rate), `communication` (grasp of human cues), `social`, `planning`; each 0–100 |
| `temperament` | baseline `boldness`, `curiosity`, `sociability`, `aggression` |
| `socialStructure` | `solitary`, `group` or `colony` |
| `territorial`, `alarmCall` | whether it defends its ground and warns groupmates |
| `diet` | what it accepts as food (matches `data/species.json`) |

These are **game-design defaults for simulated behavior, not canon facts**. A scenario can add other species with `defineSpecies(profile)`. Bundled species cannot be redefined.

## Individuals
`world.cognition.establish(pokemonId, speciesId, traits?)` gives a Pokémon its mind. Each trait that is not authored varies by up to ±20 around the species baseline. The variation is derived from the world seed and the Pokémon's ID, so it is the same on every load and **draws nothing from the world's random stream**.

## Memory of individuals
A Pokémon keeps impressions of individuals: `approached`, `fed`, `calmed`, `commanded`, `threatened`, `disturbed` and `alarm`, each with a valence.

`regard(pokemon, other)` gives three things:
- **trust**: the sum of remembered valences, with fresher ones counting more and forgotten ones not at all;
- **familiarity**: the number of remembered impressions;
- **bond**: whether `other` is its companion handler. A bond is worth 40 trust.

Being approached and left unharmed builds trust at the species' learning rate. Impressions older than the species' memory span are forgotten.

## Reactions
`react(pokemonId, stimulus)` needs the actor and the Pokémon to be together. The stimulus is an approach, food on offer, a command, a call or a threat. The response is worked out from **comfort**, which is boldness, plus trust, plus curiosity (toward strangers only):

| Stimulus | Possible responses |
| --- | --- |
| approach | approach, ignore, wary, flee; territorial and aggressive species defend |
| offer food | accept (only food in its diet), wary, flee |
| command | `confused` without enough grasp of human cues; otherwise `obey` if trust plus half its communication reaches 60, else `refuse` |
| call | come, ignore, wary |
| threaten | flee, or defend if bold and aggressive enough or territorial |

Every reaction is recorded as an impression and returns its weighted reasons.

## Social cognition
Group and colony species of the same kind in the same place are groupmates. When one flees or defends, an alarm-calling species warns the others. Each groupmate takes an `alarm` impression of the actor, scaled by species sociality, and so **learns to fear someone it has never met**. Solitary species have no groupmates.

## Selective reasoning
`deliberate(pokemonId, situation)` chooses among the options a situation offers. Each option carries trusted appeal scores for food, safety, company and novelty.
- **Rules** decide by default, weighting each appeal by temperament and sociality.
- A situation is offered to the **reasoner** only if all of the following hold:
  - its novelty is at least 50;
  - the species' planning is at least 50;
  - a reasoner is installed with `setReasoner(fn)`;
  - the Pokémon has made fewer than three reasoned choices in the last day.
- The reasoner gets a bounded context: the species, traits, the situation, the last 8 impressions and the rules' choice. It may only pick an offered option. An invented option, an error or no answer falls back to the rules.
- When reasoning was called for but was unavailable or over budget, the choice is marked `deferred`.
- Every deliberation is recorded with whether rules or the reasoner decided, and why.

The reasoner is supplied by the host and is not saved. No model is ever needed for ordinary behavior.

## Saves
The snapshot key `cognition` holds scenario-defined species, minds (traits, impressions and deliberations) and the next reference number. Every record is checked on restore.

## Not yet
- Wildlife behavior checks (`wildlife.behavior`) do not yet read individual minds.
- Companion care does not yet record impressions automatically. Scenario code can call `impress`.

## Tests
`tests/cognition.test.ts` covers:
- species reacting differently to the same stranger;
- individual variation, which is seeded and stable across loads;
- habituation, feeding, forgetting and handler bonds;
- alarm calls and social learning of fear;
- reasoning only when a situation is novel and the species can plan, with a budget and validation;
- save round trips.
