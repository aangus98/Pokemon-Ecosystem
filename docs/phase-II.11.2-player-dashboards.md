# Phase II.11.2 — Player dashboards

All of a player's personal world information is now in one interface. The
graphical client has eight views: **Play** (from II.11.1) and seven
dashboards, **Map**, **Character**, **Pokémon**, **Journal**, **Family**,
**Finance** and **Timeline**.

## The gateway contract

The gateway answers each dashboard as an ordinary player query:

```json
{ "kind": "dashboard", "section": "family" }
```

`section` is one of `map`, `character`, `companions`, `journal`, `family`,
`finance` or `timeline`. Anything else, or any extra field, is refused as
malformed. The view's `dashboard` field holds:

| Field | Contents |
| --- | --- |
| `title` | Heading for the section |
| `summary` | Labelled values (for example name and age, or net worth) |
| `tables` | Titled tables of rows; a row may link to a known entity |
| `map` | Known places (here, visited, known) and the routes between them |
| `family` | Relatives with relation, generation, birth, death and parents |
| `timeline` | Dated personal events, newest first |

The dashboards are projected in `engine/gateway/dashboards.ts`. The reader
is the same player context reader as `status` and `known_history`: it loads
the stored checkpoint for the authenticated scope and revision, and plays as
no one but the authenticated character. Every client, including the terminal
client and an AI reasoner through the model credential, can read them. The
graphical client only lays them out.

## What each dashboard shows, and what it withholds

- **Map.** Places the player is at, has been to, has seen signposted from
  somewhere they have stood, or has records naming. Routes are shown only
  from places the player has been, with nominal minutes and any transport and
  fare. A route's present closure is shown only where the player is standing,
  because they would not know it anywhere else. There are no coordinates: the
  client draws the places in layers by the number of known routes from where
  the player is.
- **Character.** Name, age and life stage, birth date, family name, partner,
  self-authored occupation, upbringing and ambitions, and location. Also the
  player's own will and retirement, skills with proficiency and hours,
  credentials (a revocation is shown) and career.
- **Pokémon.** The player's companions: species, age, life stage, experience
  and completed evolutions. Live nutrition, energy and health appear only
  while a companion is with the player, the same rule as the status view.
- **Journal.** The player's known history, newest first, with counts by topic.
- **Family.** Recorded parents, grandparents, siblings, partners, children and
  grandchildren, each with what they are to the player, birth and death dates
  and parents. It never shows a fixed lifespan or a planned birth, and it adds
  no one the player is not related to.
- **Finance.** Cash, deposits, land, farm shares, debts and net worth, plus
  inventory, bank deposits, land parcels, loans, inheritances and the player's
  own recent account entries (including closed-year summaries). Other people's
  wallets, deposits and wills, and organisations' books, stay private.
- **Timeline.** Birth, family events, credentials, career moves, loans, land
  acquired, inheritances and dated personal records, newest first. Records from
  before play resumed keep their own dates in their text.

Times before play began are valid history, so a character born decades before
the campaign has a birth date and appears in their family tree.

## Interface

A navigation bar under the header switches views. Refresh updates the
current view. "details" on any row or event opens the entity's visible record
in Play. The map is an SVG drawing: the player's place, visited places and
known places, with minutes on each route. The family tree is laid out by
generation. All text is inserted as text, and the page keeps the strict
policy from II.11.1.

## Verification

- `tests/dashboards.test.ts` (3 tests):
  1. The query is part of the validated contract, and unknown sections or
     extra fields are refused.
  2. On a synthetic settlement with a partner, a child, a neighbour, a job, a
     skill, a will and a loan, the character, family, finance and timeline
     dashboards show the player's own records. They do not show the
     neighbour's money, deposits or name, anyone's fixed date of death, or a
     planned birth.
  3. On the expedition, the map shows only routes from where the player has
     stood, at their real durations, with signposted places not yet visited.
     A companion's condition appears only while it is present, and a hidden
     NPC observation appears in no dashboard.
- `tests/web-client.test.ts` now also reads a dashboard through the client
  host and checks that an unknown section is refused.
- Chromium checks against the expedition demo and a 12-year settlement
  campaign rendered all seven dashboards with no console errors.

The canon source register still holds zero claims.
