# Phase II.9.6 — Nine-region autonomy

Roadmap: *Independent simulation cadences for regional weather, ecology, markets and institutions.* Consequence: *other regions advance without player involvement.*

The climate profiles (`data/climates.json`) are original design data ("living-world-design-register"). No canon claims are added, and the tests use synthetic places.

## Regions

`world.regions.register({ id, rootId, climate, cadence? })` makes a top-level place one of the world's regions and gives it a climate profile. The world holds at most nine. Everything below the root place belongs to that region, read with `regionOf(place)`. The region the player is in is the **focus** (`focus()`).

## Cadences

| | Focus region | Remote region (default, settable per region) |
| --- | --- | --- |
| Weather readings | every 6 hours | every 24 hours |
| Ecology (wild populations) | daily | weekly |
| Markets | daily | weekly |
| Institutions (standing-order reviews) | daily | weekly |

`setCadence(region, { weatherHours, ecologyDays, marketsDays, institutionsDays })` changes a region's remote cadence. Places outside any registered region step daily, as before.

**Catch-up, not skipping.** A remote region's markets and wild populations are not thinned out. They wait, then catch up day by day, each day dated as it was, with one balanced accounting transaction per market day. The results are identical to stepping daily: the tests compare a weekly region with a daily copy record for record. Some things must step together:

- markets joined by routes form a trading bloc;
- habitat sites joined by migration form a group.

Each bloc or group steps on the finest cadence among the regions it touches. `sync(region)` brings a region up to the last midnight on request. A region the player enters is brought up to date within the hour, and the region left behind goes remote. Before reviewing a standing order, an institution brings that order's market up to date.

## Weather

Each day's rain and temperature come from the world seed, the region and the date, within the climate's monthly rain, rain chance and temperature range. They are fixed, so `outlook(region, days)` shows days that will happen. The focus region gets readings for 6-hour blocks that add up to the day's total. A remote region gets one reading for the whole day. Readings are kept for 120 days (`weather(region)`).

## Floods: the traceable chain

When a day's rain reaches the climate's heavy-rain mark, the region floods, and every effect names the rain:

1. **Farmland** at each market in the region produces less for several days (more rain, harder and longer), with the cause "Heavy rain in Delta Lowlands (53.8 mm) flooded farmland".
2. **Roads** out of the region's markets close for about half as long.
3. **Watched habitats** in the region are disturbed. Wildlife leaves for linked sites with room. A producer working a disturbed habitat runs at 50%, with the cause "Delta Mudflats disturbed (flooding after heavy rain in Delta Lowlands)". The markets read disturbances of any kind this way.

From there the II.9.3 market rules take over: shortages, price rises and stand-downs, each with its cause. A II.9.5 standing order can then respond within its government's jurisdiction. `floods(region)` lists each flood and its effects.

## Phase II.9 exit gate

The exit test (`tests/regions.test.ts`) runs nine regions with the player in one of them. In a remote monsoon region:

- heavy rain floods habitat, farmland and the road;
- fish and grain output fall, with causes naming the rain and the habitat;
- grain at the port rises above 1.5× normal, and farm workers are stood down;
- the provincial government's standing order enacts a price cap, logged with the price reading, which stops at the provincial border.

Meanwhile every region has weather and markets that advanced without the player, and the accounting audit balances.

## Persistence

Regions, readings, floods and the last focus are saved under `regions`. Markets and populations save how far each market and site has stepped, and standing orders save when each was last reviewed. A reloaded world continues exactly as the original would have.
