# Phase II.5.3 — Reconciliation

## Goal
Resolve aliases, chronology, custody, financial balances and inconsistent evidence in the extracted legacy history (II.5.2). Mark what cannot be resolved as unresolved. Established companions and NPCs must keep their actual identities and pasts.

## Design
Reconciliation is a **separate file of reviewer decisions**, layered over the extraction. The extraction is never edited. Merged identities, preferred values and assigned dates form a reconciled **view**. Each record in the view lists the decisions that shaped it.

- **Pinned to the evidence:** the file records the SHA-256 of the exact extraction file it was made against. If the extraction changes in any way, even whitespace, reconciliation stops until a reviewer re-checks the decisions and updates `extractionSha256`.
- **Every decision needs a rationale.**
- **Nothing is decided by default.** Undecided ambiguities are reported as **open issues**. Gaps the reviewer cannot settle become explicit **unresolved** decisions, each phrased as a question.

```json
{
  "version": 1,
  "campaign": "patrick-sinnoh",
  "extractionSha256": "…",
  "reconciledBy": "Campaign reviewer",
  "decisions": [
    { "id": "pat-is-p", "type": "same_identity", "recordIds": ["patrick", "patrick-p"], "primaryId": "patrick",
      "rationale": "The journal abbreviates Patrick as P." },
    { "id": "ledger-wins", "type": "prefer_value", "recordIds": ["wallet-session", "wallet-ledger"], "chosenId": "wallet-ledger",
      "rationale": "The ledger was written at the time." },
    { "id": "lake-walk-date", "type": "unresolved", "recordIds": ["lake-walk"], "passageIds": [],
      "rationale": "When was the lake walk? The journal only says \"later\"." }
  ]
}
```

### Decision types
| Type | Settles | Rules |
| --- | --- | --- |
| `same_identity` | possible aliases | Records must be the same kind (character, Pokémon or location). A record belongs to at most one identity. `primaryId` becomes the identity's ID. |
| `distinct_identities` | possible aliases | Cannot contradict a merge. |
| `prefer_value` | conflicting balances or inventory | `chosenId` is relied on. The others stay in history but are not used for current values. |
| `accept_inference` | unreviewed inferences | Only for `inferred` records. |
| `reject_record` | anything | Removes the record from the view, not from the extraction. A rejected record cannot be relied on by another decision or referenced by a surviving record. |
| `date_record` | undated records, including appointments | Only for records the evidence does not date. The source's own wording is kept as the label. |
| `custody` | who keeps a Pokémon, and from when | Pokémon and keeper must be the right kinds. Custody decisions replace the extraction's `keeperRef` for that Pokémon. |
| `unresolved` | any record or passage | Closes the issue as an explicit gap. It does not answer it. |

### What the view contains
- **Identities:** each character, Pokémon and location with its member records and every name. Pokémon identities also list every species they appear as, such as Turtwig → Grotle after evolution.
- **Records:** every surviving record. References are rewritten to identity IDs, and dates come from `date_record` decisions. If a merge collapses a relationship into one party, reconciliation is refused.
- **Custody periods** per Pokémon identity. Without custody decisions, custody comes from `keeperRef` when all of the identity's records agree.
- **Current balances:** the latest **dated**, non-overruled balance per holder and currency. Undated balances remain in history but are never treated as current.
- **Open issues:** `unexamined_passage`, `undecided_alias`, `unreviewed_inference`, `undated_appointment`, `conflicting_values` and `conflicting_custody`.
  - Conflicts are **recomputed after identities merge**. For example, if "R." turns out to be Patrick, R.'s balance on the same day now conflicts with Patrick's.
- **Unused decisions**, such as a preference for values that no longer conflict, so stale decisions can be cleaned up.

Status is `reconciled` when no open issues remain. Explicit unresolved gaps are allowed: Version 1.0 requires that missing facts are **not invented**, not that every gap is filled. Any decision inconsistent with the evidence makes reconciliation fail rather than be skipped. Examples: merging a person with a Pokémon, dating an already-dated record, or relying on a rejected record.

## Operator workflow

```sh
npm run legacy:reconcile -- init       ./legacy-archive ./legacy-archive/extraction.json ./legacy-archive/reconciliation.json --by "Campaign reviewer"
npm run legacy:reconcile -- open       ./legacy-archive ./legacy-archive/extraction.json ./legacy-archive/reconciliation.json
npm run legacy:reconcile -- report     ./legacy-archive ./legacy-archive/extraction.json ./legacy-archive/reconciliation.json
npm run legacy:reconcile -- identities ./legacy-archive ./legacy-archive/extraction.json ./legacy-archive/reconciliation.json
npm run legacy:reconcile -- custody    ./legacy-archive ./legacy-archive/extraction.json ./legacy-archive/reconciliation.json
npm run legacy:reconcile -- balances   ./legacy-archive ./legacy-archive/extraction.json ./legacy-archive/reconciliation.json
```

`init` never overwrites an existing file. `open` exits with code 2 while issues remain. Use `npm run legacy:extract -- evidence …` to read the passages behind a record before deciding.

## Acceptance
`tests/legacy-reconciliation.test.ts` uses synthetic documents. It checks that:
- with no decisions, every ambiguity stays open and nothing is merged or chosen;
- a full set of decisions reconciles: identities merge (including an evolved Pokémon), references are rewritten, one value is chosen, the latest balance follows a merged identity, and explicit gaps remain;
- the extraction is never modified;
- merging aliases exposes new value conflicts;
- custody hand-overs need explicit decisions;
- dating and rejection close issues, and stale decisions are reported;
- decisions inconsistent with the evidence, a changed extraction, a different campaign, and malformed or unexplained decisions are refused.

**II.5.3 is code-complete but not yet accepted.** It closes once the real campaign's extraction is reconciled with `open` reporting no issues and every remaining gap recorded as unresolved.

## Next
II.5.4 — mechanics conversion: propose conversions of historical levels, XP, talents and statistics (kept verbatim as `recordedMechanics`). Keep the old values as archival records and seek approval.
