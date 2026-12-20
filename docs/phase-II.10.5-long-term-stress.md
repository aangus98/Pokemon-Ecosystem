# Phase II.10.5 — Long-term stress testing, and the Phase II.10 exit gate

Roadmap: *Deterministic one-, ten- and hundred-year simulations with tracked resource use and history.* Consequence: *demography, finance, identity and archives survive.*

Exit gate: *a descendant inherits a documented legacy; institutions outlive founders; a 100-year replay retains coherent dates, identities, accounts and archives.* Example: *a field station passes to new directors while its founding research and institutional history remain accessible.*

No canon claims are added. The province, its people and its study are synthetic and original.

## The century scenario

`scenarios/century.ts` founds the Saltmarsh province on 1 April 2027:

- **Places:** three settlements in a temperate maritime region.
- **Economy:** two markets on a road, with fisheries, farms and gardens.
- **Institutions:** a council, a savings bank (with the council as parent), and the Gullhaven Field Station (also with the council as parent) with its institute.
- **People:** six founding couples and four elders.

The station's founder publishes its first study, on tides and shore crabs, through ordinary peer review. She is the player character.

`CenturyRun` advances the province a year at a time. A deterministic yearly "society" step stands in for people's choices. It orders people by birth and register slot, never by identifiers.

- **Settlers:** two or three arrive each year.
- **Partnerships:** unpartnered adults of 20 to 45 pair up if they are not close kin.
- **Wages:** every adult has a wallet and earns a worker's year of wages from what Gullhaven's employers have paid.
- **Levy and grant:** adults pay a tenth of their savings to the council, and the council grants most of its treasury to the station.
- **Research:** the station funds up to 2,000 a year of research, in marine work, agriculture and engineering by turns.
- **Leadership:** acting leaders are confirmed and empty offices filled.
- **Institutes:** one without a living director passes to the station's leader.
- **Wills:** people of 60 make wills in favour of their partner and children.
- **Continued play:** after the player character's death and probate, play continues as their eldest living adult descendant.

Everything else comes from the simulation itself: births, deaths, estates, succession, markets, weather, floods, settlement growth, enterprises, institutional stability, research and the spread of technology.

Each year's report records:

- people living, dead, born, died and settled, and the number of generations;
- the player character, leaders and settlements;
- technologies discovered;
- money issued, transactions and closed years;
- events recorded and routine ticks run;
- the save's size, overall and by section;
- the year's audit issues;
- a SHA-256 digest of the saved world.

Wall-clock cost is measured only with a stopwatch the caller passes in, so the simulation still never reads the clock (II.10.4).

## The world audit

`auditWorld(world)` (`engine/world-audit.ts`) checks four kinds of coherence and lists every problem in plain words:

- **Dates:** nothing is dated in the future; histories, ledgers, journals, chronicles and logs run forward; nobody dies before they are born; parents are born before their children.
- **Identities:** every person, parent, partner, office holder, director, author, wallet and estate names an existing entity of the right kind; the family register and entity status agree on who is dead; no dead person holds office.
- **Accounts:** the books balance and reconcile; every organization's ledger sums to its treasury; no wallet is overdrawn; closed years follow one another.
- **Archives:** every institute's record and directors can be read; every publication's study exists; every settled estate has a legacy.

## `npm run stress`

```bash
npm run stress -- --years 100 --out century.json
```

This runs the province, auditing every year, and saves the world at the replay year (by default halfway). It carries on to the end, then reloads the save and replays the rest, comparing the digest year by year. For runs of 100 years or more it checks the exit gate. It prints a line every ten years and a resource summary, writes the full report as JSON if asked, and exits non-zero on any failed audit, replay or gate check. CI runs it for 100 years.

### Results (seed `century`)

| Date | Living | Dead | Generations | Gullhaven | Reedmoor | Technologies | Save | Year's cost |
|---|---|---|---|---|---|---|---|---|
| 2037 | 62 | 1 | 2 | 2,303 | 390 | 0 | 1.3 MB | 0.4 s |
| 2047 | 114 | 2 | 2 | 4,262 | 362 | 3 | 1.6 MB | 0.5 s |
| 2067 | 234 | 13 | 3 | 2,316 | 567 | 5 | 2.3 MB | 0.7 s |
| 2087 | 361 | 46 | 4 | 2,427 | 1,598 | 5 | 3.6 MB | 1.1 s |
| 2107 | 512 | 101 | 5 | 3,602 | 3,229 | 6 | 4.9 MB | 1.9 s |
| 2127 | 646 | 205 | 6 | 4,650 | 7,277 | 6 | 6.4 MB | 2.5 s |

The 100 years took 117 s, with about 400 MB peak memory. The largest parts of the final save were accounting (2.3 MB), development (1.2 MB), families (0.7 MB) and markets (0.5 MB).

### Exit gate

All checks pass:

- **Replay:** the 50 years replayed from the year-50 save reproduce the original world exactly.
- **Legacy:** the founder (1993–2076) has a legacy recorded at her death, listing her publication and her children. Her two children inherited her estate, and play continued from her to her child and then to her grandchild.
- **Institutions:** the field station, the council and the bank are still active and led by later generations. The institute passed from the founder to her child and then her grandchild. Its founding study and publication remain on record, and the station's history still opens with its founding.
- **Coherence:** every yearly audit is clean. There are 98 closed years of accounts from 2027, and the books balance and reconcile. The chronicle runs from 2027 to 2127, and the dates run year by year to 1 April 2127.

## What long runs exposed, and the fixes

- **Replays couldn't match.** Entities created during play used random identifiers, so two replays named newborns differently. Entities now get identifiers derived from the world's ID and a counter. They keep the UUID shape, are identical on replay, and differ between worlds.
- **Accounts grew without limit.** The journal now keeps the current calendar year and the two before it. Older years are closed into summaries: transaction counts, first and last IDs, totals by cause, and each account's net movement. The balances at the end of the last closed year are kept as opening balances. Statements show a closed year as one line, audits count closed transactions, and a closed transaction can't be reversed.
- **Organization ledgers grew without limit too.** Entries older than the same window are folded into one carry-forward entry, so the ledger still sums to the treasury.
- **Wages spiralled.** Wages rose 1% a day whenever few were out of work, until every employer went broke. Now wages are bid up only by employers whose takings would pay a full staff, and they ease when most workers are employed at a loss.
- **Enterprises nobody could staff were founded and closed by the dozen.** Founding now needs people out of work, and waits a year after the same trade failed in that market.
- **Leadership lapsed.** When nobody in the succession order holds office, the longest-serving other office holder now steps up as acting leader.
- **Each year cost more than the last.** The causes were per-event copying (governments' whole histories copied for every market good each day, and the event queue copied and sorted for each event) and quadratic scans (holdings and social ties in dissemination). These are fixed with targeted copies, an index and a cheap peek. A year now costs 0.4 s at the start and about 2.5 s with 600 people, instead of 27 s by year 92.
- **The institute's record missed its founding publication.** `institutions.recordOf` now also lists publications in the institute's own venue.

## Tests

`tests/century.test.ts`:

1. Closing the books, statements across closed years, refused reversal, reload.
2. Carried-forward organization ledgers and the succession fallback.
3. Derived entity identifiers.
4. The audit catching a parent born after a child, a dead office holder, an unrecorded death and a treasury out of step with its ledger.
5. The first year: founded, audited, reproducible, and no wall-clock reading without a stopwatch.
6. Ten years replayed from a year-5 save matching year for year, with bounded books and leadership filled.

The 100-year run is in CI as `npm run stress`.
