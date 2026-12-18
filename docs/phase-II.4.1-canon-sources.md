# Phase II.4.1 — Pokémon canon sources and grounded reinterpretation

## Product decision
The approved design register's decisions 001–003 establish a hybrid, living Pokémon world: nine recognizable regions; official material as a recognizable foundation; original settlements and inhabitants; and grounded reinterpretations rather than literal replication of game rules. **The exact hierarchy among games, anime and other official media is explicitly unresolved.** This phase must not silently choose one.

## Implementation
- `data/canon-source-register.json` identifies three official **source families** and the project's design register, all initially marked **identified, not verified**. No unreviewed fact is automatically inserted into the simulation. Edition/episode URLs and a stable evidence digest must be recorded before an official claim can be marked verified.
- `engine/foundation-sources.ts` validates immutable source IDs and structured claims. Claim categories are **official**, **interpretation**, **original**, and **unresolved**.
- Official claims require verified primary sources. Interpretations require a separately verified, same-subject official inspiration, explicit citations and a rationale; they remain interpretations, not official mechanics. Original additions cite a worldbuilding or archived campaign source, not a fabricated game citation.
- Conflicting values for one subject/predicate, and deliberately unresolved entries, produce explicit conflict findings. Registration order confers no authority. A conflict blocks automatic binding.
- A small bridge offers exact-name, verified official identity candidates to the existing `canonBaseline` function. It never edits a campaign, overwrites existing canon, changes character stats, or silently promotes proposed worldbuilding.

## Suggested editorial workflow
1. Identify the exact game version, episode or official reference and preserve a stable locator and digest of the evidence being reviewed.
2. Record a narrowly scoped claim such as `region:kanto / identity.name / Kanto`, linking its actual evidence. Do not infer a climate model, population number or detailed map from the region's name alone.
3. Write expanded ecology, law, settlement or technology as **interpretation** with a rationale, or **original** if it is entirely invented. Mark unsupported facts **unresolved**, not true.
4. Review collisions and decide explicitly how conflicting official portrayals apply to the campaign. Keep the competing records. A future editorial approval workflow must make those decisions before automatic foundation adoption.
5. Adopt approved foundations through the trusted world initialization path. Living history, NPC beliefs and player knowledge remain separate.

## Scope and acceptance
This is an evidence policy and validation layer; it **does not** complete the nine-region atlas, research every official source, license media assets, or determine a final games-versus-anime precedence rule. Those remain future work. Tests reject forged official authority, duplicate citations, unsupported interpretations, conflicting names, automatic promotion and unexpected fields. Existing canon provenance and continuity protections remain in force.

Next: II.4.2 — the persistent region, settlement and habitat geography model, including canonical and approved original places with unambiguous IDs.
