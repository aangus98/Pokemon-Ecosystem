# Phase II.9.1 — Organizations

## Goal
**Organizations act as permanent entities.** Governments, universities and companies have jurisdictions, leadership, staff, policies, goals and accounts.

## The module
`systems/organizations.ts` adds the optional `organizations` module (version 1), which depends on `economy`. New worlds have it turned on. Campaigns that already exist keep the modules they had.

The roadmap calls this milestone "Institutions". The module is named `organizations` because `institutions` already holds the II.8.4 research bodies.

## Founding
`found` creates an organization of one of these kinds:
- government
- university
- company
- research station
- guild
- charity

Every organization is also a world entity: a business for a company, an institution for every other kind. It sits at a place and outlives the people in it.

## Jurisdictions
- **Who has one.** Only a government has a jurisdiction: a place together with every place nested inside it. The government must sit inside that territory.
- **Parent governments.** A government can sit under a parent government, and its territory must then lie inside the parent's.
- **Lookups.** `governmentsOver(place)` lists the governments that cover a place, innermost first.

## Leadership and succession
- **Offices.** Each office carries powers: `appoint`, `hire`, `spend`, `set-policy` and `set-goals`. The leader's office carries all of them.
- **Permission checks.** Every action checks that the person holds the power for it, or refuses with a reason such as "Governor Vale does not have the power to set policy for Saltmarsh Council."
- **Vacancies.** In the daily round, an office whose holder has died or is no longer active becomes vacant. The leader's office is then filled from the succession order, and the heir serves as acting leader. If no one is in line, the office stays vacant.
- **Filling the top post.** A parent government's appointer can fill a leader's office, and so can the leader.

## Staff
- **Hiring.** People are hired with a role and a weekly wage. Wages are paid each week from the treasury.
- **Arrears.** When the treasury cannot pay, the shortfall is owed as arrears and settled first once money arrives.
- **Leaving.** Anyone leaving is paid the part week they worked. An organization cannot release someone until it can settle what it owes them.

## Policies
- **Adopting.** A policy has an ID, a title, a kind and a value. Policies are adopted and repealed by those with the power. A repealed policy stays on record.
- **Reach.** `policiesAt(place)` collects the policies in force from every government over that place. They stop at the border. A non-government organization's policies apply only to itself.

## Goals
A goal measures the treasury, the staff count, or a reported figure, against a target and a deadline. The daily round marks it met when the target is reached, or missed when the deadline passes.

## Accounts
- **Treasury and ledger.** Each organization has a treasury and a ledger.
- **Money in and out.** `deposit` takes money from a person's wallet. `pay` sends it to a person, and `transfer` sends it to another organization. Both need the power to spend.
- **Ledger entries.** Every movement is a ledger entry, wages included. `reconcile` checks that the balance equals the sum of the ledger.
- **What comes next.** II.9.2 extends this into full balanced accounting.

## Dissolution
Only the leader or the parent government can dissolve an organization, and it needs:
- a reason;
- an empty treasury;
- no wages owed;
- no active member organizations.

The organization's entity becomes inactive and its history is kept.

## History and determinism
- **History.** Every decision, appointment, vacancy, policy, goal outcome and dissolution is recorded, along with who made it.
- **Daily round.** The `organizations.day` round is scheduled lazily at midnight. Organizations are processed in ID order.
- **Ledger IDs.** Ledger IDs come from a counter.

## Tests
`tests/organizations.test.ts` covers:
- organizations as entities;
- nested jurisdictions and the reach of policies;
- powers and refusals;
- succession after a death, and a vacancy filled by the parent government;
- deposits, payroll, arrears, transfers and goals;
- final pay, dissolution and reconciliation;
- reloading.
