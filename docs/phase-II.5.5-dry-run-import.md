# Phase II.5.5 — Dry-run import

## Goal
Generate a candidate checkpoint and a reconciliation report for the legacy campaign. Consequential corrections must be reviewed. The imported world must be **inspectable before activation**.

## Inputs
The dry run reads the whole evidence chain. Each link is pinned to the one before it:

```
archive (II.5.1) → extraction (II.5.2) → reconciliation (II.5.3) → conversion plan (II.5.4) → import manifest (II.5.5)
```

The **import manifest** states what the evidence alone cannot. It is pinned to the conversion file's SHA-256, and every statement cites records and gives a rationale.

```json
{
  "version": 1, "campaign": "patrick-sinnoh", "conversionSha256": "…", "preparedBy": "Campaign reviewer",
  "resume": { "at": "2026-05-30T08:00:00Z", "basisRecordIds": ["wallet-morning"], "rationale": "…" },
  "player": { "identityId": "patrick", "locationId": "lab", "basisRecordIds": ["lab-meeting"], "rationale": "…" },
  "locations": [
    { "identityId": "sandgem", "atlasPlaceId": "settlement:sinnoh:sandgem-town" },
    { "identityId": "lab", "originalWithin": "sandgem", "slug": "rowans-lab", "kind": "landmark" }
  ],
  "placements": [{ "identityId": "elm", "locationId": "lab", "basisRecordIds": ["lab-meeting"], "rationale": "…" }],
  "companions": [{ "pokemonId": "bramble", "rationItem": "Oran Berry", "basisRecordIds": ["arrival"], "rationale": "…" }]
}
```

- **Resume time** becomes the world's start date: play resumes at exactly that moment.
- **Locations** bind a legacy place either to an atlas place or to a new original place inside an atlas place or an earlier binding.
- **Placements** say where other characters and Pokémon are at resume. **Anyone not placed has no known location**; none is invented.
- **Companions** must be in the player's custody at resume (per reconciled custody) and placed with the player.

## What the candidate contains
`engine/legacy-import.ts` builds a fresh world:

- The full atlas is seeded, then bound or original legacy places are added.
- Every reconciled character and Pokémon becomes an entity with a **deterministic ID** derived from the campaign and identity. The same inputs always give the same IDs.
- **Wallets and inventory** use the latest reliable **dated** balance and item counts at or before the resume point.
  - Overruled values, undated values and values dated after the resume point are listed as not imported.
  - Only non-negative coin balances held by people fit an engine wallet.
  - A person with belongings but no recorded balance gets **no wallet**, rather than an invented zero.
- **Companions** register only when energy and nutrition have **approved conversions** and the ration item is in the player's imported inventory. Their condition is never assumed.
- **Approved personality conversions** become NPC profiles, using the character's recorded role. The player's personality is kept as history.
- **Deferred mechanics** (II.7, II.8) are carried in the report, ready for those phases.

The candidate goes through the engine's own `checkpoint()` validation and the same `diagnoseCheckpoint` audit used for stored campaigns. It must restore with `WorldState.fromSnapshot`.

## Continuity carried beside the checkpoint
- **Appointments.** The engine's promises require an in-person agreement, so legacy appointments are not replayed as engine promises. Every `scheduled` appointment is listed with its participants, place and timing: `upcoming` (at or after resume), `overdue` (before resume, outcome unrecorded) or `undated`. II.5.6 presents them when play continues.
- **Unresolved gaps** from reconciliation, phrased as questions.
- **History-only counts** of events, dialogue, relationships, studies and past appointments. These are preserved as history and not represented as world state.
- **Binding suggestions:** atlas places whose names exactly match an unbound legacy place. These are suggestions only.

## Corrections and the activation gate
Every consequential judgement the import makes is a **correction** with a content digest:

| Kind | Raised when |
| --- | --- |
| `resume_point` | Always: the resume time and the player's place |
| `atlas_binding` | A legacy place is identified with an atlas place of a different name |
| `original_place` | A legacy place is created as original geography |
| `placement` | A character or Pokémon is placed at resume |
| `companion` | A Pokémon is registered as a travelling companion, with its condition and ration |
| `not_representable` | Money or belongings that an engine wallet cannot hold (another currency, a debt, held by a place, or no known balance) |
| `no_player_wallet` | The player has no dated coin balance at or before resume |

**Blockers** prevent activation whatever is reviewed:
- the archive is not `complete`;
- reconciliation has open issues;
- the conversion plan is not `approved`;
- a companion's prerequisites are missing;
- the checkpoint audit finds a blocker.

A manifest that contradicts reconciled history is refused outright. Examples: a non-character player, an unbound location, an atlas ID that does not exist, a companion outside the player's custody, citations of unknown records, or a stale conversion digest.

An **import review** records `approved` or `rejected` for each correction, pinned to its digest. The gate is:

| Gate status | Condition |
| --- | --- |
| `ready_for_activation` | No blockers, and every correction approved as written |
| `blocked` | A blocker remains |
| `rejected` | A correction was rejected: change the inputs and run the dry run again |
| `needs_review` | Corrections are pending, or **stale** because they changed after review |

Decisions about corrections that no longer exist are listed as obsolete.

## Operator workflow

```sh
A=./legacy-archive
npm run legacy:import -- dry-run $A $A/extraction.json $A/reconciliation.json $A/conversion.json $A/import-manifest.json $A/dry-run-1
npm run legacy:import -- show    $A/dry-run-1/import-report.json
npm run legacy:import -- approve $A/dry-run-1/import-report.json $A/import-review.json resume_point --by "Campaign owner"
npm run legacy:import -- review  $A/dry-run-1/import-report.json $A/import-review.json   # exit 2 until ready_for_activation
```

`dry-run` writes `candidate-checkpoint.json` and `import-report.json` into a new or empty directory, and never activates anything. The import review can be reused across dry runs: unchanged corrections keep their approvals, and changed ones become stale.

## Acceptance
`tests/legacy-import.test.ts` uses synthetic documents through the full chain. It checks that:
- the candidate is audited and restorable, and resumes at the right time and place;
- the wallet uses the latest preferred balance before resume, and inventory and companion condition are correct;
- the upcoming appointment is listed;
- corrections, entity IDs and digests are deterministic, and approval, staleness, rejection and obsolescence work;
- unknown locations, undated balances, place-held belongings and a missing player balance are never invented;
- blockers fire for an incomplete archive, open reconciliation, a missing companion condition, a missing ration and a separated companion;
- contradictory manifests are refused;
- NPC personality conversions are applied.

**II.5.5 is code-complete but not yet accepted.** It closes once a dry run of the real campaign reaches `ready_for_activation`.

## Next
II.5.6 — connected continuation: activate the approved candidate as a campaign, resume the player through the AI gateway in a new conversation with the continuity ledger, and exercise work, research and care.
