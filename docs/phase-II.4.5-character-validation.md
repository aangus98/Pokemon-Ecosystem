# Phase II.4.5 — Character validation and grounded starting circumstances

The new character creator already accepts unconstrained biographies and occupations. This milestone adds a **separate, trusted starting review** so a biography is not automatically equivalent to an asset, institutional appointment, or NPC's consent.

## What is permitted
- Players may describe any occupation, ambition, family background, or personal history without being assigned a Trainer class.
- Material requests must be explicit. A trusted campaign author supplies a `StartingPolicy`: coin budget, maximum types and quantities of items, and an allowlist of **existing item entities**. Requests exceeding the declared policy are rejected before the player entity is created.
- Accepted money and inventory are issued during initialization, not in a later mutable grant. The review records precisely what was approved and the policy used.
- Position claims must point to an existing institution; relationship claims must point to an existing human. **Both remain unresolved**, even if the player describes themselves as director, a close friend, or a family member. The review never creates a job, ownership, trust, promises, or forced NPC attitude.
- No economy module means no material opening grants. With no review, the earlier character creation behavior remains unchanged (zero coins if economy is enabled).

## API and CLI

`reviewStartingCircumstances(world,draft,request,policy)` is pure and does not change the world. `createReviewedCharacter(world,draft,request,policy)` performs the review and issues a character and immutable review record in a trusted **new world only**. It is not exposed as an unauthenticated player/model action.

The existing `npm run character:create -- character.json new-campaign.sqlite campaign main` accepts two **optional** top-level fields, `startingRequest` and `startingPolicy`. They must appear together:

```json
{
  "startingPolicy": {
    "version": 1,
    "coinBudget": 150,
    "maxItemTypes": 2,
    "maxItemQuantity": 3,
    "allowedItemIds": []
  },
  "startingRequest": {
    "version": 1,
    "coins": 75,
    "items": []
  }
}
```

These fields are added to the same initialization document that contains `worldName`, `startDate`, `seed`, and `character`. For item grants, the referenced ITEM entities must already exist in the world. The basic nine-region CLI seeds only geography, so its default example uses no items; richer scenario setup must register items before reviewing them.

The `startingReview` field is optional in version-three snapshots and survives restore, replay and timeline forks. Ordinary checkpoint commits cannot alter or delete the original record. Later legitimate spending or consumption changes the wallet, **not** the historical allocation.

## Authority and limits

The campaign author—not the character's prose—chooses the starting budget and material allowlist. These are scenario configuration limits, not a universal cap on character wealth or career choice. A "Gym Leader" may still be a valid character concept, but official appointments, salaries, property ownership, starter Pokémon, social consent and exceptional powers need separate engine-supported creation or confirmation workflows. The unresolved records are leads for future play, not verified events.

This phase does **not** implement a general adjudicator of all possible biographies or automated NPC acceptance. The supplied starting policy is trusted configuration; protecting private author tooling remains a deployment responsibility.

## Tests
Five tests verify granted inventory and money, unrestricted occupations, failure without mutation, unresolved claims, restore after spending/moving, profile and review continuity, SQL commit protection, and branch inheritance.

**Next: II.4.6 — A representative full-world campaign start and playable verification.**
