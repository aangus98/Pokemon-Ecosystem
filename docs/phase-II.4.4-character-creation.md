# Phase II.4.4 — Player-defined character creation

## Decision and scope

The player should be able to inhabit the world as a **person**, not as a mandatory Pokémon Trainer or predefined class. This milestone supports a new player-owned background at campaign initialization with a human identity, home, upbringing, past experiences, chosen occupation and ambitions. Careers, relationships and desires are narrative statements, not automatic achievements or permissions.

This milestone deliberately separates **what the player says about their history** from **what the simulation has independently established**. Entering "Gym Leader" does not create a Gym, give badges or secure an appointment. Mentioning a companion or family member does not create an NPC, imply consent, or grant a Pokémon.

## Data model

`engine/character-creation.ts` provides:
- `CharacterDraft`: chosen identity, preferred name/pronouns/age (optional), starting location ID, hometown ID (optional), upbringing, background, unrestricted occupation, ambitions, optional self-described relationships.
- `CharacterProfile`: versioned, with the real engine-generated permanent player entity ID and creation time.
- `createPlayerCharacter(world,draft)`: trusted initial creation only; requires an active existing place; rejects a second player; creates a human and opens a zero-balance wallet if economy is enabled. Does not create a starter Pokémon, class, job, skills, institutional office, or arbitrary starting cash.
- `validateCharacterProfile`: checks historical origins, player ownership, identity, record shape and cited geographic entities when restoring. Original locations may later close and names can change without deleting personal history.

A new optional `characterProfile` field persists on the v3 world snapshot and is returned only as detached data. Legacy saves with no character profile are byte-compatible. The SQL repository forbids modifying or erasing an established origin during ordinary commits; timeline forks preserve historical profiles.

## Create a nine-region campaign

Use the new CLI to create a database for a new campaign, without changing any existing save.

Create a local `character.json`:

```json
{
  "worldName": "Sinnoh Fieldwork",
  "startDate": "2030-04-01T08:00:00Z",
  "seed": "example-field-campaign",
  "character": {
    "name": "Morgan Field",
    "preferredName": "Mory",
    "pronouns": "they/them",
    "ageYears": 25,
    "startingLocationId": "location-geo-<persistent atlas entity ID>",
    "upbringing": "I grew up on a farm and spent time observing wetlands.",
    "background": "I worked seasonal jobs and learned ecological field techniques.",
    "occupation": "Independent researcher",
    "ambitions": ["Map local wildlife", "Open a small field station"]
  }
}
```

For a real `startingLocationId`, use `atlasEntityId("settlement:sinnoh:sandgem-town")` from `engine/geography.ts`. The place must actually exist in the atlas. The placeholder in the example is intentionally not a valid ID. The optional `hometownId` can refer to any existing location; it is a historical origin, not a travel shortcut.

```sh
npm run character:create -- ./character.json ./new-campaign.sqlite new-campaign main
```

The CLI requires a **new, nonexisting** database file path, seeds the nine-region atlas, creates the chosen player, and initializes revision zero. It does not overwrite other campaigns. This command does not set up HTTP credentials or automatically connect to the model; secure service provisioning and end-to-end campaign verification are separate steps. No transport links are fabricated simply because two towns share a region.

## Next milestone

**II.4.5 — Character validation and grounded starting circumstances.** Develop specific review and consent rules for requested starting roles, assets, relationships and exceptional backstories without arbitrarily restricting personality or occupational choice. The player-authored text is preserved, but future starting benefits must be explicitly budgeted and validated.
