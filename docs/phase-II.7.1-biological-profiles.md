# Phase II.7.1 — Biological profiles

## Goal
**A species has coherent biological constraints.** This is the first milestone of Phase II.7, Pokémon biology, ecology and tactical capabilities.

## The module
`systems/biology.ts` adds the optional `biology` module (version 1, needs only `core`). New worlds have it turned on. Campaigns that already exist keep the modules they had.

## Profiles
`data/biology.json` gives each species in `data/species.json` a profile:

| Part | Contents |
| --- | --- |
| Anatomy | body plan, features (wings, gills, pincers, …), respiration (lungs, gills), endotherm or ectotherm, adult mass and length ranges |
| Locomotion | ability in each way it can move: walk, swim, fly, glide, burrow, climb |
| Metabolism | resting energy per day, how long it can go without food and without drinking |
| Senses | vision, hearing, smell, vibration, night vision |
| Environmental tolerance | temperature range, water salinity, water dependence (none, moist, immersion), hours it can stay dry |
| Reproduction | maturity, lifespan, breeding seasons, offspring per brood, incubation, parental care |
| Genetics | heritability (0–1) of size and the temperament traits |
| Abilities | capabilities its body makes possible, each naming the anatomy it needs |

Cognition stays in `data/cognition.json` (II.6.5) and is cross-checked here, not duplicated. The file also describes the environment of each habitat: salinity, water regime, and temperature by season.

## Provenance: no unverified canon
Following the evidence policy of II.4.1:
- The profiles are **original game design** citing the project's design register. They are not canon facts.
- **Canonical attributes are never stored in them.** A species' elemental types resolve only from `official` claims backed by verified primary sources in a foundation register (`species:<id>` / `biology.elemental-types`).
- Without such claims, or when claims conflict or any is unresolved, `elementsOf` reports `unresolved` with no types.
- The project's source register still holds no claims, and its test still requires that.

## Coherence
`checkProfile(profile, ecology?)` lists every problem, and a profile with any problem is not used. Bundled profiles are checked on load, and scenario species are checked in `defineSpecies`. The checks are:
- **Anatomy**:
  - flight or gliding needs wings;
  - every ability needs the anatomy it names;
  - gill breathing needs gills.
- **Water**:
  - a gill-breather without lungs cannot live free of water or stay dry for more than a day;
  - a species that must stay immersed cannot last hours dry, and cannot live where tides expose the ground;
  - a water-dependent species must be able to swim;
  - time out of water is limited exactly when the species depends on water.
- **Energy**: resting energy must fit body mass to the ¾ power, at 0.7–3× the basal rate for endotherms and 0.05–0.6× for ectotherms.
- **Lifespan**: a species must mature before the end of its lifespan.
- **Ecology**, cross-checked with `species.json`:
  - a species active for most of the night needs night vision of at least 50;
  - every habitat it lives in must lie within its salinity and temperature tolerance in every season.
- **Genetics**: every heritable temperament trait must have a baseline in `cognition.json`.

## Using profiles
- `movement(species, mode)` gives its ability to move a certain way; 0 means its body cannot.
- `canUse(species, ability)` says whether its body makes an ability possible.
- `stressors(species, { temperatureC, salinity?, hoursDry? })` lists cold, heat, salinity and drying stress, with severity.
- `habitatFit(species, habitat, season)` says whether a habitat suits it in that season.
- `foundingGenes(species, individualId)` gives founding genes. They are derived from the world seed and identity, so they draw nothing from the world's random stream.
- `inherit(species, [parentA, parentB], key)` gives a young's traits. Each trait moves toward the parents' mean by its heritability and toward the species baseline otherwise, with deterministic variation.
- `bodySize(species, genes)` gives adult mass and length from the size gene.
- `energyNeed(species, massKg, activity)` gives daily energy, scaled by mass to the ¾ power and by activity.

These are building blocks for individual physiology (II.7.2), evolution (II.7.3), ecological dynamics (II.7.4) and tactics (II.7.6).

## Saves
The snapshot key `biology` holds scenario-defined species only. They are checked for coherence again on restore.

## Tests
`tests/biology.test.ts` covers:
- full coverage and coherence of the bundled profiles;
- no stored canonical attributes, with elemental types resolving only from verified, uncontested official claims (using synthetic fixture values);
- rejection of each kind of incoherence;
- movement, abilities, stressors and habitat fit;
- inheritance, body size and energy;
- save round trips.
