# Phase II.2.2 — Player-scoped context and privileged inspection

Baseline: `8d05ba33616543508636cdd3868d5b3f224fe7cd`, II.2.1 merged into PR #25's completion branch. All 79 source blobs matched the pinned Git tree. PR #25 remains the dependency on main.

## Player-side queries

`PlayerContextReader` parses gateway version 1 query envelopes, binds campaign/timeline to the trusted player session, loads the current published checkpoint, rejects stale revisions, and verifies that the actor is the checkpoint's active player. The restored world is read only; raw checkpoint content is never returned.

The view is an explicit allowlist rather than a redacted copy of the GM's data:

- Status: own character and location, clock, wallet/inventory, present registered companion condition, own pending action, own accepted delivery and agreed promise. Pending event IDs are exposed only for an already delivered notice awaiting the current player's acknowledgment. Non-present companion live state is withheld. Status is capped at 100 facts.
- Known entity: self, current location, inventory, own companion, or references in the player's actual reports, promises, jobs and completed actions. Historical remote references return only a known relationship/reason, not current remote names, location or NPC profile. Unknown-existing and nonexistent IDs produce the same response.
- Knowledge: completed observations or delivered reports addressed to that player; include fact ID, topic, time and player-visible provenance label. Pending deliveries and other characters' reports are not visible.
- Known history: own action summaries, completed survey notes, own agreed promises and jobs, witnessed favors, own submitted research and known reports. Never return raw action checks/rolls, private reasons or arbitrary event payloads. Uncommunicated research reviews are withheld.
- Knowledge and history use optional exact topic filter, bounded pages (default 25, maximum 100) and revision/scope/player/query-bound continuation. A changed revision invalidates the cursor instead of mixing campaign states. Cursors are not authentication credentials.

No arbitrary GM ledger row is exposed simply because its actor or subject is the player. Future dialogue visibility must carry explicit evidence of what participants heard, rather than assume the entire stored transcript is public. Simulation lacks a general line-of-sight/discovery model, so co-location alone does not automatically discover unknown NPCs, wildlife or route destinations. This is conservative and may omit legitimate facts until the relevant visibility system is built.

## Privileged context

`AdminInspector` is a distinct trusted API for scoped raw checkpoint inspection and rich historical retrieval, including lineage-bounded records and provenance. Both methods require a server-provided TrustedAdminContext with canInspect=true and exact campaign/timeline scope. The public gateway parser has no admin branch; user/model-supplied role, character ID and raw-world requests are rejected.

TrustedPlayerContext and TrustedAdminContext must be acquired through authenticated service code (II.2.6); TypeScript structures are not credentials. Do not expose the admin methods to the player or narration model. Visible free-form text is game data, not system instructions. Public execution outcome redaction and explicit disclosure of other player-facing interruptions belong to the upcoming action adapters. No external service has been enabled.

## Verification

Build/typecheck passed; 143 tests passed (137 prior + 6 new). New tests confirm paused expedition status, delivery notice visibility only when learned, unknown entity indistinguishability, prior promise recall, hidden rolls/reasons/schedules/private ledger records, separately authorized admin access, wrong-player/scope/revision rejection and page-cursor isolation. Source checkpoint remains unchanged. No gameplay, database schema or dependency changes.

Next: II.2.3 — action adapters and transactional execution.
