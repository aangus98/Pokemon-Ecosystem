# Phase II.4.2 — Permanent nine-region geography

## Implementation
`data/region-atlas.json` contains nine region identities and **94 representative settlements** (103 geographic nodes total). `engine/geography.ts` validates the complete hierarchy, prevents invalid parents/cycles/duplicate sibling names, and provides region ancestry, child enumeration and stable ID resolution. The seed produces persistent `LOCATION` entities under the engine's existing containment model; it does not create arbitrary routes, transport costs, businesses, encounters, permissions, or a player character.

### Important source distinction
The region and settlement names are **editorial reference candidates**, not claims independently verified against a particular game revision, episode, or source digest. This matches II.4.1's source policy: the seed does not automatically tag those places as `CanonOrigin:foundation` or assign official verification. The familiar names allow the nine-region structural model to be implemented now; individual source claims can be reconciled and promoted only through the separate trusted adoption process. The 94 entries are a **starting subset**, not a complete or definitive settlement atlas.

### Hierarchy and identity
Each region has a stable namespace ID such as `region:sinnoh`; settlements use namespaced IDs such as `settlement:sinnoh:sandgem-town`. `atlasEntityId()` turns these conceptual IDs into deterministic engine entity IDs. Parent references always use IDs, never display names; equal names in different regions can coexist. Geographic identity must survive moving between saves, different campaigns, and timeline forks.

`validateAtlas()` checks the nine required region roots, version compatibility, unique conceptual IDs, valid nested parent references, acyclic containment, sibling name collisions and habitat metadata. `seedAtlas()` requires a new world with empty geography, preflights all entities, and seeds in parent-before-child order. Existing saves and Saltmarsh Expedition are not seeded or rewritten.

### Original locations
`addOriginalPlace(world,{parentId,slug,name,kind,habitatProfileId?})` lets **trusted campaign initialization or approved creation code** add new nested settlements, landmarks, and habitats under existing active places. It checks same-parent collisions, deterministic ID reuse and hierarchy validity before registering. It does **not** grant the model or an unapproved player action the ability to create remote places or mutate existing geography. Established names and locations are protected by the canon/persistence guards; changing them requires the correction workflow.

### Verification
Tests cover all nine regional roots, ancestry and region queries, 103 initial nodes, stable IDs, nonexistent parent/cycle/duplicate rejection, atomic preflight, original settlement persistence, SQL checkpoint load, fork isolation, and the distinction between reference candidates and verified foundational canon.

### Next: II.4.3
Transportation infrastructure will attach validated travel routes, access restrictions and costs to these persistent place IDs. Routes should not be inferred from containment alone or from aesthetically placed towns. Regional connectivity, distances, terrain, coastlines and official geography detail remain subject to staged verification.
