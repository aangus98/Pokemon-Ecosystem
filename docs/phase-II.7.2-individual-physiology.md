# Phase II.7.2 — Individual physiology

## Goal
**Care, exertion and habitat affect individual condition.** Each Pokémon has a body that follows its species' biology (II.7.1).

## The module
`systems/physiology.ts` adds the optional `physiology` module (version 1, needs `biology`). New worlds have it turned on. Campaigns that already exist keep the modules they had.

`world.physiology.establish(pokemonId, speciesId, { ageDays?, genes? })` gives a Pokémon a body:
- If no genes are given, founding genes come from II.7.1.
- An adult starts at the adult mass its size gene sets.
- A newborn starts at a fifth of that mass.

## What changes with time
| Part | Behaviour |
| --- | --- |
| Nutrition | Falls by 100 over the species' days without food, multiplied by activity: ×1 resting, ×2 active, ×3 exertion. `feed` restores 25 per portion, for food in its diet only. |
| Hydration | Stays full while it can drink. Otherwise it falls over the species' hours without drinking, multiplied by activity. `water` refills it and wets the body. |
| Drying | Water-dependent species out of water accumulate hours dry. |
| Fatigue | +5/h active, +15/h exertion, −10/h resting (−5/h for ectotherms resting in the cold). |
| Elemental energy | Recharges at +5/h resting and +2/h active. Elemental abilities spend it. |
| Growth | Until maturity, mass grows toward the genetic adult size. It grows at 30% of the normal rate when nutrition is below 40, so poor care leaves a lasting mark. |

Surroundings come from three sources, in this order:
1. surroundings set explicitly with `setSurroundings`, such as a tank, a dry room or a cold night;
2. otherwise, the habitat the Pokémon is in: its seasonal temperature and salinity (II.7.1), with water;
3. otherwise, comfortable care.

## Illness, injury and recovery
- **Illness** sets in when a stress lasts long enough:
  - six hours of cold, heat, wrong water or drying at severity 50 or more (from `biology.stressors`);
  - six hours without water;
  - a day without food.

  The illness is dated to the moment it crossed the line.
- **Injury** comes from `injure(...)` (accidents, combat) or from overexertion: pushing fatigue to 90 or more strains a muscle.
- A condition **worsens** (10/day) while its cause continues. Once the cause stops, it **heals** if the Pokémon is fed and watered (both at least 30):
  - injuries heal at 10/day and illnesses at 8/day;
  - the rate halves when the Pokémon is not resting;
  - `treat` doubles it.
- Health is 100 minus the severity of every condition, with penalties at zero nutrition or hydration.

## Exertion can be refused
`exert(pokemonId, { intensity, durationMinutes, abilityId? })` refuses, with its reasons, when the Pokémon is:
- too unwell (health below 30);
- **too tired** (fatigue 80 or more);
- too badly hurt (an injury at 50 or more);
- drained of the elemental energy an elemental ability needs;
- asked for something its body cannot do.

Species cognition (II.6.5) consults the body too: an exhausted Pokémon **refuses a command however much it trusts its handler**. This covers the Phase II.7 exit gate's first item: fatigue can cause a refusal.

## Determinism
Time is worked out in spans with fixed activity and surroundings. An hourly `physiology.tick` samples where each Pokémon is. Reading a body changes nothing. Illness IDs come from cause and onset, so looking at a body never creates a different illness. Watching hourly, glancing in between or reloading all give the same history.

## Saves
The snapshot key `physiology` holds bodies (state, conditions and resolved conditions) and the next injury number. Every record is checked on restore.

## Not yet
- Companion care (II.4) does not yet call `feed`, `water` or rest automatically. II.7.5 connects companionship.
- Wild Pokémon behaviour does not yet read bodies.

## Tests
`tests/physiology.test.ts` covers:
- species-paced needs, the effect of activity, and diet-checked feeding;
- fatigue refusals, including cognition's command refusal, and recovery after rest;
- elemental energy;
- illness from dry and brackish surroundings, and healing with treatment;
- injury refusals;
- growth with good and poor feeding;
- identical history whether stepped, glanced at or reloaded.
