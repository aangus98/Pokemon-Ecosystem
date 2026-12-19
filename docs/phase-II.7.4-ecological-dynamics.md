# Phase II.7.4 — Ecological dynamics

## Goal
**Wild populations change independently of the player.** Seasonal food and habitat change, migration, births and deaths, disturbance and weather all shape how many of each species live where.

## The module
`systems/populations.ts` adds the optional `populations` module (version 1, needs `biology` and `ecology`). New worlds have it turned on. Campaigns that already exist keep the modules they had.

Populations are tracked at the level of a habitat site, not as individual animals. This complements the hourly individual tracking in `wildlife`, and it is the right level of detail for places nobody is watching.

- `world.populations.watch(siteId, { areaHa, links? })` follows a habitat site. `links` lists the sites animals can move to; leave it empty to allow every watched site.
- `world.populations.populate(siteId, speciesId, { adults, young? })` places a founding population at a site where the species lives.
- `world.populations.disturb(siteId, { from, until, kind })` disturbs a site for a while. Disturbances scheduled through `wildlife` also count.

## Each midnight
| Step | Rule |
| --- | --- |
| Weather | The temperature falls within the habitat's seasonal range (II.7.1), widened by 4 °C either side. Storms occur at a seasonal chance. Both come from the world seed and the date, so no random draws are taken. |
| Capacity | Area × adults per hectare × the share of the species' diet the site offers that day. The ecology field guide supplies the food, with every tide phase counted. Capacity halves while the site is disturbed, and is zero in a season the species cannot tolerate there. |
| Migration | Animals move out of a site for one of three reasons: **disturbance** (half leave), **season** (capacity is zero; half leave), or **food** (a quarter of the surplus over capacity leaves). They go to linked, undisturbed sites with room, in proportion to that room. |
| Births | Births happen only in the species' breeding seasons, at half its mean clutch per adult per year. Births scale down as the site fills and stop when it is full. |
| Deaths | **Age:** 1 / lifespan per day, several times higher for the young. **Storms:** take young. **Weather:** beyond what the species tolerates, severity ≥ 50. **Starvation:** 5% of the surplus over capacity. |
| Maturation | The young join the adults over the species' maturity age. |
| Extinction | A site's population of a species dies out when fewer than half an animal remains. |

A census is recorded on the first day of each month. Every movement is logged with its reason. Each population keeps running totals of births, animals matured, deaths by cause, emigrants and immigrants.

## Emergent seasonal migration
The bundled habitat data already varies by season. The estuary loses shore invertebrates in autumn, and the pond loses aquatic larvae in summer. As a result, Wooper move from the estuary to the pond in early autumn without any migration being scripted.

## Determinism
Populations are kept as expected values, and weather is hashed from the seed and the date. The daily step runs sites in a fixed order and species in sorted order, and reads change nothing. The tests show that a run watched straight through, one checked every 7 hours and one reloaded mid-way give identical results.

## Data
`data/population-dynamics.json` holds original design tuning (`living-world-design-register`): adults per hectare, mortality factors for the young, storm chance and temperature spread. It is not canon.

## Tests
`tests/populations.test.ts`:
- **Seasonal capacity:** checked against the field guide.
- **Quiet summer:** no movement all summer.
- **Autumn migration:** food-driven moves from the estuary to the pond.
- **Breeding seasons:** no births in winter, while deaths continue.
- **Storms:** storm deaths among the young.
- **Monthly census:** recorded on the first of each month.
- **Disturbance:** animals leave only along links and only to sites with room.
- **Starvation:** an overcrowded population starves back toward capacity, and a remnant dies out.
- **Weather:** determined by seed and date, within the seasonal range.
- **Determinism:** results are the same whether watched, glanced at, or reloaded.

## Not yet
- **Individual wildlife:** the individually tracked animals in `wildlife` are not yet reconciled with population counts.
- **Evolution in the wild:** wild populations do not yet evolve (II.7.3 applies to individuals with bodies).
