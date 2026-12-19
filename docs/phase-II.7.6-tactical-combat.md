# Phase II.7.6 — Tactical combat

## Goal
Encounters are fought with positions, distance, cover, movement, terrain, type interactions, proficiency and retreat. There is no fixed four-move cap. **Tactical results respond to terrain and injury, and no one is forced to take part.**

## The module
`systems/tactics.ts` adds the optional `tactics` module (version 1, needs `physiology`). New worlds have it turned on. Campaigns that already exist keep the modules they had.

### The field
The field is a grid of letters:

| Letter | Terrain |
| --- | --- |
| `.` | open |
| `s` | shallows |
| `w` | water |
| `m` | mud |
| `r` | reeds |
| `#` | rock |

Each terrain type has:
- a cost for each way of moving (walk, swim, burrow, climb, fly);
- cover;
- whether it is water;
- whether it blocks sight.

Every round a participant may spend 3 movement points. Entering a cell costs the cheapest of `terrain cost × 50 / skill` across the ways the body can move (from biology locomotion). A Poliwag therefore swims four cells but flops one on land, and rock is closed to anything that cannot climb or fly.

### Abilities, with no cap
`abilitiesOf(pokemonId)` lists every combat-relevant ability the body has, plus a basic `strike`. There is no fixed number of moves.

| Ability | Kind | Rules |
| --- | --- | --- |
| `strike` | attack | Any body can use it. |
| `pincer-grip` | attack | |
| `plunge-dive` | attack | |
| `water-jet` | attack | Only from a water cell. Spends elemental energy. |
| `froth-shield` | screen | Gives cover until its next turn. |
| `mud-burrow` | screen | Full cover in mud. |

Each use adds 2 proficiency, up to 100. Proficiency adds proficiency/5 to accuracy and up to +50% to force.

### Hitting
- **Chance.** Accuracy + proficiency/5 − the target's cover (terrain or screen) − 10 beyond half range − (100 − attacker health)/4, clamped to 5–95%.
- **Out of reach.** Full cover, blocked line of sight, being out of range, or a water ability used without water all put a target out of reach.
- **Damage.** A hit injures the body (II.7.2). Severity is power × proficiency bonus × attacker health/100 × type multiplier.
- **Down.** A target whose health falls below 20 goes down.
- **Determinism.** Rolls are hashed from the world seed, the encounter, the round and each participant's slot. The same orders always produce the same result, including after a reload.

### Type interactions
`typeMultiplier(abilityId, species)` resolves only from verified, uncontested official claims:
- the ability's `combat.element`;
- the target's `biology.elemental-types`;
- `combat.effectiveness:<type>` for the element.

Otherwise the interaction is neutral and reported as `unresolved`. The project register holds no such claims. `useRegister` sets a register, which is saved with the world.

### No forced involvement
- **Entry.** A companion enters only if a welfare request (II.7.5) to its handler succeeds, so lack of trust, fatigue or the risk level can keep it out. A wild Pokémon enters only if its body allows and its aggression + boldness is at least 100; otherwise it "Avoids the fight."
- **Orders.** An order for a companion is a welfare request and can be refused, for example with "Too tired." Retreat is always allowed and costs no effort.
- **Acting alone.** A participant without orders acts for itself. Below 40 health, or with a severe injury, or when its body refuses further effort, it retreats to the nearest edge and leaves. Otherwise it uses the attack with the best expected effect, or moves toward the nearest opponent.
- **End.** The encounter ends when at most one side has active participants, or after 100 rounds.

## Tests
`tests/tactics.test.ts`:
- **Abilities and proficiency.** Each species gets its own ability list, with no cap, and use builds proficiency.
- **Terrain.**
  - Swimming and walking cover different distances.
  - Reeds cut the hit chance from 75 to 45.
  - Rock blocks a water jet.
  - A water jet needs water.
- **Injury.** An injured attacker loses 10 accuracy. A badly hurt Pokémon retreats and leaves the field.
- **Consent and refusal.**
  - An untrusted companion declines to enter.
  - A timid wild Pokémon avoids the fight.
  - A tired one is excluded.
  - A trusted companion enters, refuses an order when tired, and can always retreat.
- **Type interactions.** They are unresolved by default. A synthetic verified register doubles the force.
- **Determinism.** The same fight results straight through or after a reload mid-fight.

## Data
`data/tactics.json` holds original design tuning (`living-world-design-register`) for terrain, movement, retreat threshold and ability range, power and accuracy. It contains no elemental types.
