# Phase II.9.2 — Accounting

## Goal
**Money and financial histories reconcile.** This phase adds auditable, balanced records for individuals, households, firms and institutions, and keeps the existing wallet and job interfaces.

## The module
`systems/accounting.ts` adds the optional `accounting` module (version 1), which depends on `economy`. New worlds have it turned on. Campaigns that already exist keep the modules they had.

## Accounts and transactions
- **Holder accounts.** There is one account per holder:
  - `person:<id>` for each wallet;
  - `organization:<id>` for each II.9.1 treasury;
  - `business:<id>` for each shop;
  - `household:<id>` for each household's joint account.
- **System accounts.** These show where money enters or leaves the modelled world:
  - `world:issuance` for opening balances;
  - `world:transport` for fares;
  - `world:delivery-clients` for courier pay;
  - `world:unattributed` for a bare debit or credit that names no counterparty.
- **Transactions.** Every transaction's postings sum to zero, and an unbalanced one is refused.
- **No editing.** The journal is append-only. `reverse` posts the opposite entries, moves the money back in the wallets and treasuries, and keeps both entries. A transaction cannot be reversed if the money has already been spent elsewhere.

## Existing interfaces, unchanged
- **Automatic posting.** `openWallet`, `debit`, `credit` and `purchase` keep their signatures and now post automatically.
- **Naming the other side.** `debit` and `credit` take an optional context (counterparty, memo and cause) so callers can say who is on the other side.
- **Transfers.** The new `economy.transfer` moves money between two wallets as one entry.
- **Where each flow posts:**
  - careers wages go from the employer's payer to the employee;
  - II.8.4 grants go from the institution's payer to the applicant;
  - deliveries are paid by `world:delivery-clients`;
  - fares go to `world:transport`;
  - organization deposits, payments, wages and transfers go between the person and the treasury, or between treasuries.
- **Reloading.** Restoring a save posts nothing.

## Households
- **Forming one.** `formHousehold` groups people, and each person can belong to only one household.
- **The joint account.** Members `contribute` to it and `draw` from it.
- **Household statements.** A household statement combines the joint account with the members' wallets and shows only movements that cross the household's boundary.

## Statements
`statement(account or accounts, {from, to})` gives:
- the opening balance at `from`;
- each entry, with its counterparties and a running balance;
- the closing balance.

## Audit
`audit()` checks that every transaction balances and that the books as a whole sum to zero. It reconciles every wallet and every organization treasury against its account, and reports:
- money issued into the world;
- money left unattributed.

A save made before accounting existed will not reconcile at first. `adoptOpeningBalances` posts each difference as a labelled opening entry with cause `adoption`, and nothing is hidden.

## Tests
`tests/accounting.test.ts` covers:
- wallet activity posted through the existing interfaces;
- attributed wages, grants and organization money, with statements;
- households;
- reversals;
- adopting balances from an older save;
- reloading.
