# Phase II.4.3 — Terrain, connections and transportation costs

## Design boundary

The nine-region atlas defines **places, not automatically passable edges**. This milestone adds an explicitly authored, directed transportation overlay. A settlement's parent region does not imply that any other settlement can be reached, or determine distance or fare. Do not claim these estimated values are official Pokémon geography.

`engine/transport.ts` accepts authored connections between existing locations/habitats. Each connection declares distance in simulated kilometers, terrain, mode, fare in whole coins and whether the reverse edge exists. Time is deterministic:

```
ceil(distanceKm / modeSpeedKmH * 3600 * terrainMultiplier)
```

Modes: walking, bicycle, road vehicle, rail, ferry. Terrain: road, forest, mountain, coast, sea, urban. Authoring checks reject invalid pairings such as walking across open sea, incompatible vehicles, zero or nonfinite distances, negative fares and paid links without an economy module. The configured values are **simulation parameters** and must be reviewed when more geographically accurate sources become available.

## Authorization and fares

- Free links remain compatible with existing `travel` and deterministic engine travel. Paid links are intentionally excluded from `RouteNetwork.getDuration`, which blocks ordinary player gateway travel and player routine shortcuts.
- Paid boarding requires a separate `travel_transport` player intent containing only `destinationId` and `mode`. The trusted engine derives origin, route, duration, fare, current accessibility and wallet affordability.
- Boarding charges the fare **once at the start of the approved journey**, on detached simulation state. A committed interruption retains the fare as a non-refundable boarding charge; continuation does not charge again. An infeasible or failed database commit publishes no fare deduction. The existing command receipt prevents duplicate charges on retries.
- The route's open/closed status is governed by the existing `routes.access-change` world events. New transport links are directional unless authored bidirectional. No hidden schedules, fare tables or route availability are disclosed to the model outside authorized player context.
- Internal trusted engine APIs can still declare un-routed movements by design; they are **not safe as a standalone public travel API**. The authenticated player gateway remains the enforcement boundary. Exposing direct engine action creation as an untrusted endpoint would circumvent route cost checks.
- The milestone models direct links. Multi-leg routing, paid tickets/refunds, capacity, weather-specific restrictions, public timetables and transport vendors remain later features.

## Usage

```ts
addTransportConnection(world,{
  originId:portId,destinationId:islandId,
  distanceKm:24,terrain:"sea",mode:"ferry",
  fareCoins:20,bidirectional:true
});
```

The resulting routes are stored in the existing checkpoint route array, so the framework preserves legacy saves, restore/replay and scenario-independent fork snapshots without a database schema migration.

## Verification
Tests cover terrain calculations and invalid combinations; explicit link preflight; walking and ferry options; paid travel through the transactional gateway; no free shortcut, no forged zero-fare request; insufficient funds; snapshot, ledger and fork persistence; and route closure. No unverified map distances or auto-generated intercity routes are introduced.
