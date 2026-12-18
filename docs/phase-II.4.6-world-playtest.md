# Phase II.4.6 — Nine-region world foundation end-to-end acceptance

## Acceptance scenario
A representative researcher begins at Sandgem Town, Sinnoh, inside the full nine-region atlas with 103 seeded geographic identities. A local supervisor, field station and notebook are added as explicit world entities. The player has a persistent biography and a trusted, reviewed opening grant of 70 coins and one notebook; the claimed assistant appointment and mentorship remain **unresolved**. There is no forced Trainer career, starter Pokémon, trust, salary, land or narrative shortcut.

Two clearly **fictional test connections**, not asserted official geography, allow meaningful gameplay: a 2 km walk from Sandgem to Jubilife and a 10 km, 25-coin rail trip from Jubilife to Oreburgh (with return directions). Only these explicitly authored links are traversable. Other settlements and regions exist as persistent places but do not have automatically invented connections.

### Player-visible signposts
A route can explicitly declare `signposted:true`. Only such a route becomes a local travel choice in player context, and the label communicates its nominal fare, mode and destination. Hidden closure status, private network events, remote NPC whereabouts and unsignposted routes are not exposed. Declaring a choice still requires exact player approval and an engine feasibility check. Existing Saltmarsh choices are unaffected.

## Reproducible local smoke setup

```sh
npm ci
npm run fieldwork:create -- ./fieldwork.sqlite fieldwork main
```

The command creates a **new private SQLite file**, initializes the named starter campaign at revision zero and runs the read-only timeline diagnostic. It rejects an existing file; if setup fails it removes only the file it just created. It does **not** automatically configure player/model credentials. Configure the authenticated gateway using the existing service startup workflow, then use the player client to propose and approve intended actions. Do not expose the SQLite path or private operator CLI to models.

Suggested player sequence:
1. Query status and visible choices. Confirm the role is shown as self-authored, not institutionally verified.
2. Speak to the local field supervisor. The NPC utterance is archived, not automatically made a verified fact.
3. Approve the signposted walk to Jubilife. Check that time advances and the character actually arrives.
4. Attempt ordinary free travel to Oreburgh. It must fail. Approve rail travel instead; the engine charges 25 coins **once** and advances 400 seconds.
5. Approve waiting 15 minutes. Reload the checkpoint and confirm location, balance 45, notebook, biography and initial review remain intact.
6. Retry the same rail command and confirm `already_committed`, no second fare. Fork revision one and confirm the branch has the earlier location and balance.
7. Run `RPG_DB_PATH=./fieldwork.sqlite node --import tsx engine/service/diagnose-cli.ts fieldwork main` in a restricted operator context to audit the complete persisted history.

## Automated acceptance coverage
`tests/regional-fieldwork.test.ts` checks initial nine-region geography, zero unearned Pokémon, exact approval, player-visible choices, dialogue, free and paid travel, denied teleportation, idempotent receipts, player context privacy, immutable reviewed biography, checkpoint replay, timeline forks, independent campaigns and a ready diagnostic report. Run the full regression suite and GitHub CI for merge acceptance.

## Known blockers and next-phase work
- The atlas is **not** yet a verified, connected nine-region world map; representative settlement names are reference candidates. This acceptance scenario validates the system's ability to play **in** the atlas, not travel through every region.
- Local NPC interactions, general occupations, employment offers, institutional decision-making and dynamic regional ecology require further implementation.
- No fully polished end-user graphical character creator or public world browser exists yet. This is an engine/service acceptance milestone rather than a finished Pokémon game site.
- The scenario's direct links are explicitly test data. They must be replaced with authored, verified routes and sensible transfer infrastructure before full-scale regional play.

**Phase II.4 closes when this PR passes build, typecheck and full tests, and the starter campaign audit reports ready.** Carry forward the remaining data and UX gaps transparently; do not claim the entire RPG is feature-complete.
