# Phase III — Integrated gameplay, world content and release acceptance

**Draft v0.2 | December 20, 2026 | Awaiting product-owner approval**

> **Repository copy.** This is the owner's revised plan (v0.2), adopted as the
> Phase III plan. Private details are left out of this public copy: legacy
> character names are replaced by "primary legacy campaign" and "second legacy
> campaign", and links to private documents are replaced by their titles. The
> plan is otherwise unchanged.

This revision builds on Claude's Phase III draft (Pokemon-Ecosystem PR #91), retaining its six milestones and their identifiers. It adds III.0 (requirements audit) and III.7 (integrated campaign validation), clarifies release gates and strengthens the plan against the full approved design register. The proposals below do not alter the 29 approved requirements, authorize exceptions, or represent implemented work.

> **III.0 status:** the first audit pass is in
> [III.0-requirements-audit.md](III.0-requirements-audit.md).
>
> **III.2 status:** gateway coverage is tracked slice by slice in
> [III.2-gateway-coverage.md](III.2-gateway-coverage.md). Slices so far add
> learning (III.2.1) and shop purchases (III.2.2). No provider adapter yet: the first provider (P3-D003) is undecided.

## 1. Baseline and purpose

Phase I established the working simulation. Phase II implemented the post-MVP roadmap through II.11. Phase III should turn those foundations into a reliable, populated, AI-driven RPG that can be played repeatedly across sessions and clients.

Reported baseline from PR #91 and the repository documentation:
- All Phase II.1–II.11 numbered implementation milestones merged.
- 445 passing tests reported in the draft PR; 100-year stress run reported passing in CI.
- 22 of 29 design decisions await owner confirmation; seven have known gaps. No confirmations, exceptions or deferrals are recorded in the baseline documentation.
- The real legacy campaign import remains unaccepted. The tested pipeline used synthetic source documents.
- The AI gateway and browser/terminal clients exist, but the gateway remains local-only and real AI provider operation is unproven.
- The foundational canon register contains zero verified claims; seeded settlements and travel distances are not a complete sourced world.
- The original design register ends with the approved 29 decisions; Phase III scope and ordering are new proposals.

**Governing principle:** the AI creates, the engine validates, the database remembers. The player exclusively controls their character's actions, speech and consequential commitments.

### Release definitions

| Target | Required evidence |
| --- | --- |
| Local development preview | Existing tests pass, known limitations clearly stated, no claim of full acceptance. |
| Version 1.0 candidate | The real primary legacy campaign imported, authorized corrections recorded, connected AI resumes the same established campaign in a fresh conversation, with correct history and no invented facts. |
| Integrated regional pilot | A deliberately bounded region supports actual character creation, recurring work, training/care, education, research, social activity, travel, interruptions and reload through connected play. |
| Full living-world release | All 29 decisions have sufficient current evidence or specifically approved exceptions, no unresolved release-blocking items, regional coverage matches approved scope, and operational and campaign acceptance gates pass. |

A local preview, a successful legacy import, a regional pilot and full release are distinct. An exception or deferral may narrow a release only with explicit owner approval; it does not mark the missing functionality complete.

## 2. Phase III milestone overview

| ID | Milestone | Primary dependencies | Gate |
| --- | --- | --- | --- |
| III.0 | Requirements and acceptance audit | Register v1.0, current main, ledger | Owner-reviewed requirements and prioritized backlog |
| III.1 | Legacy campaigns | Private source documents, reconciliation approval; III.2 for final AI-connected gate | Actual primary-campaign continuity; optional second-campaign import |
| III.2 | Real AI game master | Provider configuration, local gateway | Validated real-provider play and replay |
| III.3 | Connected gameplay | III.2; chosen deployment/access model | Fresh ChatGPT session and remote client continuity where supported |
| III.4 | Grounded world data and geography | Source and original-data policies | Provenanced playable regional dataset and routes |
| III.5 | Emergent storytelling | Engine state, III.0 audit; III.2 for AI interventions | Causal events across approved domains, without forced drama |
| III.6 | Regional population and content | III.4 schemas, III.5 events, simulation modules | Integrated regional pilot and rollout plan |
| III.7 | Acceptance and sustained gameplay | Relevant preceding milestones | Documented campaign evidence, release decision |

### III.0 — Requirements and acceptance audit (new)

**Goal:** distinguish a code milestone, automated evidence, real connected gameplay and owner acceptance.

- Freeze a baseline commit, module manifest, dataset versions and recorded test output; rerun build, typecheck, tests, acceptance and diagnostics.
- Review the full wording of all 29 decisions against current data, engine, public gateway operations and client workflows. Keep the evidence ledger as the authoritative status record.
- Enumerate missing cases, severity, dependencies, proposed milestone, and exact evidence needed. Review both the 22 decisions with no known gaps and the seven with gaps; do not assume the former are already confirmed.
- Specifically review Decision 014's full-control mandate: owner-authored attributes, skills, wealth, family, qualifications, property, companions and history without mandatory point-buy or arbitrary universal wealth caps. Policy limits must not quietly replace the owner's chosen starting circumstances.
- Decision 012 explicitly permits causally supported AI-proposed events beyond route changes. Treat broader intervention support as work to scope, not an unanswered question about the register.
- Decision 011 prioritizes ChatGPT play; browser/terminal parity alone does not satisfy that intended experience.
- Leave any exceptions, confirmations and risk deferrals unsigned until the owner reviews them.

**Exit gate:** every requirement has a traceable status, evidence and open-item disposition; no invented sign-offs. A prioritized backlog distinguishes release blockers from later enhancements.

### III.1 — Legacy campaigns and Version 1.0 candidate

**Goal:** preserve established player lives and make the real continuity test possible.

1. Privately inventory the six primary-campaign source documents, hash and archive immutable originals, identify missing sources and record discrepancies.
2. Extract identities, dialogue, milestones, calendar, scientific observations, finances, transactions, possessions, custody, welfare, skills, commitments and relationships with exact provenance.
3. Reconcile aliases, conflicting dates and balances; submit consequential corrections and mechanical conversions to the owner for review. Unknown facts remain unknown.
4. Dry-run a candidate checkpoint; compare human-readable character sheet, journal, account statement and calendar to sources.
5. Activate only after approval. Exercise travel, work, companion care, research and interrupted routines; save and resume in both clients.
6. Complete the real-provider, fresh-conversation continuation once III.2/III.3 support it. An imported local save alone is not Version 1.0 acceptance.

**Additional recommended pilot, subject to owner approval:** a second legacy campaign: a character with a woodworking business, municipal work, education, mentorship, scheduled contracts and a companion's care and training. Import separately only from supplied campaign records, not remembered anecdotes. Keep the two campaigns in isolated timelines and campaigns.

**Exit gate:** the primary campaign's actual comparisons and fresh-session continuation pass, with explicit unresolved facts, exactly-once transactions and no hidden-state leaks. The second campaign is a supplemental integration exercise, not a substitute for the primary one.

**Addresses:** 005, 008, 010, 018, 027, 028, 029; II.5 critical item.

### III.2 — Real AI Game Master

**Goal:** natural-language roleplaying against authoritative state.

- Implement the first provider behind the existing provider-neutral reasoning interface and ProviderChain; preserve engine ownership of time, checks, effects, canon and player authorization.
- Define the action pipeline: retrieve player-visible context and relevant evidence; interpret declaration; propose a supported intent; show stakes/approval when required; validate/commit atomically; narrate only committed facts. Free dialogue and descriptions must not invent consequential facts.
- Inventory gateway coverage for ordinary activity, dialogue, education, employment, research, companion care, combat, property, creation, schedules and long time skips. Expose missing validated domain operations in small vertical slices; no generic arbitrary state-write endpoint.
- Use stable IDs, bounded retrieval, context digests, evidence references, explicit uncertainty, structured results and provider-independent errors.
- Handle ambiguity, invalid output, refusals, timeouts, retry, cancellation, provider replacement and stale approvals. A failed model call cannot mutate state, consume game RNG or advance the clock.
- Add model-cost budgets/limits, selective reasoning, secret storage, sanitized logs and recorded-response fixtures. Live calls are opt-in and require configured credentials; keep CI offline and deterministic. Do not commit prompts containing private records or secrets.
- Keep locally generated choices and deterministic actions usable when the provider is unavailable.

**Exit gate:** real-provider smoke tests plus replayable fixtures cover ambiguous actions, multi-turn dialogue, interrupted travel, pending approvals, research, care, retries, provider swap and hidden information. Source-grounded narrative is compared with committed outcomes. Costs and latency are measured, not assumed.

**Addresses:** 001, 005, 009, 010, 015, 017, 018, 028.

### III.3 — Connected gameplay and secure deployment

**Goal:** access one authoritative campaign across sessions and appropriate interfaces; no duplicate engines.

- Verify feasible ChatGPT connection methods first (supported connector/tool transport and authentication), then choose a reviewed integration. Do not assume that a ChatGPT subscription grants API credits or that a hosted MCP/HTTP endpoint is automatically connectable.
- Decide whether deployment is local, private remote or invite-only. Default to local loopback until reviewed; public access is a separate scope decision.
- For remote use: encrypted transport, authenticated scoped roles, campaign/tenant isolation, secret management, request validation, throttling, session expiry/revocation, and secure recovery suited to the chosen audience.
- Extend the existing browser client with player-authored character creation, contextual action entry, actionable calendar and commitments, character/companion dashboards, finances, journal, known geography, pending decisions and explicit approval. Use API contracts; no client-owned rule calculations or hidden-state leakage.
- Apply existing backup, restore, audit, migration and monitoring capabilities to the actual chosen deployment. Revisit SQLite concurrency and durability limits before considering a storage migration; do not replace persistence speculatively.
- Keep credentials, private campaign source documents and administrator views off client-facing surfaces.

**Exit gate:** a real connected AI session, remote browser where enabled and terminal client operate the same campaign revision protocol. A fresh AI conversation reconstructs state solely from engine records; conflicting writes fail safely; a hosted backup restores the same pending decision. If ChatGPT connectivity cannot be verified, record the limitation and retain the gate rather than claiming success.

**Addresses:** 001, 010, 011, 014, 015, 016, 028, 029.

### III.4 — World codices, provenance and spatial simulation

**Goal:** convert the owner's existing codices and original worldbuilding into validated, reusable world data rather than isolated documents.

- Inventory the existing regional, species, economy, world and geography documents. Identify what is authoritative, original, reference-only, incomplete or contradictory; preserve provenance and source versions.
- Define schemas and import validation for regions, settlements, districts, properties, buildings, habitats, species biology/cognition, institutions, route links, economic baselines, calendars and jurisdiction. Retain stable identities; never silently overwrite campaign-specific history when foundation data changes.
- Distinguish verified facts, grounded interpretations, original worldbuilding, and unresolved material. Keep source-specific claims scoped and cite exact evidence; use original, authorized assets and worldbuilding rather than reproducing existing game assets or levels.
- Realistic travel scale is a design variable where canon does not establish distances. Record assumptions, units, topology, terrain, mode, schedules, costs, closure and welfare constraints; never relabel an inferred or designed distance as verified official fact.
- Validate cross-dataset references, duplicate IDs, route reachability, impossible connections, resource constraints, seasonal habitat compatibility and missing critical fields. Version datasets with an explicit upgrade and campaign pinning strategy.
- Define the owner's target coverage for the nine regions and any original extra region separately. Do not equate one sampled route or a list of settlements with a complete regional network.

**Exit gate:** one reviewed regional dataset passes validation and drives actual travel, ecology, known-location displays and institutional activity. The complete nine-region gate requires agreed coverage and documented status for every region; unresolved claims remain labeled, not silently filled.

**Addresses:** 002, 003, 016, 018, 021, 022, 023; II.4 connectivity and provenance items.

### III.5 — Emergent storytelling and bounded intervention

**Goal:** stories emerge from independently simulated people, institutions and environments.

Decision 012 permits AI-proposed events supported by existing circumstances; examples include ecological, personal, economic, political, scientific, cultural, environmental, institutional, criminal and extraordinary events. These categories are proposed examples, not a mandate to implement each at identical depth.

- Define event proposal families, allowed cause records, eligible affected entities, scope/authority, due time, constraints, consequences, resolution/redress paths and notice rules.
- Implement deterministic causal event creation first; selectively escalate ambiguous or creative opportunities to AI.
- Apply validation, deduplication, revision guards and ledger provenance. AI cannot retroactively alter the cause, invent a disaster to force a storyline, or choose the player's response.
- Distinguish trusted validation/authorization of world events from explicit player approval of their own consequential choices. Independent NPC affairs should unfold without asking the player to authorize every autonomous activity.
- Prioritize observable consequences and plausible delivery of information; private events may resolve before the player learns of them. Support quiet days, refusal, expiry, competing parties, and unresolved outcomes.

**Acceptance scenarios:**
- Rain damages infrastructure and disrupts deliveries; market prices and repair contracts respond to recorded conditions.
- A supervisor's existing duties create an appointment conflict; they send a plausible notice and offer an alternative.
- A scientific team discovers an actual pattern, submits a claim, receives review and lets competing researchers replicate it.
- A welfare problem interrupts an appropriate routine; care, work and commitments respond without forced participation.
- A model proposes an unsupported sensational event; validation rejects it without modifying time or state.

**Exit gate:** each agreed event family has a positive, refusal/expiry and replay test. Multi-system effects are observable only through player knowledge. Quiet periods need no artificial drama.

**Addresses:** 004, 009, 012, 013, 017, 018, 019, 020, 024, 025.

### III.6 — Regional population and integrated vertical pilot

**Goal:** a region that operates as a coherent society, not just a set of static locations.

- Recommend one bounded pilot region (Kanto, if owner-approved) while real primary-campaign continuity in Sinnoh proceeds independently. These are proposals, not an approved regional order.
- Author founding households, persistent significant NPCs, demographic cohorts, recurring occupations, employers, schools, public services, research/health institutions, producers, trade, market demand, legal institutions and wildlife populations with sensible baseline assumptions.
- Use existing variable simulation fidelity; aggregate background populations while preserving stable identities and significant history for promoted individuals. Avoid creating hundreds of thousands of detailed AI agents.
- Link households to jobs and resources, establishments to ledgers and supply networks, ecology to weather and habitat, and law to relevant institutional powers.
- Build reusable region data packs and validation; expand selected places locally under canon constraints. Regional gameplay starters are examples, not the upper bound of player freedom.
- Test an ordinary week, an interrupted day, one season, then a full year with multiple professions and welfare/market constraints.
- Develop a region-by-region rollout with explicit coverage for settlements, connections, habitats, professions, institutions and essential services. Permit original local expansion without inventing permanent connections or rewriting existing canon.

**Exit gate:** a pilot character can create an unrestricted owner-authored profile, live/work/study, care for a companion, pursue independent projects, travel, interact socially and respond to disruptions. A season advances with balanced accounts, coherent schedules, plausible welfare, no identity loss and no diagnostic findings. Expansion milestones depend on the approved coverage checklist, not on superficial region count.

**Addresses:** 002, 004, 006, 007, 008, 013, 014, 019–026, 029.

### III.7 — Sustained gameplay, acceptance and release (new)

**Goal:** prove the original product vision with actual gameplay, not only component tests.

| Test horizon | Acceptance focus |
| --- | --- |
| One day | Natural-language actions, feasibility, dialogue, authorization, clock and knowledge boundaries |
| One week | Work, appointments, care, learning, budgets, interrupted routines |
| 30 days | Longitudinal history, relationship development, education, research, market consequences |
| One year | Seasonality, institutional changes, ecology, coherent calendar, recurring commitments |
| Ten years | Careers, organizations, family transitions, succession and protected archive |
| 100 years | Deterministic stress, resource bounds, chronology, identities and balanced accounting |

Use synthetic fixtures for deterministic tests and private real campaigns for reviewed integration evidence. Record test commit, data pack version, provider/configuration where relevant, method and actual outcome. Do not publish private dialogue or full campaign records in the public repository.

- Run real fresh-conversation tests: retrieve an old promise, distinguish similarly named NPCs, discover a missed appointment, resume after an interruption, and reconcile finances.
- Test model failure/replacement, stale and duplicate writes, rollback, forks, save migration, disaster recovery, and player/admin isolation.
- Verify every design decision's acceptance rationale against the original register, including exceptions and deferrals. Maintain a human-reviewed release checklist and stop if critical invariants fail.

**Exit gate:** passing current regression and long-horizon tests, reviewed real connected gameplay evidence, successful restore, no unresolved blocking items and owner-authorized acceptance/exception decisions. If a gate is deferred, label the actual release scope and missing capability; never call the gap closed.

**Addresses:** all 29, especially 005, 010, 011, 018, 027–029.

## 3. Recommended delivery sequence

Milestone identifiers are stable for discussion; their execution order can overlap.

1. Start with III.0. No approvals assumed. Establish the precise backlog on current main.
2. Start III.2 locally and III.1's private source inventory in parallel when materials/configuration are ready. While live credentials are unavailable, improve gateway coverage and recorded-response tests.
3. Begin III.4 data contracts and approved pilot dataset; sources must be supplied or verified before particular claims are published, not before schema work.
4. Integrate III.5 using real state and III.6's first bounded community. Use player-facing vertical slices rather than waiting for every subsystem or regional pack to be complete.
5. Deliver III.3 in increments, verify ChatGPT integration feasibility early, and choose remote deployment only with an approved access model.
6. Finish III.1's real connected continuation gate as soon as available; perform III.7 testing continuously, then return to full coverage.
7. Expand the pilot to remaining regions through separately reviewed packs, then run the complete release gate.

Each implementation PR must state scope, affected decision IDs, migration impact, test evidence, known gaps and exit gate status. Preserve deterministic tests/CI, pinned dataset and module versions, auditable consent, and rollback paths. Use the existing codebase rather than building a parallel engine.

## 4. Decisions for the product owner

These are proposals awaiting explicit answers; approval of this planning document is not approval of every item.

| ID | Decision | Recommended starting direction |
| --- | --- | --- |
| P3-D001 | Overall development approach | Integrated vertical development, one deep pilot with concurrent continuity work |
| P3-D002 | Acceptance strategy | Review all 29; don't waive critical real-campaign gates to call the full product ready |
| P3-D003 | First AI provider | Choose based on actual ChatGPT integration feasibility, cost, privacy and provider interchangeability; no key required during planning |
| P3-D004 | First deployment audience | Owner-only private play; later invite-only/public as consciously approved |
| P3-D005 | Legacy campaigns and source access | The primary campaign first for acceptance; the second campaign as a supplemental, independently imported pilot |
| P3-D006 | World content and authority | Owner-authored original codices plus explicitly verified references; use honest assumptions for missing distances |
| P3-D007 | First deep regional pilot | Kanto proposed; owner chooses regional priority and expansion coverage |
| P3-D008 | Event intervention and autonomy | Causally constrained multi-domain events; no forced drama or AI control of player decisions |
| P3-D009 | Long-session pacing and presentation | Natural-language play with engine-derived summaries, configurable interruptions, and visible decisions |
| P3-D010 | Release readiness | Actual connected gameplay, separate preview/candidate/full-release gates and owner sign-off |

## 5. Sources and revision history

- Claude's original Phase III proposal: https://github.com/aangus98/Pokemon-Ecosystem/pull/91 (draft, unapproved; six milestones).
- Repository and acceptance documentation: https://github.com/aangus98/Pokemon-Ecosystem (README, acceptance/decision-evidence.json, docs/decision-evidence-map.md, docs/acceptance-exception-requests.md).
- Approved Product Vision and Design Decision Register v1.0 (held privately by the owner).
- Post-MVP implementation roadmap (held privately by the owner).
- Living World RPG Simulation Blueprint, draft 0.2, supplied project source.

**v0.2 changes:** added III.0 and III.7, retained III.1–III.6, corrected Version 1.0's connected-AI acceptance requirement and Decision 012's documented scope, explicitly prioritized ChatGPT feasibility, separated illustrative distances from verified facts, expanded gateway coverage and regional-data validation, and added owner decisions and concrete release gates. The 445-test and acceptance figures are the supplied draft baseline, not an independent test rerun.
