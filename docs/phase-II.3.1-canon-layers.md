# Phase II.3.1 — Canon layers and identity governance

The simulation engine remains authoritative for actual state and the transaction
ledger remains authoritative for committed developments. This milestone introduces
a versioned identity-provenance registry inside existing checkpoints, rather than
duplicating the simulation or replacing the ledger.

## Layers

| Layer | Meaning |
| --- | --- |
| Foundational | Explicitly adopted authored seed identities, with a trusted source ID. New local demos adopt the four Saltmarsh stops from `scenario:expedition-v1`. No claim of official Pokémon source adoption is made. |
| Campaign | Established campaign identities, including imported checkpoint records and validated new entities. Establishment name, location, time and origin are retained. |
| Evolving history | Append-only identity establishment records for new entities. Gateway creations carry their committed command ID, linked to the corresponding ledger creation entry. Existing ledger records continue to capture actions, events and outcomes. |

Legacy saves need no destructive migration. Their original bytes and history
remain in their original checkpoint; the first successful gateway command
materializes the observed pre-command entities as campaign records. Their
establishment time is the checkpoint's time of adoption, not an invented birth,
founding date or historical event. Older non-gateway engine clients can continue
with unmaterialized checkpoints. A materialized registry survives reload and
forks, and cannot be dropped in a later ordinary commit.

## Rules

- Stable IDs, types and creation times remain protected by the existing identity
  index. Canon records must cover the entities in the checkpoint and reference
  valid locations. Provenance and identity history cannot be overwritten.
- Locations and habitats share a normalized sibling-name namespace; NFKC,
  whitespace and case variants cannot create duplicate identities in the same
  parent. Places with the same name in different parents are legitimate.
- Containment cycles and dangling/wrong-type parent references are rejected.
  Retired places retain their identities. Ordinary commits cannot rename or
  reparent established geographical identities; audited corrections (II.3.2)
  will be the separate authority for changes to those established facts.
- People's and Pokémon's names are not globally unique. Ordinary movement,
  status and character display-name changes remain living state.
- The existing gateway still requires exact player consent. Local creation
  checks include cross-type place conflicts and scenario-reserved identities;
  no remote collision details or hidden source records appear in model context.
- Normal gameplay may not add foundational provenance or revise old canon.
  A trusted initial seed may explicitly supply foundational source IDs.
  Full source verification/adoption policies and world seeding are II.4.1+.
- Trusted direct engine checkpoint clients can append new identities using engine
  origin without a model command ID; the authenticated gateway records the
  original command ID. The registry covers identity establishment, not every
  mutable property or a complete generalized canon-fact/retcon engine.

## Acceptance

Tests cover explicit seed adoption, unchanged legacy checkpoints, normalized
cross-type conflicts including retired places, distinct parents, legitimate
same-name people, cycles and invalid references, normal movement, append-only
identity history, stale/unauthorized creations, private source redaction,
transactional rejection of geography edits and forged provenance, receipt replay,
and branch isolation. Ordinary gameplay, persistence and gateway tests remain
part of the full regression suite.

Next: II.3.2 — player-authorized correction proposals, dependency impact reports,
and immutable before/after audit history. No retcon authority is introduced by
this milestone.
