# Phase II.9.3 — Market simulation

## Goal
**Local economies respond to causes and shortages.** This phase simulates supply, demand, production, trade, wages, employment, prices and transport constraints.

## The module
`systems/markets.ts` adds the optional `markets` module (version 1). New worlds have it turned on. Campaigns that already exist keep the modules they had. It posts to the II.9.2 books when `accounting` is on, and it reads storms from II.7.4 `populations` for producers at a watched habitat.

## Goods
`data/goods.json` holds original design for six goods: grain, fresh produce, fish, timber, tools and travel rations. Each has a base price, spoilage per day, demand per resident and a price elasticity.

## Markets and producers
- **Markets.** `openMarket` sets up a market at a settlement, with residents, a labour force, a wage and opening stock. Stock is held in lots, each owned by a producer, a merchant or the town's stores.
- **Producers.** A producer is a farm, fishery, forest or workshop. It has a capacity, a crew size and its own capital. A workshop also has inputs per unit; travel rations, for example, take grain and fish.
- **Daily output.** Output is capacity × min(staffing, disruption factor), reduced further by any inputs the workshop cannot find or afford.
- **Storms.** A producer at a watched habitat loses half a day's output in a storm.

## Demand, sales and prices
- **Demand.** Demand is residents × daily need × (price / base)^(−elasticity).
- **Sales.** Sales are the smaller of demand and stock. They are taken from each lot in proportion, and each owner is paid.
- **Spoilage.** Perishable goods spoil.
- **Prices up.** Unmet demand raises the price.
- **Prices down.** Stock beyond two days of demand lowers it. With no shortage, competition also pulls the price toward the lower of its base price and the landed cost over an open route.
- **Limits.** A price moves at most −15% or +20% a day and stays within ¼× to 6× of the base price.

## Trade and transport
- **Routes.** `connect` joins two markets with transit days, a daily capacity and a cost per unit.
- **When merchants trade.** A merchant buys where a good is cheap and ships it where it is dear, but only when the price gap covers the cost.
- **How much they ship.** Enough to cover demand during transit plus two days, counting stock on hand and goods already on the road. The origin keeps a day's demand in reserve.
- **Disruptions.** A disrupted route carries a reduced share, or nothing.

## Disruptions
`disrupt` reduces output or carrying capacity for a period, and every disruption carries its cause. It can target:
- a producer;
- a route;
- every producer at a place;
- one kind of producer at a place (for example the farms).

## Employment and wages
- **Wages.** Producers pay the market wage each day from their own cash.
- **Lay-offs.** A producer lays off workers it cannot pay, or when its goods are not selling.
- **Disruptions.** During a disruption it stands down the workers left idle, and it takes people back on once the disruption ends.
- **The market wage.** It rises when unemployment is under 5% and falls when it is over 15%. It never drops below half its starting level.

## Causes
Each day's record for a market and good holds:
- the movements: produced, imported, exported, demand, sold, shortage, spoiled, stock, and the price before and after;
- the causes: disruptions, storms, short staffing, missing or unaffordable inputs, blocked routes, shortages and gluts.

`explain(market, good)` returns the latest record. Labour records list hires, stand-downs, lay-offs and wage changes.

History is kept for a rolling 120 days.

## Accounts
Each market day is one balanced transaction in the II.9.2 books:
- `world:residents:<market>` pays the owners for what residents buy;
- producers pay `world:labour:<market>`;
- merchants (`business:route-<id>`) pay origin owners and `world:transport`;
- workshops pay for their inputs.

Producers' opening capital comes from `world:issuance`.

## Determinism
The model draws nothing at random. Producers, routes and markets are processed in ID order, and a reload continues the run identically.

## Tests
`tests/markets.test.ts` covers:
- trade flowing from cheap to dear, with balanced books;
- heavy rain on fields and a road: shortages, a price rise at the port, stand-downs with their causes, then recovery;
- a workshop starved of inputs;
- a storm at a watched habitat;
- determinism and reloading.
