# Phase II.5.2 — Historical extraction

## Goal
Turn the archived legacy campaign (II.5.1) into structured, queryable history: characters, Pokémon, locations, events, appointments, dialogue, balances, inventory, studies and relationships. Every fact must be traceable to the original record. Nothing is invented, merged or resolved at this stage.

## Implementation
`engine/legacy-extraction.ts` defines an **extraction file** and validates it against the archive.

```json
{
  "version": 1,
  "campaign": "patrick-sinnoh",
  "extractedBy": "Campaign reviewer",
  "nonHistoricalPassages": ["session-log:p0004"],
  "records": [
    { "id": "elm-invite", "kind": "dialogue", "certainty": "stated",
      "storyTime": { "label": "the evening of May 29", "date": "2026-05-29" },
      "fields": { "speakerRef": "elm", "listenerRefs": ["patrick"], "utterance": "Meet me at the lab at nine tomorrow." },
      "evidence": [{ "passageId": "session-log:p0012", "quote": "Elm said, \"Meet me at the lab at nine tomorrow.\"" }] }
  ]
}
```

### Rules every record must meet
- **Evidence:** at least one citation. Each quote must appear verbatim, apart from whitespace, in the cited passage. The passage's digest is checked against the archive.
- **Certainty:** `stated` records say only what the evidence says. `inferred` records, such as a date worked out from "tomorrow", require a `rationale` and are listed in the report for review.
- **Story time:** keeps the source's own wording (`label`). A `date`, and a `time` only with a date, are added only when stated or justified. Appointments must have a story time.
- **Typed fields per kind:** unknown or missing fields are rejected. References must point to a record of the right kind: a Pokémon's `keeperRef` must be a character; a `locationRef` must be a location.
- **Dialogue:** the `utterance` must appear in its own quoted evidence.
- **Historical game mechanics:** levels, XP, stats and talents go in a character's or Pokémon's `recordedMechanics` as verbatim archival text. II.5.4 proposes conversions; nothing is imported as current rules here.

| Kind | Required fields | Optional fields |
| --- | --- | --- |
| character | name | aliases, role, description, recordedMechanics |
| pokemon | species | nickname, aliases, keeperRef, sex, description, recordedMechanics |
| location | name | aliases, region, withinRef, description |
| event | summary | participantRefs, locationRef |
| appointment | summary, status, storyTime | participantRefs, locationRef |
| dialogue | speakerRef, utterance | listenerRefs, locationRef |
| balance | holderRef, amount, currency | — |
| inventory | holderRef, item, quantity | — |
| study | title, status | investigatorRefs, locationRef, summary, findings |
| relationship | fromRef, toRef, nature | description |

Relationships are **directional**: Bramble → Patrick may differ from Patrick → Bramble.

### Report: what II.5.3 must reconcile
`validateLegacyExtraction` refuses any citation it cannot trace. Otherwise it returns coverage and **findings**, none of which block extraction:

- `possible_alias`: characters, Pokémon or locations sharing a name, nickname or alias.
- `conflicting_balance` / `conflicting_inventory`: different amounts for the same holder and item at the same story time. Both records are kept.
- `undated_appointment`: an appointment known only by wording such as "next week".
- `inferred_record`: every inferred record, with its rationale.
- `uncovered_passage`: a passage neither cited nor declared non-historical.

Status is `extracted` once every passage is either cited or listed in `nonHistoricalPassages`, such as out-of-character chat. Otherwise it is `partial`.

### Queries
`LegacyHistory` gives read-only access: `get`, `ofKind`, `about` (records referencing an ID), `named` (name, nickname or alias), `citing` (records from a passage) and `timeline`. The timeline sorts dated records and lists undated ones separately in source order. **It never guesses a date.**

## Operator workflow

```sh
npm run legacy:extract -- report   ./legacy-archive ./legacy-archive/extraction.json
npm run legacy:extract -- query    ./legacy-archive ./legacy-archive/extraction.json --kind balance --about patrick
npm run legacy:extract -- timeline ./legacy-archive ./legacy-archive/extraction.json
npm run legacy:extract -- evidence ./legacy-archive ./legacy-archive/extraction.json elm-invite
```

Use `npm run legacy:inventory -- passage <archive> <passage-id>` to read passages while writing records. Keep the extraction file inside the private `legacy-archive/`, which is gitignored.

The validator proves that every quote is real. It **cannot** prove that a structured value matches its quote: a record could quote "Rowan had 120 coins" but give `amount: 130`. The `evidence` command shows each record beside its passages for review. The II.5.5 dry-run report requires human sign-off on consequential values.

## Acceptance
`tests/legacy-extraction.test.ts` uses synthetic documents. It covers every record kind and checks that:
- invented quotes, unknown passages and evidence-free records are rejected;
- quotes tolerate whitespace differences;
- typed references, story times, schema fields and the rationale rule are enforced;
- dialogue matches its evidence;
- alias, balance-conflict, undated, inferred and uncovered findings are reported without altering records;
- the timeline never invents a date.

**II.5.2 is code-complete but not yet accepted.** It closes once the six real documents are archived and an extraction of them reports `extracted`, with every finding passed to II.5.3.

## Next
II.5.3 — reconciliation: resolve aliases, chronology, custody, financial balances and inconsistent evidence, and mark remaining gaps unresolved.
