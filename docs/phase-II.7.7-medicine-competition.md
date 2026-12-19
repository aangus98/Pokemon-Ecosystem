# Phase II.7.7 — Medicine and competition

## Goal
**Companions take part in a wider social and medical world.** This phase adds veterinary treatment, rehabilitation, regulated competition with safety constraints, and noncombat abilities.

## Medicine (`systems/medicine.ts`, module `medicine`, needs `physiology`)
- **Clinics.** `registerClinic(locationId, { name, vetIds })` sets up a clinic.
- **Consent.** The Pokémon and one of the clinic's vets must be at the clinic. A held Pokémon also needs its custodian present, unless the vet is its custodian. A wild Pokémon is treated as an emergency, and the record says so.
- **Examination.** `examine` records:
  - findings from the body's conditions;
  - vitals, including the welfare score;
  - a plan (treatment, fluids, nutrition support, rest or rehabilitation);
  - fitness.

  A Pokémon is **fit** when no condition has severity 20 or more, health is at least 80, it is fed and watered, its welfare is not critical, and it is not transforming.
- **Treatment.** `treat` doubles a condition's healing (II.7.2). `giveFluids` and `nutritionSupport` feed a ration from its own diet. Gentle handling leaves the Pokémon a little calmer about the vet.
- **Rehabilitation.** `startRehabilitation` puts the Pokémon at rest. `stage` reads the stage from the body:

  | Stage | When |
  | --- | --- |
  | rest | A condition is still serious (severity 30 or more) or health is below 60. |
  | conditioning | Graded 30-minute sessions, which the body may refuse. |
  | ready | Healed, with at least 3 sessions. |
  | cleared | A fit examination after it is ready. |

- **Privacy.** `records(pokemonId, requesterId)` is open only to the custodian and to the vets of the clinics that saw the Pokémon.

## Competition (`systems/competition.ts`, module `competition`, needs `tactics`, `medicine` and `welfare`)
- **Rules must protect participants.** `checkRules` rejects any of the following:
  - clearance older than 30 days;
  - an entry health threshold below 70;
  - fatigue above 50;
  - a bout whose referee would let health fall below 50;
  - a bout longer than 20 rounds;
  - skills events that test combat abilities.
- **Entry.** `enter` requires the following, and the Pokémon can still decline:
  - its custodian enters it;
  - a veterinary clearance within the rules' window;
  - health and freshness;
  - its own agreement through a welfare request.
- **Bouts.** A bout is a low-risk tactical encounter (II.7.6). After every round the referee stops it once a side falls below the stop limit, and a retreat concedes. Otherwise it is decided on points by remaining health. The encounter is closed with the new `tactics.stop`.
- **Skills contests.** These test ways of moving and noncombat abilities (locomotor, physiological or foraging). A score combines body skill, practice, freshness and health, with seeded variation of ±5. A tired entrant is scratched, and a body that cannot do an event scores nothing for it. `train` builds practice through a welfare request, so it can also be refused.
- **Results.** `resultsFor(pokemonId)` gives a companion's competitive record.

## Phase II.7 exit gate
`tests/phase-ii7-exit.test.ts` checks all four parts in one world:
- **Fatigue can cause a refusal:** a trusted handler's request is declined with "Too tired."
- **Evolution meets known biological conditions:** evidence of every condition is recorded, and nothing happens before maturity.
- **Relocation counts once:** a relocation repeated three times is recorded once, and wild totals are unchanged.
- **Tactical results respond to terrain and injury:** reeds and injury both lower the hit chance, and a timid Pokémon declines to fight and is never made to.

## Tests
- `tests/medicine-competition.test.ts`:
  - consent, emergency care and private records;
  - rehabilitation through every stage to clearance;
  - unsafe rules rejected;
  - entry checks for custodian, clearance, willingness and fatigue;
  - a refereed bout;
  - a skills contest with practice, scratching and inability;
  - reload.
- `tests/phase-ii7-exit.test.ts`: the exit gate.
