# Pokemon-Ecosystem

A persistent world simulation with timed actions, NPC routines, and wildlife behavior.

## Play the Saltmarsh Expedition

Use Node.js 24 and run:

```sh
npm ci
npm run expedition
```

You start at the general store with 12 coins, one ration, and a hungry, tired Turtwig. The parcel for the survey office pays 24 coins if you deliver it by 09:00 on May 30. The first estuary observation is planned for falling tide that morning, with a low-tide follow-up on May 31. Both days use the in-game UTC clock.

- `status` shows the clock, nearby trails, wallet, supplies, and companion condition. `go office` travels to the survey office.
- Use `accept` and `deliver` for the parcel. `buy 1` buys a ration at the store. `feed` takes 10 minutes and spends a ration. `rest` takes 30 minutes.
- If a notice interrupts an action, read it with `notices`, then use `ack` and either `resume` or `cancel`.
- At the estuary or pond, `survey 15` records a 15-minute interval. Compare visits with `log`. At the survey office, use `report <your hypothesis>` while Mara is present. Use `reports` to revisit saved feedback.
- `wait <minutes>` advances time. The world continues after the two-day briefing. Revisit the pond in the early evening before and after June 1 to compare Wooper sightings under the same observation conditions.

Use `save` to write `expedition-save.json` and `load` to restore it. Both commands accept a custom filename. You can also start from a save with `npm run expedition -- expedition-save.json`.

## Verify

```sh
npm run build
npm test
```

Use `npm start` after building to run the systems demo.
