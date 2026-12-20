# Acceptance exception requests (draft)

**Status: DRAFT for the product owner. Nothing here is approved.**
`acceptance/decision-evidence.json` holds no exceptions and no deferrals.
Each request below takes effect only if the owner:
1. copies its entry into the ledger: an exception into the `exceptions`
   list, a deferral onto its open item;
2. fills in their own name and the approval date;
3. commits the change.

A test checks that every draft entry below would validate once those two
fields are filled in. The same test checks that the ledger itself holds no
exceptions or deferrals until that happens.

## How exceptions work

An exception settles one **decision** whose known gaps can't be closed for
this release. It doesn't change the evidence: the decision's cited tests must
still pass, and an exception never hides a failing test. An excepted decision
shows as `excepted`, with the approver, date and reason, in the acceptance
report and the review sheet.

**Open items are deferred, not excepted.** Exceptions apply to decisions.
Two open items block the release whatever happens to the decisions:
- II.5 legacy campaign acceptance (critical);
- II.4 regional connectivity (high).

A **deferral** is the owner's signed decision to ship without an open item
for now. To record one, set the item's `status` to `"deferred"` and add a
`deferral` with a `reason`, `approvedBy` and `approvedOn`. The ledger refuses
a deferral that is missing any of these.

A deferred item is reported as a note, naming who deferred it and when,
instead of as a blocker. It is not marked resolved: the work stays to be done.
Section C drafts both deferrals.

## Summary

| # | Target | Gap | Recommendation |
| --- | --- | --- | --- |
| A1 | Decision 001 Collaborative AI Game Master | No hosted AI provider exercised | Except |
| A2 | Decision 011 Platform-Independent Architecture | Loopback-only; no hosted deployment | Except |
| A3 | Decision 003 Grounded Reinterpretation of Pokémon Canon | Zero verified canon claims | Except |
| A4 | Decision 002 Hybrid World Generation | Connectivity and settlements unverified | Except |
| A5 | Decision 021 Hierarchical Geography and Spatial Simulation | Connectivity illustrative | Except |
| A6 | Decision 027 Structured Legacy Campaign Import | Real legacy campaign not imported | Except only with C1 |
| B1 | Decision 012 Emergent Storytelling with Controlled Narrative Intervention | Broader causal events needed (owner's plan) | Do the work in III.5 |
| B2 | Decision 014 Fully Customized Character Creation | Closed by work (see below) | No exception needed |
| C1 | Open item: legacy campaign acceptance (II.5, critical) | Six documents not supplied | Defer |
| C2 | Open item: regional connectivity (II.4, high) | No verified network | Defer |

Geographic provenance (II.4, medium) is reported but doesn't block, so no
request is drafted for it.

## A. Exceptions recommended

These gaps need material from outside the repository: a hosted service,
licensed sources, or the owner's own documents. Each request says:
- what still holds (the passing evidence);
- what is deferred;
- the risk of shipping without it;
- what would close the gap later.

### A1. Decision 001: Collaborative AI Game Master

**Deferred:** exercising a real hosted AI provider. Every reasoner in the
tests is synthetic.

**What still holds:**
- AI proposals go through the provider-neutral interface and need the
  player's approval;
- the AI cannot supply dice or bypass rules;
- providers fail over and can be replaced, and none is recorded in the
  campaign (II.11.4).

**Risk:** a real model may produce proposals that the synthetic reasoners
never did. The gateway still validates and gates every proposal, so the risk
is to quality, not to integrity.

**Closes when:** a hosted provider is connected and the exit gate runs
against it.

```json
{
  "decisionId": "001",
  "reason": "No hosted AI provider is available for this release. The provider-neutral gateway, player approval, rule enforcement and provider failover are proven with synthetic reasoners (II.2, II.11.4). Deferred: an end-to-end run against a hosted model; to be closed when one is connected.",
  "approvedBy": "OWNER NAME",
  "approvedOn": "YYYY-MM-DD"
}
```

### A2. Decision 011: Platform-Independent Architecture

**Deferred:** hosted deployment and a remote client transport. The gateway
listens only on loopback.

**What still holds:**
- browser and terminal clients share one campaign through the same gateway
  API;
- accounts are isolated;
- backups, restores and monitoring work (II.11.1–II.11.4).

**Risk:** remote access needs TLS, account management and a public network
exposure that haven't been built or reviewed. Keeping the gateway on loopback
is deliberate until they are.

**Closes when:** a hosted deployment with a reviewed remote transport exists.

```json
{
  "decisionId": "011",
  "reason": "This release is local-only by design: the gateway binds to loopback and is not exposed to the internet. Platform independence is shown by browser and terminal clients sharing one campaign through the same API (II.11). Deferred: hosted deployment and a reviewed remote transport.",
  "approvedBy": "OWNER NAME",
  "approvedOn": "YYYY-MM-DD"
}
```

### A3. Decision 003: Grounded Reinterpretation of Pokémon Canon

**Deferred:** verified official claims. The canon source register holds zero
claims, so grounded rules rest on original design data, which is labelled as
such.

**What still holds:**
- official facts require pinned, verified sources before any rule may use
  them;
- original design data is marked as original and cites the design register;
- type interactions apply only from verified claims (none yet).

**Risk:** some behaviour is original rather than canon-grounded. That is
disclosed in the data, and no fact is claimed as official.

**Closes when:** primary sources are supplied and claims are verified into
the register.

```json
{
  "decisionId": "003",
  "reason": "No primary canon sources have been verified for this release, so the canon source register holds zero claims. The verification pipeline is in place and refuses unverified facts, and all current rules are labelled original design. Deferred: verified official claims; to be closed when primary sources are supplied.",
  "approvedBy": "OWNER NAME",
  "approvedOn": "YYYY-MM-DD"
}
```

### A4. Decision 002: Hybrid World Generation

**Deferred:**
- full verified nine-region connectivity;
- verifying the seeded settlements, which remain reference candidates.

**What still holds:**
- the nine-region atlas with stable identities;
- original places nested below settlements (II.11.5 gap closure);
- organic local generation that adds no routes and revises no canon;
- the nine-region starter campaign.

**Risk:** travel between regions uses illustrative links and distances.
Settlement names are candidates, not verified facts.

**Closes when:** connectivity and settlements are checked against sources
(see C2).

```json
{
  "decisionId": "002",
  "reason": "Verified regional connectivity and settlement sources are not available for this release. Hybrid generation is shown by the nine-region atlas, original places below settlements, and routeless organic generation. Deferred: a verified travel network and verification of seeded settlements, which stay labelled as reference candidates.",
  "approvedBy": "OWNER NAME",
  "approvedOn": "YYYY-MM-DD"
}
```

### A5. Decision 021: Hierarchical Geography and Spatial Simulation

**Deferred:** a verified regional travel network.

**What still holds:**
- the full hierarchy, from regions through settlements, districts,
  properties and buildings to nested sites, with nesting enforced on save
  and load;
- deterministic terrain- and mode-based travel.

**Risk:** the same as A4. Distances between places are illustrative.

**Closes when:** C2 is done.

```json
{
  "decisionId": "021",
  "reason": "The geographic hierarchy is complete and enforced (regions to nested sites), and travel is deterministic, but no verified source for regional links and distances is available for this release. Deferred: a verified regional travel network; current links remain illustrative.",
  "approvedBy": "OWNER NAME",
  "approvedOn": "YYYY-MM-DD"
}
```

### A6. Decision 027: Structured Legacy Campaign Import

**Deferred:** importing and accepting the real six-document legacy campaign.
The pipeline is proven only on synthetic documents.

**What still holds:**
- extraction, reconciliation and approval;
- dry-run activation;
- refusal to invent missing facts.

All of these are tested on synthetic fixtures.

**Risk:** the real documents may contain cases the fixtures don't. This
exception only makes sense together with C1. Without C1, Phase II.5 still
blocks the release.

**Closes when:** the owner supplies the documents and accepts the import.

```json
{
  "decisionId": "027",
  "reason": "The real legacy campaign documents are not available for this release. The import pipeline (extraction, reconciliation, approval and dry-run activation, refusing to invent missing facts) is proven on synthetic documents. Deferred: importing and accepting the real campaign, together with Phase II.5 acceptance.",
  "approvedBy": "OWNER NAME",
  "approvedOn": "YYYY-MM-DD"
}
```

## B. Exceptions not recommended

### B1. Decision 012: Emergent Storytelling with Controlled Narrative Intervention

**Update (III.0 audit):** the owner's Phase III plan states that decision 012
permits causally supported AI-proposed events beyond route changes. The gap
is therefore scoped work for III.5, not a wording question. The draft below
is kept only in case the owner chooses to ship before III.5; it is not
recommended.

```json
{
  "decisionId": "012",
  "reason": "The register's full wording requires narrative intervention beyond the route-change grounds implemented in II.3.5. Deferred to a later phase: [OWNER TO DESCRIBE THE MISSING SCOPE].",
  "approvedBy": "OWNER NAME",
  "approvedOn": "YYYY-MM-DD"
}
```

### B2. Decision 014: Fully Customized Character Creation

**Closed by work, so no exception is needed.** The reviewed creation request
now carries, within the campaign's policy:
- personality traits;
- a birth date, which sets age and life stage;
- prior learning, as background hours per skill;
- appearance;
- a starting companion of an allowed species.

See [phase-II.11.5-gap-closure.md](phase-II.11.5-gap-closure.md).

**Update (III.0 audit):** the owner's Phase III plan reads 014 as full owner
control of the starting character. Family, qualifications, property and
institutional history are not yet part of the creation request, and policy
limits can refuse the owner's choices, so 014 is partial again. This is
work for III.3 and III.6, not an exception.

## C. Open-item deferrals

### C1. Legacy campaign acceptance (II.5, critical)

**Request:** defer Phase II.5 acceptance to the release after the owner
supplies the six legacy documents. Nothing is imported or invented
meanwhile. The private documents stay outside the public repository.

**Effect:** the release ships without the legacy campaign. New campaigns are
unaffected.

Merge into the `legacy-campaign-acceptance` open item:

```json
{
  "id": "legacy-campaign-acceptance",
  "status": "deferred",
  "deferral": {
    "reason": "The six legacy campaign documents are not available for this release. Phase II.5 acceptance is deferred until they are supplied; nothing is imported or invented meanwhile, and the private documents stay outside the public repository.",
    "approvedBy": "OWNER NAME",
    "approvedOn": "YYYY-MM-DD"
  }
}
```

### C2. Regional connectivity (II.4, high)

**Request:** defer verified roads, trails, waterways, terminals and realistic
distances until sources are available. Current links stay labelled
illustrative.

**Effect:** travel works, but distances are illustrative. Pairs with A4 and
A5.

Merge into the `ii4-regional-connectivity` open item:

```json
{
  "id": "ii4-regional-connectivity",
  "status": "deferred",
  "deferral": {
    "reason": "No verified source for roads, trails, waterways, terminals and distances is available for this release. Verified regional connectivity is deferred until sources are supplied; current links stay labelled illustrative.",
    "approvedBy": "OWNER NAME",
    "approvedOn": "YYYY-MM-DD"
  }
}
```

## What approval would change

If the owner approves A1–A6 and both deferrals (C1, C2), then decides B1,
the report would show:
- 21 decisions awaiting confirmation;
- 6 excepted;
- 012 and 014 still partial until their III.5 and III.3/III.6 work is done;
- no open item blocking: the two deferrals and geographic provenance appear
  as notes.

The release becomes ready only once the owner has also confirmed the 21
decisions with complete evidence, and 012 and 014 are complete. Each confirmation is recorded on the
decision itself.
