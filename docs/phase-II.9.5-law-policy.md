# Phase II.9.5 — Law and policy

Roadmap: *Institutional decision-making, permissions, research ethics, commerce and competition regulations.* Consequence: *authorities act within defined powers.*

All names and figures here are original design data ("living-world-design-register"); no canon claims are added.

## Charters: defined powers

`governance.grantCharter(orgId, { competences, decision, body? }, by)` gives a government its competences, meaning the kinds of policy it may make. The parent government's leader grants it, or the organization's own leader if it has no parent. Once an organization has a charter:

- a policy of a kind outside its competences is refused ("X has no power over land-tax.");
- an **executive** charter lets its leader (or anyone holding `set-policy`) adopt and repeal policy directly;
- a **vote** charter names a body of at least three members. Direct changes are refused ("decides policy by vote: propose it.").

Organizations without a charter keep the II.9.1 behaviour.

## Decisions

- `propose({ orgId, by, action, reason })` puts an adopt or repeal action to the body. The proposer votes yes.
- `vote(id, member, yes)`. A strict majority of the whole body enacts the proposal; half or more against rejects it. Enactment is recorded with its authority, e.g. "by vote on proposal-0001 (2 for, 0 against)".
- `annul(child, policyId, by, reason)`: a parent government with `set-policy` can strike down a subordinate's policy. Both records show the annulment.

## Permits and research ethics

A `permit-required { activity }` policy makes an activity at a place need a permit from the policy's author. `grantPermit` is limited to that author's jurisdiction and sets an expiry; `revokePermit` cancels a permit. `requiresPermit(holder, activity, place)` gives the refusal text. Field census sampling (II.8.3) now checks for a `research` permit at the site.

## Commerce and competition

| Policy kind | Effect |
| --- | --- |
| `export-ban { good }` | Merchants ship none of the good out of markets in the jurisdiction; both markets show the cause. |
| `price-cap { good, max }` | The market price is held at or below `max`, and the cause is shown. |
| `max-market-share { share }` | `finance.farm` refuses a new producer if its controller, the largest shareholder, would then hold more than that share of the good's capacity at the market. |

## Standing orders

An executive authority may set `standingOrder({ trigger, policy, minDays })` with one of two triggers: a price at or above a multiple of normal, or stock below a number of days of demand, at a market in its own jurisdiction. Each day, while the trigger holds, the order enacts its policy (authority "standing order <id>") and logs the reading, e.g. "Grain at Saltmarsh costs 9.1 (2.28× normal)". Once the trigger no longer holds and `minDays` have passed, the order lifts the policy. This is how institutions respond to a supply shock with no player involvement. The test drives it with heavy rain on Riverside's fields and road.

## Persistence

Charters, proposals, permits, standing orders and the decision log are saved under `governance` and restored silently.
