# Design decision evidence map

Generated from `acceptance/decision-evidence.json` by `npm run acceptance -- --map`; do not edit by hand.

> Titles and numbering come from the register via the owner's crosswalk, which summarizes each decision but is not its full normative wording. Evidence and gaps are a developer assessment across all phases; each decision is accepted only when the owner confirms it against the register, or approves an exception.

To accept a decision, the owner records a `confirmation` (who and when) on it once the evidence satisfies the register's full wording. A decision with gaps needs the work done or an approved exception first.

## 001 — Collaborative AI Game Master

Crosswalk (Phases II.1–II.5 only): **Partial**, related phases II.2; PRs #26, #28, #30, #32.

Evidence:

- `tests/gateway-contract.test.ts`: AI cannot supply dice, elapsed time, consequences, extra authority or hidden inspection
- `tests/gateway-reasoning.test.ts`: approved AI proposal records the originating bounded context and commits canon only after consent
- `tests/gateway-cross-session.test.ts`: connected clients and independent reasoners resume the same campaign without a duplicate payout or hidden facts
- `tests/operations.test.ts`: AI providers are replaceable: a chain fails over, a different provider continues the same campaign, and none is recorded

Open gaps:

- No hosted AI provider has been exercised: every reasoner in the tests is synthetic, behind the provider-neutral interface.

Owner confirmation: pending.

## 002 — Hybrid World Generation

Crosswalk (Phases II.1–II.5 only): **Partial**, related phases II.4; PRs #39, #40, #41, #44.

Evidence:

- `tests/geography.test.ts`: initial atlas covers nine named regional roots with stable 103 unique geographic identities
- `tests/geography.test.ts`: original settlements nest inside authored regions with durable IDs and established canon history
- `tests/gateway-execution.test.ts`: creation makes a stable local entity, rejects collisions and remote placement, and never grants ownership or access
- `tests/regional-fieldwork.test.ts`: full nine-region starter is grounded in persistent atlas identities without invented network or rewards
- `tests/ii4-closure.test.ts`: organic local generation: a place made in play is local, routeless, and leaves established canon untouched

Open gaps:

- Full nine-region connectivity is not built, and seeded settlements remain unverified reference candidates (II.4 acceptance debt).

Owner confirmation: pending.

## 003 — Grounded Reinterpretation of Pokémon Canon

Crosswalk (Phases II.1–II.5 only): **Partial**, related phases II.4; PRs #39.

Evidence:

- `tests/foundation-sources.test.ts`: official facts require pinned verified primary evidence and cannot derive from campaign prose
- `tests/foundation-sources.test.ts`: biological reinterpretations cite exact inspiration but never masquerade as official rules
- `tests/biology.test.ts`: every species has a coherent profile and no canonical attribute is asserted without verified evidence
- `tests/evolution.test.ts`: bundled processes are documented design and never say what a species becomes without verified evidence
- `tests/tactics.test.ts`: type interactions apply only from verified claims

Open gaps:

- No official claim has been verified yet: the canon source register holds zero claims, so grounded rules rest on original design data.

Owner confirmation: pending.

## 004 — Tiered NPC Intelligence

Crosswalk (Phases II.1–II.5 only): **Later phase**, related phases II.6; PRs #5, #35.

Evidence:

- `tests/tiers.test.ts`: detail follows the player: with them, nearby, in the region, or elsewhere
- `tests/tiers.test.ts`: an official keeps their detail and does the job while the player is far away
- `tests/continuity.test.ts`: every tier change is fingerprinted, and nothing recorded is ever lost
- `tests/phase-ii6-exit.test.ts`: Phase II.6 exit gate

Open gaps: none known.

Owner confirmation: pending.

## 005 — Complete Historical Archive

Crosswalk (Phases II.1–II.5 only): **Substantial**, related phases II.1, II.2; PRs #23, #25, #27, #29.

Evidence:

- `tests/persistence-ledger.test.ts`: command, outcome, rolls, dialogue and state records persist chronologically with correlation
- `tests/persistence-ledger.test.ts`: ledger records and sources reject update, delete and replacement even with direct SQL
- `tests/persistence-phase-one.test.ts`: query imported history by entity, date, event and topic with exact source provenance
- `tests/gateway-execution.test.ts`: approved dialogue preserves exact words without accepting spoken claims as canon
- `tests/ledger-audit.test.ts`: only the repository publishes checkpoints, and every non-root publish goes through the ledgered commit
- `tests/ledger-audit.test.ts`: the audit passes a ledgered campaign and reports a revision published without one
- `tests/phase-ii11-exit.test.ts`: Phase II.11 exit gate: one campaign across browser, terminal and two AI providers, and a restored backup resumes the same pending decision

Open gaps: none known.

Owner confirmation: pending.

## 006 — Multigenerational Living World

Crosswalk (Phases II.1–II.5 only): **Later phase**, related phases II.9–II.10; PRs #25, #36.

Evidence:

- `tests/families.test.ts`: people come of age and grow old on their birthdays, and die at the end of a fated lifespan
- `tests/inheritance.test.ts`: when the player's character dies, the player may choose to continue as an adult descendant
- `tests/century.test.ts`: ten years replayed from a mid-decade save match the original year for year, with bounded books
- `tests/development.test.ts`: development saves and reloads, and history goes on as it would have

Note: CI also runs the 100-year stress run (npm run stress, II.10.5), which is outside the unit-test evidence matched here.

Open gaps: none known.

Owner confirmation: pending.

## 007 — Species-Dependent Pokémon Intelligence

Crosswalk (Phases II.1–II.5 only): **Later phase**, related phases II.6–II.7; PRs #8, #17.

Evidence:

- `tests/cognition.test.ts`: species meet the same stranger differently
- `tests/cognition.test.ts`: Pokémon remember individuals for as long as their species does, and calm down with experience
- `tests/cognition.test.ts`: social species raise the alarm and learn whom to fear from each other
- `tests/cognition.test.ts`: only novel situations for species able to plan go to the reasoner, within a budget

Open gaps: none known.

Owner confirmation: pending.

## 008 — Holistic Life Simulation

Crosswalk (Phases II.1–II.5 only): **Later phase**, related phases II.8; PRs #16, #42, #43.

Evidence:

- `tests/education.test.ts`: skills need both practice and understanding, with diminishing returns and only so many hours in a day
- `tests/careers.test.ts`: applications are screened against requirements, and a job offer is the applicant's to accept
- `tests/psychology.test.ts`: pressing needs shape everyday choices, and are met by them
- `tests/phase-ii8-exit.test.ts`: Phase II.8 exit gate

Open gaps: none known.

Owner confirmation: pending.

## 009 — Hybrid Contextual Resolution

Crosswalk (Phases II.1–II.5 only): **Substantial**, related phases II.2; PRs #26, #28.

Evidence:

- `tests/actions.test.ts`: a consequential d20 check reports its arithmetic and applies the stated outcome
- `tests/gateway-contract.test.ts`: authorization is pure, including approved impossible actions; engine remains feasibility authority
- `tests/gateway-reasoning.test.ts`: reasoning calls are bypassed for routine work and limited to one validated proposal for creative work
- `tests/tactics.test.ts`: terrain shapes movement, reach and the chance to hit

Open gaps: none known.

Owner confirmation: pending.

## 010 — Transactional AI Integration

Crosswalk (Phases II.1–II.5 only): **Substantial**, related phases II.1–II.2; PRs #24, #26, #28, #31.

Evidence:

- `tests/gateway-contract.test.ts`: only an exact trusted approval produces an authorized intent; result does not resolve gameplay
- `tests/gateway-execution.test.ts`: SQLite transaction failure rolls back all effects and retry commits exactly once
- `tests/gateway-http.test.ts`: a new HTTP service instance can use saved approval and return the original receipt without replaying
- `tests/persistence-repository.test.ts`: two connection writers reject stale revision and identical retry never re-applies state

Open gaps: none known.

Owner confirmation: pending.

## 011 — Platform-Independent Architecture

Crosswalk (Phases II.1–II.5 only): **Partial**, related phases II.2; PRs #30, #31, #32.

Evidence:

- `tests/web-client.test.ts`: graphical and terminal clients play one campaign through explicit, digest-bound approval
- `tests/operations.test.ts`: AI providers are replaceable: a chain fails over, a different provider continues the same campaign, and none is recorded
- `tests/phase-ii11-exit.test.ts`: Phase II.11 exit gate: one campaign across browser, terminal and two AI providers, and a restored backup resumes the same pending decision

Open gaps:

- The gateway is loopback-only: no hosted deployment or remote client transport exists yet.
- The owner's Phase III plan (v0.2) states that the decision prioritizes play through ChatGPT; browser and terminal parity alone does not satisfy it, and no ChatGPT connection exists yet (III.3).

Owner confirmation: pending.

## 012 — Emergent Storytelling with Controlled Narrative Intervention

Crosswalk (Phases II.1–II.5 only): **Partial**, related phases II.3; PRs #37.

Evidence:

- `tests/causal-events.test.ts`: only actual completed state transitions can ground a bounded causal proposal; quiet days need none
- `tests/causal-events.test.ts`: NPC handles a grounded event privately, without player interruption or RNG changes; persists once
- `tests/markets.test.ts`: heavy rain on the fields and the road: shortages, price rises and stand-downs, each with its cause, then recovery
- `tests/regions.test.ts`: Phase II.9 exit: rain in a remote region floods habitat and farmland, moves prices and jobs, and its government responds, with balanced accounts

Open gaps:

- The owner's Phase III plan (v0.2) states that the decision permits causally supported AI-proposed events beyond route changes (ecological, personal, economic, political, scientific and more); only route-change grounds are implemented (II.3.5). Broader intervention is III.5 work.

Owner confirmation: pending.

## 013 — Variable Temporal Resolution

Crosswalk (Phases II.1–II.5 only): **Partial**, related phases II.3; PRs #36.

Evidence:

- `tests/timekeeping.test.ts`: a year skipped in one command leaves the world exactly as a year taken a day or a month at a time
- `tests/timekeeping.test.ts`: advancing to the next event stops after a notice for the player, before a decision, or at the next named event
- `tests/regions.test.ts`: a remote region's markets and wildlife wait, then catch up with the same results as stepping daily
- `tests/gateway-execution.test.ts`: approved routines save, perform only selected timed actions, and retry without duplication

Open gaps: none known.

Owner confirmation: pending.

## 014 — Fully Customized Character Creation

Crosswalk (Phases II.1–II.5 only): **Partial**, related phases II.4; PRs #42, #43, #44.

Evidence:

- `tests/character-creation.test.ts`: player can create a freeform non-Trainer human with persistent background and starting place
- `tests/character-validation.test.ts`: explicit review grants bounded assets but does not grant jobs, authority, NPC promises or Pokémon
- `tests/character-validation.test.ts`: arbitrary occupations and backgrounds survive even when benefits are denied
- `tests/inheritance.test.ts`: when the player's character dies, the player may choose to continue as an adult descendant
- `tests/ii4-closure.test.ts`: an established, well-resourced character starts with assets, a credential, an office and a companion that all reload
- `tests/ii4-closure.test.ts`: starting circumstances are flexible: each campaign sets its own budget, and nothing outside it is granted
- `tests/ii4-closure.test.ts`: the creation request sets traits, age, prior learning, appearance and a starting companion within policy, and all of it reloads
- `tests/ii4-closure.test.ts`: attributes and companions outside the campaign policy are refused before anything is created

Open gaps:

- Per the owner's Phase III plan (v0.2), the decision means full owner control of the starting character, with no mandatory point-buy or universal wealth cap. Family, qualifications, property and institutional history are not yet part of the creation request; they come from the trusted campaign initializer.
- Per the same plan, campaign policy limits must not quietly replace the owner's chosen starting circumstances; today a policy limit refuses a request that exceeds it (III.0 review).

Owner confirmation: pending.

## 015 — Dual Information Modes

Crosswalk (Phases II.1–II.5 only): **Substantial**, related phases II.2–II.3; PRs #27, #38.

Evidence:

- `tests/gateway-context.test.ts`: unknown existing entities and nonexistent IDs have identical answers; remote known NPC details remain private
- `tests/diagnostics.test.ts`: privacy and permission audit: model/player cannot inspect hidden NPC records; separate authorized admin can
- `tests/admin-tools.test.ts`: investigation leaves the player's knowledge untouched and reports the world's health
- `tests/psychology.test.ts`: the player sees only an NPC's outward bearing, never its cause
- `tests/dashboards.test.ts`: character, family, finance and timeline dashboards show the player's own records and nothing hidden

Open gaps: none known.

Owner confirmation: pending.

## 016 — Modular Simulation Framework

Crosswalk (Phases II.1–II.5 only): **Substantial**, related phases II.3; PRs #35.

Evidence:

- `tests/modules.test.ts`: versioned catalog rejects required module omissions, incompatible dependency pins, unknown modules and graph cycles
- `tests/modules.test.ts`: minimal campaign has real core gameplay and no disabled service, event handler, action, or fictitious state
- `tests/modules.test.ts`: gateway projects only enabled features and rejects disabled intents; module pins survive commits and forks
- `tests/operations.test.ts`: module upgrades add optional modules through a reviewed, audited revision and never rewrite or remove

Open gaps: none known.

Owner confirmation: pending.

## 017 — Selective AI Reasoning

Crosswalk (Phases II.1–II.5 only): **Partial**, related phases II.2; PRs #30, #32.

Evidence:

- `tests/gateway-reasoning.test.ts`: context assembly bounds serialized UTF-8 bytes, prioritizes focused evidence and does not leak hidden data
- `tests/gateway-reasoning.test.ts`: reasoning calls are bypassed for routine work and limited to one validated proposal for creative work
- `tests/cognition.test.ts`: only novel situations for species able to plan go to the reasoner, within a budget

Open gaps: none known.

Owner confirmation: pending.

## 018 — Canon Integrity and Controlled Revision

Crosswalk (Phases II.1–II.5 only): **Substantial**, related phases II.1–II.3; PRs #22, #33, #34.

Evidence:

- `tests/corrections.test.ts`: exact player-authorized correction preserves original identity, historical checkpoints, dependencies and receipts after reopen
- `tests/canon.test.ts`: ordinary repository commits reject geography revisions, provenance changes and removed registry; forks preserve original canon
- `tests/admin-tools.test.ts`: an administrator corrects any place through a reviewed, audited correction the player cannot read
- `tests/legacy-continuation.test.ts`: the legacy chronicle cannot be rewritten and authored work cannot be backdated

Open gaps: none known.

Owner confirmation: pending.

## 019 — Dynamic Social Networks

Crosswalk (Phases II.1–II.5 only): **Later phase**, related phases II.6, II.9; PRs #7, #36.

Evidence:

- `tests/social.test.ts`: ties are directional, and so is regard
- `tests/social.test.ts`: a rumor travels along ties, and different people end up believing different things
- `tests/social.test.ts`: hearsay about a deed shapes reputation where it has spread, not elsewhere
- `tests/agency.test.ts`: people pursue their own goals and ask each other, with no player involved

Open gaps: none known.

Owner confirmation: pending.

## 020 — Interconnected Economic Simulation

Crosswalk (Phases II.1–II.5 only): **Later phase**, related phases II.9; PRs #15, #16, #41.

Evidence:

- `tests/markets.test.ts`: goods flow from where they are cheap to where they are dear, and the books balance
- `tests/markets.test.ts`: a workshop depends on its inputs, and a fishery on a watched habitat loses catch in a storm
- `tests/accounting.test.ts`: wages, grants and organization money are attributed, and statements tell each holder's history
- `tests/finance.test.ts`: banks pay interest on deposits; loans are capped, secured, repaid — or foreclosed
- `tests/ii4-closure.test.ts`: a local business keeps its identity, ownership, office holders and premises across save and reload

Open gaps: none known.

Owner confirmation: pending.

## 021 — Hierarchical Geography and Spatial Simulation

Crosswalk (Phases II.1–II.5 only): **Partial**, related phases II.4; PRs #40, #41.

Evidence:

- `tests/geography.test.ts`: malformed geography rejects missing parents, cycles, wrong roots, collisions and unsupported profiles
- `tests/transport.test.ts`: terrain/mode duration is deterministic, bidirectional link uses explicit geography and rejects invalid modes
- `tests/regions.test.ts`: the world has nine regions, each a top-level place with a climate, and the player's region is the focus
- `tests/ii4-closure.test.ts`: districts, properties, buildings and nested sites hang below settlements and survive SQL save and reload
- `tests/ii4-closure.test.ts`: an authored atlas can describe places below settlements, with the same nesting rules

Open gaps:

- Regional connectivity uses illustrative links and distances, not a verified network (II.4 acceptance debt).

Owner confirmation: pending.

## 022 — Integrated Pokémon Biology

Crosswalk (Phases II.1–II.5 only): **Later phase**, related phases II.7; PRs #8, #9, #11.

Evidence:

- `tests/biology.test.ts`: traits are inherited by heritability, and size sets body and energy needs
- `tests/physiology.test.ts`: needs fall at the species' own pace, faster with activity, and care restores them
- `tests/evolution.test.ts`: evolution waits for maturity, growth, experience and surroundings, then takes time and is recorded with its evidence
- `tests/families.test.ts`: Pokémon live species-specific lives: breeding in season, clutches that hatch, growing up, growing old and dying
- `tests/phase-ii7-exit.test.ts`: Phase II.7 exit gate

Open gaps: none known.

Owner confirmation: pending.

## 023 — Contextual Tactical Simulation

Crosswalk (Phases II.1–II.5 only): **Later phase**, related phases II.7; PRs #1, #41.

Evidence:

- `tests/tactics.test.ts`: every ability its body allows is usable, with no fixed number, and use builds proficiency
- `tests/tactics.test.ts`: terrain shapes movement, reach and the chance to hit
- `tests/tactics.test.ts`: injury weakens an attacker, and a badly hurt Pokémon retreats on its own
- `tests/medicine-competition.test.ts`: a refereed bout stops before anyone is badly hurt, and the result joins each companion's record

Open gaps: none known.

Owner confirmation: pending.

## 024 — Evidence-Based Scientific Research and Discovery

Crosswalk (Phases II.1–II.5 only): **Partial**, related phases II.2, II.5; PRs #10, #17, #51.

Evidence:

- `tests/science.test.ts`: plans come first, raw data are never rewritten, and controlled studies hold to their random assignment
- `tests/science.test.ts`: an inconclusive study stays inconclusive once concluded
- `tests/institutions.test.ts`: peer review checks claims against the finding; what slips through can be corrected by dispute
- `tests/dissemination.test.ts`: a publication reaches people through seminars, journals, notices and conversation, each at its own pace

Open gaps: none known.

Owner confirmation: pending.

## 025 — Interconnected Institutional Simulation

Crosswalk (Phases II.1–II.5 only): **Later phase**, related phases II.9; PRs #43, #44.

Evidence:

- `tests/organizations.test.ts`: organizations are permanent world entities; a government's rules reach exactly as far as its jurisdiction
- `tests/governance.test.ts`: each authority makes only the kinds of policy its charter allows, and a voting body decides by majority
- `tests/governance.test.ts`: regulated research needs a permit from the authority over the site
- `tests/regions.test.ts`: Phase II.9 exit: rain in a remote region floods habitat and farmland, moves prices and jobs, and its government responds, with balanced accounts
- `tests/ii4-closure.test.ts`: an established, well-resourced character starts with assets, a credential, an office and a companion that all reload

Open gaps: none known.

Owner confirmation: pending.

## 026 — Contextual Companionship and Domestication

Crosswalk (Phases II.1–II.5 only): **Later phase**, related phases II.7; PRs #17, #19.

Evidence:

- `tests/welfare.test.ts`: custody is a legal record: it needs a lawful basis and earns no trust or attachment
- `tests/welfare.test.ts`: care builds trust, attachment and habituation, and a Pokémon declines unsafe or untrusted demands
- `tests/tactics.test.ts`: nobody is forced in: companions are asked, wild Pokémon choose, and orders can be refused
- `tests/medicine-competition.test.ts`: a vet examines, treats and keeps private records, with the custodian's consent or as an emergency

Open gaps: none known.

Owner confirmation: pending.

## 027 — Structured Legacy Campaign Import

Crosswalk (Phases II.1–II.5 only): **Pipeline only**, related phases II.5; PRs #45, #46, #48, #49, #51.

Evidence:

- `tests/legacy-sources.test.ts`: archiving preserves byte-exact read-only copies and resolves passages for citation
- `tests/legacy-extraction.test.ts`: evidence must be a verbatim excerpt of a real archived passage
- `tests/legacy-reconciliation.test.ts`: reviewer decisions merge identities, choose values and leave explicit gaps, without editing the extraction
- `tests/legacy-import.test.ts`: missing facts stay unknown instead of being invented
- `tests/legacy-continuation.test.ts`: a reviewed legacy import resumes through the gateway and play continues across conversations

Open gaps:

- The real six-document legacy campaign has not been imported or accepted; the pipeline is proven only on synthetic documents.

Owner confirmation: pending.

## 028 — Continuous Simulation Validation

Crosswalk (Phases II.1–II.5 only): **Substantial**, related phases All phases; PRs #20, #25, #32, #38, #44.

Evidence:

- `tests/diagnostics.test.ts`: release gate fails closed on invalid history, time regressions, broken references and replay drift
- `tests/century.test.ts`: the world audit reports incoherent dates, identities, accounts and archives
- `tests/persistence-phase-one.test.ts`: phase exit: interrupted checkpoint survives simulated crash and deterministically resumes
- `tests/operations.test.ts`: a backup is consistent, holds no credentials, detects tampering, and a restore drill resumes every timeline

Open gaps: none known.

Owner confirmation: pending.

## 029 — Iterative Vertical Development

Crosswalk (Phases II.1–II.5 only): **Substantial**, related phases All phases; PRs #20, #32, #38, #44, #51.

Evidence:

- `tests/persistence-phase-one.test.ts`: phase exit: branch before delivery, preserve original payout, replay immutable states and retry once
- `tests/phase-ii6-exit.test.ts`: Phase II.6 exit gate
- `tests/phase-ii8-exit.test.ts`: Phase II.8 exit gate
- `tests/phase-ii11-exit.test.ts`: Phase II.11 exit gate: one campaign across browser, terminal and two AI providers, and a restored backup resumes the same pending decision

Open gaps: none known.

Owner confirmation: pending.
