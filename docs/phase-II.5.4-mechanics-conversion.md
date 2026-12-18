# Phase II.5.4 — Mechanics conversion

## Goal
Propose conversions of the legacy campaign's levels, XP, talents and statistics. Keep the old mechanics as archival records and seek approval. Progress should carry forward **without silently importing incompatible rules**.

## What the engine can hold today
The living-world engine has no levels, XP or persistent character skills. It persists only these mechanics:
- a companion's **energy** and **nutrition**, from 0 to 100 (`systems/companions.ts`);
- NPC **personality traits**, from 0 to 100 (`systems/behavior.ts`).

Most legacy progression therefore has **no current equivalent**. Forcing it into today's rules would invent mechanics, so each legacy mechanic has one of three outcomes:

| Outcome | When | Effect |
| --- | --- | --- |
| **Applicable** | Converted to a target the engine supports | II.5.5 includes it in the dry-run import |
| **Deferred** | Converted to a target reserved for a planned phase | Approved and held, applied once that phase implements the system |
| **Archive only** | No current or planned equivalent | The mechanic survives only as an archival record |

## Conversion targets

| Target | Subject | Status | Range |
| --- | --- | --- | --- |
| `pokemon.condition.{energy,nutrition}` | Pokémon | supported | 0–100 |
| `character.personality.{openness,…,patience}` | character | supported | 0–100 |
| `pokemon.experience` | Pokémon | planned, II.7.3 | 0–1,000,000 |
| `pokemon.maturity` | Pokémon | planned, II.7.3 | 0–100 |
| `pokemon.trust` | Pokémon | planned, II.7.5 | 0–100 |
| `pokemon.capability.<id>` | Pokémon | planned, II.7.6 | 0–10 |
| `character.attribute.{strength,…,charisma}` | character | planned, II.8.1 | 0–30 |
| `character.skill.<id>` | character | planned, II.8.1 | 0–10 |
| `character.credential.<id>` | character | planned, II.8.1 | 1 |

Planned ranges are **provisional**. Each is re-checked when its phase implements the system. Run `npm run legacy:mechanics -- targets` for the full list.

## Implementation
`engine/legacy-mechanics.ts` works over reconciled history (II.5.3).

1. **Archive.** Every entry in a character's or Pokémon's `recordedMechanics` becomes an archival mechanic with a stable ID: `<recordId>:m1`, `:m2` and so on. Each keeps its verbatim text, its identity after merges and its source passages. The archive is always kept, whatever is decided.
2. **Proposals.** These go in a conversion file pinned to the reconciliation file's SHA-256. A `convert` proposal names the identity, the mechanics it draws on, a target, a whole-number value in range, a **stated method** (for example "HP 30 of 45 → energy 67") and a rationale. An `archive_only` proposal names the mechanics and gives a rationale.
   - One legacy line can feed several proposals: "knows Tackle and Razor Leaf" can become two capabilities.
   - A mechanic cannot be both converted and archived-only.
   - Each identity has at most one proposal per target.
   - Targets must suit the subject; a Pokémon cannot get a personality trait.
3. **Approvals.** Each approval records who decided and the SHA-256 of the proposal **as decided**. Key order and formatting don't change that digest. Any edit to the proposal makes the approval **stale** until it is decided again.

The plan's status is `approved` when every archival mechanic has an approved proposal and nothing is pending or stale. Otherwise it is `awaiting_review`, with open items: `unproposed`, `pending_approval`, `stale_approval` or `no_approved_proposal` (every proposal for that mechanic was rejected).

Nothing here changes the world. II.5.5 uses the approved plan.

## Operator workflow

```sh
F="./legacy-archive ./legacy-archive/extraction.json ./legacy-archive/reconciliation.json ./legacy-archive/conversion.json"
npm run legacy:mechanics -- targets
npm run legacy:mechanics -- init      $F --by "Proposer"
npm run legacy:mechanics -- mechanics $F          # every archived mechanic and its proposals
npm run legacy:mechanics -- open      $F          # exit 2 while anything awaits review
npm run legacy:mechanics -- approve   $F bramble-energy --by "Campaign owner" --note "Matches the session"
npm run legacy:mechanics -- reject    $F bramble-xp --by "Campaign owner"
npm run legacy:mechanics -- plan      $F
```

Proposals are written into the conversion file by hand or by a drafting tool. Decisions should be recorded with `approve` or `reject`, which compute the proposal digest. `init` never overwrites an existing file.

## Acceptance
`tests/legacy-mechanics.test.ts` uses synthetic documents. It checks that:
- every mechanic is archived verbatim under its merged identity, including an evolved Pokémon;
- nothing converts without proposals and approval;
- approved values split correctly into applicable, deferred and archive-only;
- an edited proposal invalidates its approval, and a rejection reopens the mechanic;
- digests ignore key order;
- out-of-range or fractional values, unknown targets, the wrong subject kind, another identity's mechanics, a missing method, duplicate targets, convert-and-archive contradictions, a changed reconciliation and duplicate decisions are all refused.

**II.5.4 is code-complete but not yet accepted.** It closes once the real campaign's recorded mechanics all have approved proposals, so that `plan` reports `approved`.

## Next
II.5.5 — dry-run import: generate a candidate checkpoint and reconciliation report from the reconciled history and the approved plan, and require review of consequential corrections before activation.
