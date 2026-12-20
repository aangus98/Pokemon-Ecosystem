# Phase II.11.5 gap closure

This work closes the acceptance gaps that code and tests can close. Each
resolved item in `acceptance/decision-evidence.json` cites the tests below.
Nothing here confirms a decision or approves an exception: that is still the
owner's call.

## Places below settlements (decision 021; II.4 geographic hierarchy)

A settlement can now hold **districts**, **properties**, **buildings** and
**sites**. A site is a room, yard, dock or other spot. These kinds are
original game design (source: living-world-design-register).

They are stored as an optional `placeKind` on a location entity. Regions,
settlements, landmarks and habitats carry none, so older saves load
unchanged.

The nesting rules live in `engine/places.ts`:

| Kind | May lie inside |
| --- | --- |
| district | a settlement or landmark, or another district |
| property | a settlement or landmark, or a district |
| building | a settlement or landmark, a district or a property |
| site | any location, including another site |

Two more rules apply:
- None of these kinds may sit directly in a region.
- A settlement, landmark or habitat may sit in a district, but not in a
  property, building or site.

The rules are enforced in three places:
- `addOriginalPlace`;
- authored atlases (`validateAtlas`);
- world validation, so a hand-edited save that breaks them is refused on load.

## Persistent businesses (II.4)

A company is founded with its seat in a building. It has a proprietor, an
appointed clerk on staff and a treasury. A parcel at the property is owned by
the company.

After a SQLite commit and reload, all of these are unchanged:
- the business entity, its name and its premises;
- the office holders and staff;
- the parcel's owner and place.

The reloaded campaign keeps running and saving.

## Established characters and flexible starts (decision 014; II.4)

A character reviewed under a campaign budget of 250,000 starts with 200,000
coins and supplies.

The trusted campaign initializer then makes the character's claims real
through the institutions themselves:
- the institute appoints them to the office they claimed;
- a registrar assesses them and awards a credential;
- they are registered as owner of a house parcel;
- a companion is registered to them.

All of it reloads from SQLite.

There is no universal wealth cap. One campaign grants 5,000,000. Another,
with a 500 budget, refuses that same request and changes nothing. That
campaign keeps an exceptional background ("Fleet owner") even when the
character's assets are modest.

**Creation-time attributes.** The reviewed creation request itself can also
carry:
- **personality traits:** the engine's ten traits, 0–100. They are recorded
  as the player's own and never used to steer the player;
- **a birth date:** the families module records it, so age and life stage
  follow. A stated age must match it;
- **prior learning:** background hours per skill, each within the policy's
  `maxBackgroundHours`. These become real proficiency through the education
  module;
- **appearance**, in the player's words;
- **a starting companion:** a Pokémon of a species the policy allows. It is
  placed at the starting location, in the character's care with the policy's
  ration, and gets a body when physiology is enabled.

Every choice is checked before anything is created. A refused request changes
nothing. A policy without the new fields grants none of them, so earlier
campaigns behave as before. All of it reloads from SQLite. This closed the
gap then recorded on decision 014. The III.0 audit later reopened 014 on the
owner's reading of its full-control mandate.

## Organic local generation (II.4)

A player standing in a building asks the gateway to create a place. The new
place becomes a site inside that building. The commit:
- adds no route;
- rewrites no existing entity;
- revises no established canon identity;
- appends one `identity_established` history entry.

## Ledger completeness (decision 005)

`saves/persistence/ledger-audit.ts` audits a campaign database read-only. It
checks that:
- every revision after a root was made by a recorded command;
- every such revision has at least one ledger record;
- every ledger record names a registered source and a correlation ID.

It runs in four places:
- the Phase II.11 exit gate, on the original and the restored campaigns
  (browser, terminal, two AI providers, backup and restore);
- the correction tests;
- the module-upgrade test;
- a test that smuggles in an unledgered revision and sees it reported.

A static test pins the repository's write paths:
- only `ledger.ts` and `sqlite-repository.ts` insert checkpoints, history or
  commands;
- checkpoints are written only by the seed, fork, legacy-import and commit
  paths;
- every commit path requires history.

## What stays open

These need material this repository does not have:

| Item | Why it stays open |
| --- | --- |
| II.5 legacy campaign (critical); decision 027 | Needs the six real legacy documents |
| II.4 regional connectivity (high); decisions 002 and 021 | Needs verified routes and distances from sources |
| II.4 geographic provenance (medium) | Needs primary sources |
| Decision 003 | The canon source register still holds zero claims |
| Decisions 001 and 011 | Need a hosted AI provider and a hosted deployment |
| Decision 012 | Needs a check against the register's full wording |

For each of these, the owner can either supply what is needed or approve an
exception for this release.
