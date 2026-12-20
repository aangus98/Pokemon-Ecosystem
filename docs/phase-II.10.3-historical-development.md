# Phase II.10.3 — Historical development

Roadmap: *Enterprises, institutional stability, settlement growth, technology and scientific progress.* Consequence: *the world changes in historically grounded ways.*

No canon claims are added. `data/development.json` is original design, labelled as such and citing `living-world-design-register`. The tests use synthetic people and places.

The development module (`world.development`, optional, events `development.*`) reviews the world on the first of every month. Every change it makes is written to a chronicle with its reason, so the history of any place can be read back later.

## Settlements

`settle(place, { population, homes?, marketId? })` records a settlement. With a market, the settlement takes its labour share from that market and from then on sets the market's residents and labour force. Each month its population changes by:

| Cause | Effect per month |
|---|---|
| Natural increase | +0.8% a year |
| Work is plentiful (under 5% out of work) | +0.6% |
| Many out of work (over 15%) | −1%, up to −3% |
| Food is dear (the cheapest staple on sale at 1.5× normal or more) | −0.5% |
| Each flood in the region that month | −0.4% |

Growth stops when every home is full, at 3 people a home. When homes are over 95% full and nobody is leaving, 2% more homes are built. Settlements are hamlets, then villages from 100 people, towns from 1,000 and cities from 10,000. Each change of tier goes into the chronicle. When a market shrinks, producers lose workers it can no longer supply, and that is recorded too.

## Enterprises

- **Expansion:** a fully staffed producer with 26 weeks of wages in cash adds 10% to its capacity and its jobs. The cost (capacity added × 2 × 30) is posted from the business to `world:construction`.
- **Closure:** a producer that cannot cover a week's wages at three monthly reviews in a row closes. Closed producers neither produce nor hire.
- **Founding:** a farm, fishery or forest is founded, with 1,000 in capital, where a market went short of a raw good on 15 or more days last month and no existing producer of that good is short of workers.

## Institutional stability

Every active organization is scored out of 100 each month:

- 40 for leadership: full for a leader, 60% of it for an acting head, none with no leader;
- 30 for money: a month's wage bill in hand, or any funds when there are no staff;
- 30 for goals met.

Below 35 the organization is in crisis. One that spends six reviews in crisis with no leader and no funds collapses through `organizations.collapse`, but only once none of its member organizations is still active. Crisis, recovery and collapse go into the chronicle, and `stabilityOf` / `stabilityHistory` keep the scores and their factors.

## Science and technology

Knowledge accumulates in three fields: agriculture, marine and engineering.

- `fund({ orgId, field, amount, by })` takes the amount from the organization's treasury, posts it to `world:research` and adds one point per 100. The person acting needs the organization's spend power.
- Each monthly review credits new publications from studies assigned to a field with `assignField(study, field)`. The points depend on the publication's confidence: a single study is worth 10.

A technology is discovered when its field's knowledge reaches its threshold and the technology it requires is known. Its origin is the settlement that contributed most knowledge to the field.

| Technology | Field | Points | Requires | Effect |
|---|---|---|---|---|
| Crop rotation | agriculture | 100 | — | farm output ×1.1 |
| Improved irrigation | agriculture | 250 | crop rotation | farm output ×1.15 |
| Tide tables | marine | 100 | — | fishery output ×1.1 |
| Ice houses | engineering | 120 | — | spoilage ×0.7 |
| Levees | engineering | 200 | — | flood damage ×0.6 |
| Refrigerated transport | engineering | 400 | ice houses | spoilage ×0.4 |

Adoption starts at 10% at the origin and 2% everywhere else. From there it grows logistically: faster where there is research, with a boost from any neighbour along a trade route that already uses the technology. At 50% the chronicle records that the technology is in common use.

`modifier(effect, place)` gives the combined factor and its reason, for example "Technology (crop rotation 80% adopted)". A wider place, such as a region's root, answers for the largest settlement within it. The factor is applied as follows:

- **Markets:** scale farm and fishery output, with a cause on the market record, and scale spoilage.
- **Regions:** soften floods: shorter flooding and road closures, and less loss of output, with "Softened by …" in the flood's effects.

## Changes to other systems

- **markets:** `setPopulation`, `expandProducer`, `closeProducer`, `producerIds`. Wages now move by 1% a day rounded to cents. Before, a wage of 10 rose by a whole unit every day, because each step was rounded up.
- **organizations:** `collapse`.
- **institutions:** `allPublications`, `institutionOfStudy`.
- **regions:** floods consult flood works.

## Tests

`tests/development.test.ts`:

1. Growth and decline.
2. Expansion, closure and founding.
3. Stability, crisis and collapse.
4. Funded research and a credited publication leading to discovery, diffusion along a road, and changed output.
5. Levees and ice houses against an identical world without them.
6. Save and reload mid-history.
