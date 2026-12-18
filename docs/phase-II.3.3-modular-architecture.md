# Phase II.3.3 — Versioned simulation modules

## Module contract

`engine/modules.ts` defines a trusted catalog of module declarations:
stable ID, exact supported version, required/optional status, dependencies
(with required versions), and owned event namespaces. The resolver validates
the catalog itself for duplicates, unknown dependencies, version mismatches,
cycles, and overlapping event prefixes, then validates the campaign's enabled
module manifest and returns deterministic dependency order.

| Module | Version | Required | Direct dependencies |
| --- | --- | --- | --- |
| core | 1 | Yes | — |
| routes | 1 | Yes | core |
| knowledge | 1 | Yes | core |
| human | 1 | No | core |
| relationships | 1 | No | core |
| ecology | 1 | No | core |
| wildlife | 1 | No | ecology |
| economy | 1 | No | core |
| companions | 1 | No | economy |
| jobs | 1 | No | economy |
| research | 1 | No | wildlife |

Core covers entity registry, time, random state, events, action resolution,
canon, persistence and gateway contracts. Route and knowledge infrastructure
remain required because the current core travel and player-context interfaces
depend on them. Future optional systems (e.g. weather, combat, education,
politics and demographics) must declare their own implementation and
dependencies before installation; empty scaffolds are not enabled modules.

## Configure a new campaign

The configuration is a versioned manifest of **enabled** module IDs and their
exact version pins; omitted optional modules are disabled. The default new
campaign explicitly records all supported modules.

```ts
import { createModuleManifest } from "./engine/modules.js";
import { WorldState } from "./saves/worldstate.js";

const world = new WorldState({
  name: "A small field station",
  startDate: "2030-01-01T00:00:00Z",
  configuration: {
    modules: createModuleManifest(["ecology", "wildlife", "research"])
  }
});
```

This profile includes the required core, routes and knowledge plus the three
listed optional systems. It excludes economy, companion care, delivery jobs,
NPC routines and relationship/promise mechanics. It can still run deterministic
travel, dialogue and waiting, and collect wildlife survey evidence. Use
`createModuleManifest([])` for core-only play. Selecting research without
wildlife (or wildlife without ecology) raises a clear configuration error
rather than silently enabling a dependency.

`world.getModuleManifest()` returns a detached effective configuration.
`world.isModuleEnabled(id)` checks a feature and `world.optionalModule(id)`
returns its typed instance or undefined. The original typed system accessors
fail clearly when invoked for disabled systems, rather than pretending the
module has empty or successful state.

## Runtime and persistence

- Only enabled optional systems initialize; their factories run in dependency
  order. Existing core action validation denies disabled surveys and care,
  and movement skips companion-follow hooks when companions are disabled.
- Events in a disabled module namespace cannot be registered, scheduled or
  restored, including history. Custom non-reserved event names remain
  supported by the existing trusted event API.
- A disabled module's persisted state and conflicting action history are
  rejected at restore rather than silently discarded. Entity classifications
  and authored profile metadata can still exist as inert data.
- The gateway denies unsupported intents and omits disabled choices and
  module-derived records (including wallet balances) from model context.
  No model or player operation can switch a module during ordinary gameplay.
- Checkpoints include the campaign's manifest. Ordinary commits cannot change
  its effective selection or erase an explicit manifest. Forks inherit their
  selected checkpoint and separate campaigns can select different profiles.
- Legacy snapshots without a manifest retain their original bytes/representation
  and use the historically enabled module set. No data is dropped.
- Saltmarsh Expedition remains a full-module scenario. Its existing campaign
  mechanics are not designed to work with disabled modules; it refuses an
  incompatible profile instead of weakening its rules.

This milestone defines and enforces configuration at campaign creation and
reload. It is **not** a plugin downloader, arbitrary executable extension
loader, hot-swap feature, module-state migration engine or user-facing campaign
creation interface. Version upgrades and mid-campaign changes will require
explicit migration policies and associated audit/compatibility tests.

## Verification

The tests exercise catalog and dependency failures, core-only gameplay with
disabled systems absent, enabled economic/ecological functionality, blocked
disabled event and action data, immutable manifest copies, legacy exact
restore, separate campaigns, gateway choices/rejections, commit protections
and branch inheritance. All pre-existing gameplay and retcon tests remain
in the regression suite.

Next: II.3.4 — player-defined routines with explicit permission and safe stops.
