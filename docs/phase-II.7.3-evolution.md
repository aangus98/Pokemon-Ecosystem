# Phase II.7.3 — Evolution

## Goal
**Evolution follows documented processes, not arbitrary drama.** A Pokémon develops into another form only through a process its species has. Its body must meet that process's conditions, a trigger must occur, and the change takes time.

## The module
`systems/evolution.ts` adds the optional `evolution` module (version 1, needs `physiology`). New worlds have it turned on. Campaigns that already exist keep the modules they had.

## A process
Each process has:
- an id;
- a species;
- a kind: `maturation` or `metamorphosis`;
- a written description;
- requirements;
- a trigger;
- a transformation time.

`checkProcess` refuses a process that its species' biology (II.7.1) could never meet. Examples: water the species cannot tolerate, temperatures outside its range, immersion for a species that neither needs water nor swims, an undocumented process, or an outcome without a biological profile.

| Requirement | Judged from |
| --- | --- |
| Maturity | Age as a share of the species' maturity age. |
| Grown | Mass as a share of the adult mass its genes set. Underfed young grow more slowly and may never qualify. |
| Experience | Effort and activity. Each completed exertion adds intensity × minutes; `recordExperience` adds other activity. |
| Health and nutrition | The body's current state (II.7.2). |
| Environment (optional) | Immersion, salinity, a temperature band and seasons, as its surroundings provide them. |

## Triggers and transformation
- **Sustained.** The process begins once every condition has held at each hourly check for the trigger's span of hours. Any lapse resets the count.
- **Stimulus.** `expose(pokemonId, stimulus)` begins the process only if every condition already holds. Otherwise it lists what is unmet.
- **Transformation.** It lasts a set number of hours, and the Pokémon rests for the whole time. Physiology refuses exertion with "Transforming."
- **Lapses.** If its condition or surroundings lapse, the transformation pauses and resumes when they return. Age, growth and experience cannot lapse.
- **Completion.** The body becomes the new species and keeps its genes, age, conditions and history. Its mass becomes the same share of its new genetic adult size. A mind (II.6.5) is reassigned to the new species if that species has cognition.
- **Evidence.** `history(pokemonId)` records the process, start and finish times, the outcome and its sources, and the value of every condition when the transformation began.

## Evidence policy
`data/evolution.json` holds processes for the four bundled species. They are original design (`living-world-design-register`).
- **No outcome stored.** Every bundled process has `into: null`: it never says what a species becomes.
- **How an outcome resolves.** `outcomeOf` resolves it only from a verified, uncontested official claim with the predicate `development.evolves-into` and subject `species:<id>`.
- **Choosing a register.** The project register is used by default and holds no claims. `useRegister(register)` sets another register, which is saved with the world.
- **Without a claim.** A Pokémon can become ready and hold ready, but it does not change.
- **Scenario processes.** A process added with `defineProcess` may name a scenario species as its outcome.

## Determinism
Checks run on an hourly `evolution.tick`. `readiness`, `transformation` and `history` change nothing, so the outcome does not depend on how often anyone looks. The tests compare runs that are watched straight through, checked every few hours, and saved and reloaded mid-way.

## Tests
`tests/evolution.test.ts` uses synthetic species and processes:
- **Bundled data.** Bundled processes are coherent and name no outcome. A ready Wooper does not change without a verified claim; contested claims resolve nothing; a single verified claim completes the change.
- **Conditions in order.** A raised newt waits for maturity, growth, experience and water. It holds ready for a day, refuses exertion while transforming, finishes twelve hours later, and records its evidence.
- **Lapses and poor care.** A cold snap pauses a transformation by exactly the hours it lasts. An unfed sibling stays stunted, starved and ill, and is never ready.
- **Stimulus.** A stimulus works only when the Pokémon is ready.
- **Determinism.** Development is identical whether watched, glanced at, or reloaded.

## Not yet
- **Companion consent.** Care (II.7.5) does not yet weigh whether a companion consents to a stimulus.
- **Wild populations.** II.7.4 will evolve wild populations seasonally.
