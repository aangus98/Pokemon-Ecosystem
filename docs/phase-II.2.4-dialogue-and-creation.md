# Phase II.2.4 — Validated dialogue and creation proposals

Implements the roadmap's narrow gateway milestone (decisions 001, 005, 010,
015, 017, 018). Full unrestricted player-character creation remains II.4.4–5;
canon layers, corrections and deep NPC psychology remain II.3 and II.6.

## Dialogue

The approved `dialogue` intention contains a participant ID, exact player words
and AI-proposed NPC words. The trusted host must obtain the player's actual
words/approval independently; the complete proposal is bound to its revision
and approval so no later alteration is possible. The AI cannot supply speaker
identity for the player, dice, trust, knowledge, commitments or other effects.

The engine checks that both active humans are at the same open place, and that
the NPC is not attending to urgent care. A prototype exchange consumes sixty
in-world seconds and is blocked if a participant departs or the place becomes
unavailable. Autonomous events still run. A delivered urgent notice pauses
the exchange; the pending action can resume or be cancelled after reload.

Only a completed exchange produces a verbatim dialogue ledger row and public
quotes. The immutable action and command records retain attempts, including
cancelled and blocked ones, without treating their proposed words as spoken.
The player-scoped known-history query returns their own completed exchanges by
topic, with provenance distinguishing the player's speech from the other
participant's unverified statements. Legacy import recreates dialogue ledger
rows from completed saved actions. NPC speech is historical evidence of speech,
not verified knowledge, a promise, a contract, a relationship adjustment or
authority to alter balances. Consequential changes still require appropriate
validated mechanics. General descriptive prose can remain creative but is not
a state-change request.

## Creation

The approved `create_entity` intention supplies a type (human, business or
location), name and current local place ID. The engine derives the new ID from
campaign/timeline/command, sets normal active/local lifecycle properties, checks
the place and rejects local normalized name collisions. The Saltmarsh
scenario's reserved identities are also protected from duplicate names because
its existing restore code relies on names. No existing entity may be replaced.
A due player decision must be handled first. Creation is a zero-time world
addition rather than a player action or automatic discovery of a remote entity.
It publishes the identity and its state-change ledger row in one transaction;
identical authorized retries return the original result. No automatic route,
wallet, ownership, inventory, trade, job, credential, skill, NPC schedule or
player-character change is granted. Newly created locations remain unconnected
until a validated route mechanism exists.

Nearby active human IDs are visible as present people without disclosing private
profiles or names; local business/place labels are visible. Past personal
dialogue remains retrievable when the other participant moves away. The
prototype does not make all remote entities or private dialogue queryable.

## Limits and decisions

- The sixty-second exchange is a prototype duration, not a final social or
  pacing model. NPC utterances are AI proposals checked for text bounds and
  availability; the engine does not attempt semantic truth detection or
  simulate nuanced consent/personality in free text. No automatic relationship
  or material consequence follows a line of speech.
- The full-character builder, broad geographic hierarchy, autonomous creation,
  canon source precedence and retcon workflows are later milestones. This slice
  deliberately only adds local identities to protect existing gameplay.
- Creation scope and dialogue approval use the existing host-supplied trusted
  context interface; persistent proposals and authenticated endpoints follow.
- Free prose supplies narration, not a new mechanic. The AI must not narrate
  an uncommitted creation or treat a quoted assertion as a canonical outcome.

## Verification

The gateway tests exercise strict input schemas, exact approval, real elapsed
time, NPC departure, interruption/resume/cancel, original quote retrieval,
legacy import, idempotent creation, duplicate and remote-placement rejection,
absence of implicit ownership/relationships/knowledge, and isolated forks.
