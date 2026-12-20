# III.0: Requirements and acceptance audit

**Status: first pass, for the owner's review.** This audit follows III.0 of
the [Phase III plan](README.md). It records a frozen baseline, gives every
design decision a traceable status, and turns the open work into a
prioritized backlog. It signs nothing: no confirmation, exception or
deferral is recorded.

**What this pass could not do.** The plan asks for every decision to be
reviewed against the register's full wording. That text is held privately
by the owner and is not available to this audit. Each decision is therefore
assessed against:
- its register title;
- the crosswalk summary;
- the readings the owner's plan states for decisions 011, 012 and 014.

Each row below is marked accordingly. The full-wording review stays with the
owner.

## Baseline

| Item | Value |
| --- | --- |
| Code | `main` at `dab125c` (PR #90), plus PR #91 (the plan, and a fix for a flaky dashboard test) |
| Runtime | Node 22, TypeScript, SQLite (`node:sqlite`) |
| Tests | 445 pass, 0 fail (`npm test`); type-check clean |
| CI | "Simulation integrity" green, including the 100-year stress run |
| Acceptance | 0 accepted, 0 excepted, 21 awaiting confirmation, 8 partial, 0 failing, 0 with no evidence |
| Blocking open items | II.5 legacy campaign (critical, open); II.4 regional connectivity (high) |
| Canon source register | 0 claims |
| World snapshot schema | version 3 |
| Modules | 40 built-in modules, all at version 1. `core`, `routes` and `knowledge` are required; the other 37 are optional |

**Datasets** (sha256 prefix and size in bytes):

| File | sha256 | Bytes |
| --- | --- | --- |
| `data/biology.json` | `9da472a3b4f1` | 5747 |
| `data/canon-source-register.json` | `2771d8a973a9` | 1280 |
| `data/climates.json` | `fde2b7d65f4e` | 2576 |
| `data/cognition.json` | `5b817a266b0d` | 1677 |
| `data/development.json` | `fad3b426a0de` | 2451 |
| `data/education.json` | `05c70e62404d` | 2423 |
| `data/evolution.json` | `ee00b810a50d` | 2649 |
| `data/goods.json` | `4fcef2f3966b` | 1186 |
| `data/habitat-ecology.json` | `898c491b32db` | 27913 |
| `data/habitats.json` | `f4b288c3864c` | 764 |
| `data/lifecycle.json` | `2f12d34134ad` | 997 |
| `data/occupations.json` | `4f53cda18c2b` | 2 |
| `data/population-dynamics.json` | `7aa7e45cba7d` | 866 |
| `data/property.json` | `6e351eeaa4fe` | 556 |
| `data/region-atlas.json` | `10b97c5c5f07` | 23626 |
| `data/regions.json` | `4f53cda18c2b` | 2 |
| `data/species.json` | `9e7cf90a0647` | 890 |
| `data/tactics.json` | `9a6e680cb952` | 2220 |
| `data/welfare.json` | `954c03f0cbdc` | 796 |

## Changes this audit makes to the ledger

The owner's plan states how three decisions should be read. They are now
recorded as gaps in `acceptance/decision-evidence.json`, citing the plan:
- **011:** the decision prioritizes play through ChatGPT. Browser and
  terminal parity is not enough, and no ChatGPT connection exists yet
  (III.3).
- **012:** the decision permits causally supported AI-proposed events beyond
  route changes. Only route-change grounds are implemented. Broader
  intervention is III.5 work, not an open question about the register.
- **014:** the decision means full owner control of the starting character.
  Two gaps follow:
  - family, qualifications, property and institutional history are not yet
    part of the creation request;
  - campaign policy limits can refuse the owner's chosen circumstances.

  Decision 014 returns from "awaiting confirmation" to "partial".

## Decision status

"Awaiting confirmation" means the cited tests pass and no gap is known
against the summaries. It is not a confirmation. As the plan says, those
decisions need the same full-wording review as the ones with gaps.

| ID | Title | Status | Tests | Known gaps | Phase III milestones |
| --- | --- | --- | --- | --- | --- |
| 001 | Collaborative AI Game Master | partial | 4 | No real AI provider exercised | III.2, III.3, III.7 |
| 002 | Hybrid World Generation | partial | 5 | Connectivity and settlements unverified | III.4, III.6, III.7 |
| 003 | Grounded Reinterpretation of Pokémon Canon | partial | 5 | Zero verified canon claims | III.4, III.7 |
| 004 | Tiered NPC Intelligence | awaiting confirmation | 4 | none known | III.5, III.6, III.7 |
| 005 | Complete Historical Archive | awaiting confirmation | 7 | none known | III.1, III.2, III.7 |
| 006 | Multigenerational Living World | awaiting confirmation | 4 | none known | III.6, III.7 |
| 007 | Species-Dependent Pokémon Intelligence | awaiting confirmation | 4 | none known | III.6, III.7 |
| 008 | Holistic Life Simulation | awaiting confirmation | 4 | none known | III.1, III.6, III.7 |
| 009 | Hybrid Contextual Resolution | awaiting confirmation | 4 | none known | III.2, III.5, III.7 |
| 010 | Transactional AI Integration | awaiting confirmation | 4 | none known | III.1, III.2, III.3, III.7 |
| 011 | Platform-Independent Architecture | partial | 3 | Local-only; no ChatGPT connection or hosted deployment | III.3, III.7 |
| 012 | Emergent Storytelling with Controlled Narrative Intervention | partial | 4 | Only route-change grounds; broader causal events needed | III.5, III.7 |
| 013 | Variable Temporal Resolution | awaiting confirmation | 4 | none known | III.5, III.6, III.7 |
| 014 | Fully Customized Character Creation | partial | 8 | Family, qualifications, property and history not in the creation request; policy limits can refuse owner choices | III.3, III.6, III.7 |
| 015 | Dual Information Modes | awaiting confirmation | 5 | none known | III.2, III.3, III.7 |
| 016 | Modular Simulation Framework | awaiting confirmation | 4 | none known | III.3, III.4, III.7 |
| 017 | Selective AI Reasoning | awaiting confirmation | 3 | none known | III.2, III.5, III.7 |
| 018 | Canon Integrity and Controlled Revision | awaiting confirmation | 4 | none known | III.1, III.2, III.4, III.5, III.7 |
| 019 | Dynamic Social Networks | awaiting confirmation | 4 | none known | III.5, III.6, III.7 |
| 020 | Interconnected Economic Simulation | awaiting confirmation | 5 | none known | III.5, III.6, III.7 |
| 021 | Hierarchical Geography and Spatial Simulation | partial | 5 | Travel network illustrative, not sourced | III.4, III.6, III.7 |
| 022 | Integrated Pokémon Biology | awaiting confirmation | 5 | none known | III.4, III.6, III.7 |
| 023 | Contextual Tactical Simulation | awaiting confirmation | 4 | none known | III.4, III.6, III.7 |
| 024 | Evidence-Based Scientific Research and Discovery | awaiting confirmation | 4 | none known | III.5, III.6, III.7 |
| 025 | Interconnected Institutional Simulation | awaiting confirmation | 5 | none known | III.5, III.6, III.7 |
| 026 | Contextual Companionship and Domestication | awaiting confirmation | 4 | none known | III.6, III.7 |
| 027 | Structured Legacy Campaign Import | partial | 5 | Real legacy campaign not imported | III.1, III.7 |
| 028 | Continuous Simulation Validation | awaiting confirmation | 4 | none known | III.1, III.2, III.3, III.7 |
| 029 | Iterative Vertical Development | awaiting confirmation | 4 | none known | III.1, III.3, III.6, III.7 |

Full-wording review: **pending (owner)** for all 29.

## Findings beyond the ledger

1. **Two empty, unused datasets.** `data/occupations.json` and
   `data/regions.json` hold empty lists. No code reads them; they date from
   the first commit. Recommendation: remove them, or fill them as part of
   III.4's schemas.
2. **Flaky test fixed.** The dashboard privacy check could fail when a
   random entity ID happened to contain a hidden balance's digits. It now
   ignores IDs (PR #91).
3. **Draft exceptions are partly stale.** The drafts for 011 and 012 predate
   the owner's readings:
   - the 011 draft argues "local-only by design", but ChatGPT play is now a
     stated priority;
   - 012 is now scoped work for III.5, not a wording question.

   The drafts remain unsigned. The owner may withdraw them.
4. **Several engine systems have no player action.** The gateway covers
   travel, jobs, companion care, surveys, research submission, dialogue,
   routines, waiting and creation. Education, careers, property and finance,
   organizations and family life run in the engine, but a player cannot act
   on them through the gateway. The plan's III.2 gateway inventory should
   list each missing operation.

## Prioritized backlog

Ordered by release target. Within each target, items are listed by
dependency.

### Local development preview

Ready now. The tests pass, and the known limitations are stated in the
acceptance report and in this audit.

### Version 1.0 candidate (blockers)

| Item | Milestone | Needs |
| --- | --- | --- |
| Import the real primary legacy campaign | III.1 | The six source documents; owner approval of reconciliation |
| Real AI provider behind `ProviderChain`, with recorded-response tests | III.2 | Provider choice (P3-D003); a credential for live runs only |
| Fresh-conversation continuation of the imported campaign | III.1 + III.2/III.3 | Both of the above |

### Integrated regional pilot (blockers)

| Item | Milestone | Needs |
| --- | --- | --- |
| Gateway operations for education, careers, property and finance, organizations and family life | III.2 | None; can start now |
| Owner-authored family, qualifications, property and history in character creation (014) | III.3 / III.6 | Owner review of 014's full wording |
| Regional data schemas and a validated pilot dataset | III.4 | Pilot region choice (P3-D007); the owner's codices |
| Multi-domain causal events (012) | III.5 | None to start; event families agreed with the owner |
| A populated pilot region that runs a season cleanly | III.6 | III.4 and III.5 |

### Full living-world release (blockers)

| Item | Milestone | Needs |
| --- | --- | --- |
| ChatGPT connection and the chosen deployment (011) | III.3 | Feasibility check; access model (P3-D004) |
| Verified canon claims (003) and a sourced travel network (002, 021) | III.4 | Primary sources |
| Owner review and confirmation of all 29 decisions | III.7 | The owner |
| Long-horizon and real connected campaign evidence | III.7 | All of the above |

### Later enhancements (not blocking)

- Expanding the pilot to the remaining regions through reviewed data packs
  (III.6).
- The second legacy campaign as a supplemental import (III.1, if approved).
- Remote audiences beyond the owner (III.3, P3-D004).

## Recommended next steps

Following the plan's sequence:
1. **The owner:**
   - reviews this audit and the full wording, especially of the 21
     "awaiting confirmation" decisions;
   - answers P3-D001 to P3-D010.
2. **Start III.2 locally, with no credential needed:**
   - the gateway coverage inventory and the first missing operations;
   - recorded-response fixtures;
   - a provider adapter that runs live only when a key is configured.
3. **Start III.4 data contracts:** schemas and validation for regional data
   packs, ahead of any sourced claims.
4. **Start III.1's private inventory** as soon as the documents are supplied.
