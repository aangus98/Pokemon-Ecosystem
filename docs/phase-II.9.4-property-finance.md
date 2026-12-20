# Phase II.9.4 — Property and finance

## Goal
**Ownership and finance affect life choices.** This phase adds land, farming, loans, banking, grants, taxes and investment, all subject to regional rules.

## The module
`systems/finance.ts` adds the optional `finance` module (version 1). It depends on `economy` and `organizations`, and uses `markets` for farming. New worlds have it turned on. Campaigns that already exist keep the modules they had.

**Holders.** People are `person:<id>` and organizations are `organization:<id>`.

**How money moves.** Every movement is one balanced entry in the II.9.2 books, and the wallet, treasury or producer cash changes with it. To support this, the module adds low-level hooks to the other modules. Each changes a balance without posting, for systems that post their own entry: `economy.adjustBalance`, `organizations.adjustTreasury` and `markets.adjustCash`.

**Authority.** People act for themselves. Acting for an organization needs the power to spend (II.9.1).

## Land
- **Parcels.** A parcel lies at a place and has an area, a use (farmland, residential, commercial or wild), an owner, a value and a title history. The default value comes from `data/property.json`, which is original design.
- **Sales.** Owners sell at an agreed price, which becomes the new value.
- **What blocks a sale.** A sale is refused if a lien is on the title or the parcel secures a loan.
- **Changing use.** A parcel's use can change only where the rules allow it.

## Regional rules
These are II.9.1 policies, collected from every government whose jurisdiction covers the parcel:

| Kind | Value | Effect |
| --- | --- | --- |
| `land-tax` | `{ perHaPerMonth }` | Levied on the 1st of each month and paid to that government. Unpaid tax becomes arrears, and three unpaid levies put a lien on the title. `payTaxArrears` lifts the lien. |
| `transfer-tax` | `{ rate }` | Paid by the buyer on a sale. |
| `land-use` | `{ forbid: [...] }` | Those uses are refused on registration or change of use. |
| `interest-cap` | `{ maxAnnualRate }` | Refuses dearer loans from lenders seated in that jurisdiction. |

## Banking
- **Opening a bank.** An organization opens a bank with a yearly deposit rate.
- **Deposits.** Deposits move into the bank's treasury and are recorded as owed to the depositor. Interest is paid monthly while the treasury can afford it.
- **Withdrawals.** Withdrawals are paid while the bank has the cash.

## Loans
- **Making a loan.** A lender's officer lends for a number of monthly instalments, amortized at the annual rate.
- **Collateral.** Above 500, a loan needs collateral: an unencumbered parcel the borrower owns, worth at least the loan.
- **Repayment.** Instalments fall due every 30 days. A shortfall becomes arrears and is added to the next instalment.
- **Default.** After three missed instalments in a row the loan defaults. Any collateral passes to the lender (foreclosure, recorded on the title), farm shares included. A holder who has defaulted gets no new loan.

## Grants
An organization offers fixed grants from a budget. It can limit them to owners of a given land use, and for a government to land within its jurisdiction. Each holder claims once.

## Farming and investment
- **Starting a farm.** A farmland owner farms a parcel, which creates a II.9.3 producer at that place. Its capacity and crew follow the area. The owner puts in the starting capital and holds all the shares.
- **Investing.** Others invest for new shares at the current book value.
- **Dividends.** On the 1st of each month, cash beyond a 30-day wage reserve is paid to shareholders pro rata.

`netWorth` sums a holder's cash, land, deposits and share of farm cash, less what they owe on loans.

## Tests
`tests/finance.test.ts` covers:
- sales with transfer tax, land-use refusals, monthly land tax, and arrears leading to a lien;
- deposit interest, the interest cap, collateral rules, repayment, default and foreclosure;
- grants limited by jurisdiction and land use;
- a farm, an investor, pro-rata dividends and net worth;
- reloading;
- balanced and reconciled books throughout.
