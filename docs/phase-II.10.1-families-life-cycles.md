# Phase II.10.1 — Families and life cycles

Roadmap: *Aging, births, deaths, partnerships, family trees and species-specific Pokémon lifecycles.* Consequence: *people and Pokémon exist across full lifetimes.*

The life-cycle values and given names (`data/lifecycle.json`) are original design data ("living-world-design-register"). No canon claims are added. Tests use synthetic people and the existing design species.

## People

`world.families.recordPerson(id, { born: "YYYY-MM-DD", canBearChildren?, familyName?, parents? })` records a person's birth. The family name defaults to the last word of the person's name. The module then gives:

- `ageOf(id)`, which counts whole years on the calendar and stops at death;
- `stageOf(id)`: child (0–12), adolescent (13–17), adult (18–64), elder (65+), or deceased.

Moving to a new stage is logged on the birthday ("Nell Ostrow came of age (18).").

**Lifespans** are fixed when a person is recorded. Each is drawn from a Gompertz mortality curve, given the age the person has already reached, from the world seed and their place in the register; the cap is 112. The median is in the high 70s to 80s. The fated date is kept in the save and is not shown through `person()`.

When the day comes, the person dies and their entity is marked deceased. Any partnership ends with the partner widowed, and the person stays in the tree.

## Partnerships, births and adoption

- `partner(a, b, { kind: "marriage" | "partnership", familyName? })` needs two living adults who are not already partnered and are not close kin. Close kin means lineal relatives, siblings, and a parent's sibling or sibling's child; cousins may partner. Each partner gets a family tie in the social network (II.6.4).
- **A family planned in advance.** A partnership in which a partner can bear children draws its family size once, from 0 to 4, weighted toward 2. It then dates each birth ahead of time: the first within about 1–4 years, and later children 1.5–4 years apart. A birth happens on its date only if the partnership still holds and the bearing partner is alive and aged 18–45.
- A newborn is a new person at the bearing partner's place. Their name is drawn from the given-name list, followed by the family name. Their parents are recorded and family ties are made.
- `separate(id, reason)` ends a partnership and its plans.
- `adopt(child, partnership)` makes a recorded minor the partners' child.

## Pokémon

Every Pokémon with a body (II.7.2) follows its species' biology (II.7.1).

- **Stages:** it is young until its maturity age, then an adult, then an elder for the last quarter of its life.
- **Death:** its lifespan is the species' lifespan times an individual factor of 0.8–1.15, fixed the first time it is seen. When that day comes it dies, and its body stops ageing.
- **Breeding:** `breed(a, b)` needs two adults of the same species, in its breeding season, that are not close kin and have no clutch still incubating. The clutch size is in the species' range. It hatches after the species' incubation into young with bodies aged 0, whose genes are inherited from both parents (`biology.inherit`).

## The family tree

- `parentsOf`, `childrenOf`, `siblingsOf`, `ancestors` and `descendants` list relatives.
- `tree(id, { up, down })` draws a nested tree with birth and death dates and partners.
- `relation(of, to)` names any kinship: parent, great-grandchild, sibling, half-sibling, parent's sibling, sibling's child, first cousin, second cousin once removed, and so on. It gives partner for partners and null for people who are not related.
- `events(id?)` lists every birth, partnership, separation, adoption, clutch, hatching, coming of age, maturing, growing old, death and widowhood.

## Determinism and persistence

Every life date is a midnight fixed in advance, from the world seed and register order, never from entity IDs. Lives therefore come out the same however the world is stepped. Everything is saved under `families`, and a reloaded world goes on to the same births and deaths as the original.
