# Phase II.7.5 — Companionship and welfare

## Goal
**A Pokémon can decline unsafe demands.** Legal custody, containment, trust, attachment, cooperation and domestication are modelled as separate things. Welfare failures lead to relocation, and every relocation is counted once.

## The module
`systems/welfare.ts` adds the optional `welfare` module (version 1, needs `physiology`). New worlds have it turned on. Campaigns that already exist keep the modules they had. The legacy `companions` care loop is unchanged.

## Separate things
| Concept | Model |
| --- | --- |
| Legal custody | `takeIntoCustody` needs a person and a lawful basis: a `permit` (with its reference), `rehabilitation` or `rescue`. `transferCustody` uses `adoption` or `rehabilitation`. `release` returns the Pokémon to the wild, but only at a habitat that suits it in the current season. Every change is kept in `custodyHistory`. Custody grants no trust and no attachment. |
| Containment | `contain` sets one of three kinds. **free:** wherever it is. **enclosure:** given surroundings, applied to its body. **carrier:** dry, with no water. Each species tolerates a carrier for a set number of hours, and longer as habituation grows. |
| Trust | What the Pokémon remembers of a person (cognition, II.6.5). Care given in person adds impressions. |
| Attachment | 4 per distinct day of care from its current custodian in the last 30 days, minus 10 per poor-welfare day in that time. It does not pass to a new custodian. |
| Habituation (domestication) | Grows by the species' daily rate on good-welfare days, up to the species' ceiling. Falls twice as fast on critical days. |

## Welfare
`assess(pokemonId)` scores the Pokémon from 100 down. It deducts for hunger, thirst, illness or injury, exhaustion, harmful surroundings, overlong confinement in a carrier, and fear of its custodian. A score of 70 or more is **good**, 40 or more is **poor**, and below 40 is **critical**.

## Cooperation and refusal
`request(pokemonId, { handlerId, task, intensity, durationMinutes, abilityId?, risk, surroundings? })` returns either cooperate or decline, with reasons, and records the decision. It declines in these cases:
- **Its body refuses.** It is too tired, unwell, badly hurt, drained, transforming, or physically unable. This uses `physiology.exertionBlockers`, which only reads and changes nothing.
- **The risk is severe.** It always declines.
- **The surroundings would harm it.** The demand would take it into conditions outside its tolerance, or out of water when it lives immersed.
- **It is starving.**
- **The risk is high but trust is low.** High risk needs trust of 50 and attachment of 40.
- **It is unwilling.** Willingness is trust + attachment/2 + habituation/4, and needs to reach 30. A stranger is told: "Not its handler, and not trusted."

A demand can't be forced: nothing in the module overrides a refusal. If it cooperates, the effort is applied to its body.

## Relocation, counted once
- **References.** `relocate(pokemonId, { to, byId, reason, ref })` is recorded once per reference. Repeating it returns `counted: false` and changes nothing.
- **Wild populations.** Taking a wild Pokémon into custody, releasing it, or relocating it while wild calls `populations.adjust` (II.7.4). That call is idempotent per reference and site, so every individual is counted either in a wild population or in custody, and never twice.
- **Welfare relocation.** If welfare is critical at three daily checks in a row and a sanctuary has been designated with `designateSanctuary`, the Pokémon is moved there once and released from containment. Custody passes to the keeper on the basis `welfare-seizure`.

## Tests
`tests/welfare.test.ts`:
- **Custody:** needs a lawful basis and permit reference, and earns no trust. Attachment does not transfer.
- **Care:** builds trust, attachment and habituation.
- **Refusals:** strangers, severe risk, unsafe surroundings and fatigue are refused, and the refusal is recorded.
- **Welfare relocation:** a carrier and drying make welfare critical. On the third critical check the Pokémon is relocated to the sanctuary, once.
- **Counted once:** wild totals plus Pokémon in custody stay constant through relocation, a repeated relocation, custody and release. Release into an unsuitable habitat is refused.
- **Determinism:** the same history whether run straight or reloaded.

## Data
`data/welfare.json` holds original design tuning (`living-world-design-register`): carrier tolerance, habituation rate and the habituation ceiling for each species.
