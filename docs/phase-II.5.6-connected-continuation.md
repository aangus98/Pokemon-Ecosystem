# Phase II.5.6 — Connected continuation

## Goal
Resume the reconstructed campaign through the AI gateway, in a new conversation, and keep playing: work, research and care.

Phase II.5's exit gate: the player resumes at the correct time and place with their established companions, finances, appointments, research and relationships. Source documents are retained, and missing facts are not invented.

## The steps

```
dry run (II.5.5) → review → activate → (optional) author → gateway:start → play
```

### 1. The legacy chronicle (built in the dry run)
The candidate checkpoint carries a **legacy chronicle**: the records the player character was party to.

- Events and appointments they took part in, conversations they spoke in or heard, their relationships, and studies they worked on.
- Each entry's text is assembled from reconciled field values only, nothing paraphrased. Each entry keeps its story time, its certainty, and the archived passages it came from.
- Unresolved gaps that touch those records come with it, so the player can see that a question was never settled, not just a missing fact.
- Records the player was **not** party to are withheld from the chronicle. They stay in the campaign ledger, where only operators can see them.

Which records the player remembers is a consequential judgement, so it appears as a `player_records` correction and must be approved like the others. The chronicle is fixed at import. A commit that tries to change it is refused.

Original habitats can now be bound to an engine habitat profile in the manifest, so they can be surveyed. This is a reviewer's judgement and is shown in that habitat's `original_place` correction:

```json
{ "identityId": "pond", "originalWithin": "sandgem", "slug": "reed-pond", "kind": "habitat", "habitatProfileId": "freshwater-pond" }
```

### 2. Activate
```sh
npm run legacy:activate -- <archive> <extraction> <reconciliation> <conversion> <manifest> <dry-run-dir> <import-review.json> <new-campaign-dir>
```
Activation refuses unless all of these hold:
- the review makes the gate `ready_for_activation`: no blockers, and every correction approved exactly as written;
- the candidate checkpoint matches the digest in the report;
- the whole evidence chain, rebuilt from the archive now, still produces the same report and the same world. Only the fresh world ID and the time of the dry run may differ.

It writes nothing if any check fails, and it never writes into an existing directory. On success the new directory holds:

| File | Contents |
| --- | --- |
| `campaign.sqlite` | Revision 0 is the reviewed checkpoint, unchanged. Revision 1 adds no game state. It registers every archived source document as campaign provenance, by archive locator and SHA-256. It also writes the reconciled history, identities, unresolved gaps, deferred mechanics and the import record to the campaign ledger, each linked to its source. |
| `auth.json` | Credential digests for the model, player and admin roles, scoped to the new campaign. |
| `tokens.json` | The private credentials (mode 0600). Do not give the player or admin credential to an AI. |

### 3. Author what the sources never described (optional)
A reconstructed world holds only what the sources establish. Routes between places and the day's work are usually not among them. An operator adds them explicitly, with the gateway stopped:

```sh
npm run campaign:author -- <campaign.sqlite> <campaignId> <timelineId> authoring.json
```
```json
{
  "version": 1, "authoredBy": "Operator", "rationale": "Local paths and today's errand; not in the journal.",
  "routes": [{ "originId": "<lab>", "destinationId": "<town>", "distanceKm": 0.5, "terrain": "urban", "mode": "walk", "fareCoins": 0, "bidirectional": true, "signposted": true }],
  "workOffers": [{ "id": "sample-case", "description": "Carry the sample case into town", "pickupId": "<lab>", "destinationId": "<town>",
                   "recipientId": "<person>", "deadline": "2026-06-02T12:00:00Z", "payout": 30 }]
}
```
Each batch is one committed revision with its own `operator-authoring:<sha256>` source record. Authored world is never confused with legacy history. A deadline must lie after the current campaign time.

### 4. Play
```sh
RPG_DB_PATH=<new-campaign-dir>/campaign.sqlite RPG_AUTH_FILE=<new-campaign-dir>/auth.json npm run gateway:start
```
Then connect with `gateway:play` and the tokens from `tokens.json`, as in [cross-session play](phase-II.2.7-cross-session-play.md).

| What the player sees | Where |
| --- | --- |
| Time, place, balance, inventory, companions present and their condition | `status` |
| Recorded appointments, marked upcoming or "the recorded time has passed; no outcome is recorded" | `status`, topic `appointment` |
| Legacy events, dialogue, relationships, studies and appointments, each citing its passages | `history`, topics `legacy.event`, `legacy.dialogue`, `legacy.relationship`, `legacy.study`, `legacy.appointment` |
| Gaps the sources never settled | `history`, topic `legacy.gap` |

Context assembly also brings in legacy studies when the player writes up research, and legacy dialogue, relationships and appointments when they talk to someone.

## Work, research and care beyond the demo scenario
Before this phase, work and research ran only inside the Saltmarsh demo. They now work in any campaign:

- **Care.** Feed or rest a companion who is present (unchanged).
- **Work.** Posted work appears as a choice at its pickup site. Accepting it starts an ordinary delivery job; completing it at the destination, with the recipient present, pays. The offer is checked again when accepted.
- **Research.** `submit_research` cites every completed survey interval of the player's own that no earlier report cited. If someone with the reviewer role is present, they review it at once. Otherwise the report is submitted and waits; no review is invented. With nothing new to cite, the request is refused.

## Verification
`tests/legacy-continuation.test.ts` runs the whole route on a synthetic stand-in campaign:
- dry run, review, activation (including its three refusals), authoring;
- two separate gateway conversations, each with a new server and new clients: resume state, legacy history, care, work, travel, survey and a model-assisted research report;
- that records the player was not party to stay hidden, and that the chronicle is unchanged after play.

The real legacy documents are not in the repository. **Phase II.5 is accepted only once they have been archived and taken through every step, II.5.1 to II.5.6.**
