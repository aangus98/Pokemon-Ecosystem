# Phase III plan (draft for the product owner)

**Status: DRAFT. Not approved.** The development roadmap (December 18, 2026)
ends with Phase II.11. It defines no Phase III, so nothing here comes from the
roadmap. This plan proposes how to take the release from "implementation
complete" to "accepted and playable". It is built only from documented open
work:
- the acceptance ledger (`acceptance/decision-evidence.json`);
- the draft exception requests (`docs/acceptance-exception-requests.md`);
- the roadmap's two release targets and its note that finished milestones
  "do not imply that the full design ambitions, regional content, or all
  acceptance conditions are satisfied".

The milestone order and scope are the owner's call.

## Where things stand

- **Phases II.1–II.11:** all numbered milestones are merged. The suite passes
  (445 tests), and the 100-year stress run passes in CI.
- **Acceptance:** 22 decisions await the owner's confirmation and 7 have
  known gaps. Nothing is confirmed, excepted or deferred yet.
- **Version 1.0 target** (the roadmap's "after II.5"): not met. It needs the
  six real legacy campaign documents.
- **Full Living World RPG target** (after II.11): the code is in place.
  Acceptance is blocked on the owner's sign-offs and on outside material.

## What Phase III would close

| Gap | Decisions and items | Needs from the owner |
| --- | --- | --- |
| The legacy campaign has not been imported (Version 1.0) | 027; II.5 (critical) | The six documents |
| No real AI provider: every reasoner in the tests is synthetic | 001 | A provider choice and an API key |
| Local-only: no hosted deployment or remote clients | 011 | A hosting target and its security requirements |
| No verified canon claims | 003 | Primary sources to verify against |
| No verified travel network; settlements unverified | 002, 021; II.4 connectivity (high), provenance (medium) | Primary sources for maps and distances |
| Narrative intervention may need more than route-change events | 012 | The register's full wording |

## Proposed milestones

Each milestone ends with an exit-gate test, like the II-series phases. Each
updates the acceptance ledger with evidence. No milestone signs anything on
the owner's behalf.

### III.1: Version 1.0, the legacy campaign (blocked on the documents)

- Run the II.5 pipeline on the six real documents: inventory, extraction,
  reconciliation, mechanics conversion, dry run, then activation.
- The documents stay outside the public repository. Only synthetic fixtures
  are committed.
- Anything the documents do not establish stays unknown. Every consequential
  judgement is a correction the owner approves.
- **Exit gate:** the imported campaign resumes in a fresh session with no
  invented facts. It continues through both clients.
- **Closes:** decision 027 and the II.5 critical item, then Version 1.0.

### III.2: A real AI game master

- Add a provider adapter behind the existing provider-neutral `ProviderChain`
  interface. Rules, dice and approvals stay in the engine.
- The API key goes in the environment's secret store, never in the repo or a
  campaign.
- Add a recorded-response test mode, so CI stays deterministic and offline.
- Add a live smoke test that runs only when a key is present.
- **Exit gate:** the II.11 exit gate runs with the real provider standing in
  for one of the synthetic ones. Every proposal is still validated and needs
  the player's approval.
- **Closes:** decision 001.

### III.3: Hosted play

- Choose a hosting target, then add:
  - TLS;
  - account sign-up and recovery;
  - a reviewed remote transport for the existing gateway API.
- Keep loopback as the default. Exposing the gateway beyond the machine is an
  explicit, reviewed configuration.
- Run backups, restore drills, monitoring and account isolation (II.11.4)
  against the hosted setup.
- **Exit gate:** a remote browser and the terminal client play one hosted
  campaign. A backup taken there restores and resumes the same pending
  decision.
- **Closes:** decision 011.

### III.4: Grounded canon and geography (blocked on sources)

- Verify claims into the canon source register from supplied primary sources.
  Each claim cites an exact source.
- Then let rules that wait on verified claims use them, such as type
  interactions.
- Verify settlements and build a sourced travel network: roads, trails,
  waterways, terminals and distances. Unverified links stay labelled
  illustrative.
- **Exit gate:** a sample of verified claims and routes, each traced to its
  source, drives gameplay. Nothing unverified is presented as official.
- **Closes:** decision 003; decisions 002 and 021; II.4 connectivity and
  provenance.

### III.5: Narrative intervention (scope set by the register)

- After the owner reviews decision 012's full wording, extend AI-proposed
  causal events to whatever grounds it requires. Each event stays bounded,
  grounded in recorded state and approved.
- **Exit gate:** a scenario in which each newly allowed kind of intervention
  is proposed, approved or refused, and recorded once.
- **Closes:** decision 012, or confirms that no work is needed.

### III.6: Regional content and playtesting

- The roadmap notes that regional content goes beyond the milestones.
  Possible work:
  - starter scenarios like the Sinnoh fieldwork day for more regions;
  - authored NPC communities, businesses and institutions per settlement;
  - longer automated playtests through the clients.
- All new design data is labelled original and cites the design register.
- **Exit gate:** each region the owner chooses has a playable starter that
  saves, reloads and runs a simulated season without diagnostics findings.

## Recommended order

1. **Owner sign-offs (no code needed):**
   - confirm the 22 decisions that are complete;
   - read decision 012's wording;
   - sign or decline the drafted exceptions and deferrals.

   This makes the current release acceptable on its own terms.
2. **III.2, a real AI game master.** It needs only a provider choice and a
   key, and it is the largest gap in day-to-day play.
3. **III.1, Version 1.0,** as soon as the documents arrive. The roadmap ranks
   it first, and it is the strongest test of continuity.
4. **III.3, hosted play,** once III.2 works locally.
5. **III.4 and III.5,** as sources and the register wording become available.
6. **III.6, content,** ongoing alongside the others.

## Decisions for the owner

1. Is this the right scope for Phase III, or should it carry other
   ambitions?
2. Which AI provider should III.2 target first?
3. Where would hosted play run, and for whom: just the owner, invited
   players, or the public?
4. When can the legacy documents and primary sources be supplied?
5. Which regions should III.6 cover first?
