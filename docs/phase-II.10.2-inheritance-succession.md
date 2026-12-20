# Phase II.10.2 — Inheritance and succession

Roadmap: *Retirement, estates, careers, institutional transfer and voluntary descendant character selection.* Consequence: *new generations inherit recorded legacies.*

No canon claims are added. The tests use synthetic people and places.

## Wills and intestacy

`world.inheritance.makeWill(person, { heirs: [{ heir, share }], bequests?, successors? })`:

- **Who may make one:** a living adult (II.10.1).
- **Heirs:** `person:<id>` or `organization:<id>`, with shares that add up to 1.
- **Bequests:** give a parcel (`"cottage"`), a person's shares in a farm (`"farm:<id>"`) or a companion (`"companion:<id>"`) to a named heir.
- **Successors:** name who should direct each research institution the person leads.

A new will replaces the old, and every version is kept (`willHistory`).

`heirsOf(person)` shows who would inherit, and on what basis. Under a will, an heir who has died since drops out and the other shares are rescaled. Without one, intestacy applies:

1. a partner at the time of death takes half, and the living children share the other half;
2. a partner with no children takes all, and children with no partner share all;
3. otherwise the living parents, then the living siblings;
4. otherwise the innermost government over the place the person lived.

## Estates

Families reports each death. The estate opens that day and is settled after 14 days of probate:

1. Bank deposits are drawn, and loans are repaid from the estate's cash. A loan it cannot repay takes its collateral parcel; an unsecured remainder is written off.
2. Each parcel, with the farm shares on it, goes to its bequest or to the principal heir.
3. Other farm shares and the cash are divided by the heirs' shares (`finance.settleEstate`). Each movement is a balanced accounting entry.
4. Companions go to their bequest or to the principal human heir (`companions.reassign`).
5. Any employment ends.
6. Each research institution the person directed passes to the successor named in the will, or else to its longest-standing member (`institutions.handOver`). The directorship history and the institution's studies and publications stay on record (`institutions.recordOf`).
7. Organization offices follow their II.9.1 succession order, so a field station's deputy steps up as acting director and its founding stays in its history.

`estate(person)` gives the settlement, line by line. `inherited(heir)` lists everything an heir received, and from whom.

## Retirement

`retire(person, { successors })` ends the person's employment. Each organization office passes to the named successor (appointed by the retiree) or is vacated, and institutions are handed on in the same way as at death. A retired person stays alive and active, and can retire only once.

## Legacies

At retirement and at death a **legacy record** is drawn up and frozen. It holds:

- birth, death and age; partners and children;
- careers with dates;
- offices held, organizations founded and institutions directed (with dates);
- publications;
- the estate's distribution;
- the full life story from the families log.

`legacy(person)` returns the latest record, and `legacyHistory(person)` returns every one.

## Continuing as a descendant

Once the player's character has died or retired, `successorsForPlay()` lists their living adult descendants. Each comes with their kinship and what they inherited. Partners and minors are not offered. Nothing happens on its own: the player picks with `continueAs(person)`, which makes that person the player character and records "continued by Juno Strand, grandchild" in the predecessor's legacy.

## Persistence

Wills, estates, inheritances, retirements, legacy records and continuations are saved under `inheritance`. Institutions save their directorship history. A world reloaded during probate settles exactly as the original would have.
