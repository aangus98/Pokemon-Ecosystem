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

## Continue the field campaign

The survey office board opens the post-storm follow-up at noon on May 30. Older expedition saves can continue into the campaign.

| Command | What it does |
| --- | --- |
| `board`, `take-study` | Check the terms at the survey office and accept with Mara present. The follow-up pays 32 coins for comparable evidence, including an inconclusive result. |
| `study`, `plan <hypothesis> \| <alternative>` | Review the plan, qualifying observations, deadline, and findings, or write two competing explanations. |
| `survey 15`, `submit-study` | Survey the estuary for 15 minutes at the same station, UTC time, tide, and light on two different days. Try 06:00 UTC on May 31 and June 1. Bring the comparison to Mara at the office. A completed quiet interval counts. |
| `extend` | Ask Mara in person for one extra day before the deadline. |
| `track 15` | Ask Turtwig to search for older signs at your current habitat. A full search uses 15 energy. Practice on three different days improves detection. |
| `permit`, `blind` | Ask Mara for an observation blind appointment. After keeping the study commitment, request independent access. |
| `check-in`, `attend` | Arrange and attend a dated office check-in to rebuild reliability after missing a commitment. |

The study records a comparison of visible foraging and calls out a season change between the selected observations. The findings stay available through `study` after payment or reload.

## Play through the persistent gateway

In one terminal, run `npm run gateway:setup` once, then `npm run gateway:start`.
In another terminal, run `npm run gateway:play`. The client offers player-visible
choices and asks for exact approval before committing actions. Reopen the client
to continue your saved campaign. The service is localhost-only; no live AI
provider is configured. See [connected play](docs/phase-II.2.7-cross-session-play.md)
and [Phase II.2 completion review](docs/phase-II.2-completion.md).

## Archive the legacy campaign (Phase II.5.1)

`npm run legacy:inventory -- init ./legacy-archive patrick-sinnoh` creates a private archive expecting six source documents. `add` preserves a byte-exact, read-only copy of each document and assigns stable passage IDs such as `session-log:p0012`. `verify` re-checks every digest. Non-text originals such as PDFs need a transcription. See [the source inventory guide](docs/phase-II.5.1-source-inventory.md).

## Extract campaign history (Phase II.5.2)

Write an extraction file of structured records, each quoting its evidence verbatim from an archived passage. Then run `npm run legacy:extract -- report ./legacy-archive ./legacy-archive/extraction.json` to check every citation and list coverage gaps and ambiguities. `query`, `timeline` and `evidence` browse the result. See [the historical extraction guide](docs/phase-II.5.2-historical-extraction.md).

## Reconcile campaign history (Phase II.5.3)

Run `npm run legacy:reconcile -- init <archive> <extraction.json> <reconciliation.json> --by <reviewer>` to start a reconciliation file. Record reviewer decisions there: merged aliases, preferred values, dates, custody and explicit unresolved gaps. `open` lists what still needs a decision; `identities`, `custody` and `balances` show the reconciled view. See [the reconciliation guide](docs/phase-II.5.3-reconciliation.md).

## Convert legacy mechanics (Phase II.5.4)

Old levels, XP, stats and talents are kept verbatim and are never converted automatically. `npm run legacy:mechanics -- targets` lists what they can map to. `init` starts a conversion file of proposals. `approve` and `reject` record decisions pinned to each proposal's exact content. `plan` shows what applies now, what is deferred to later phases, and what stays archive-only. See [the mechanics conversion guide](docs/phase-II.5.4-mechanics-conversion.md).

## Dry-run the legacy import (Phase II.5.5)

Write an import manifest that states the resume point, the atlas bindings for legacy places, and who is where. Then `npm run legacy:import -- dry-run …` builds an audited candidate checkpoint and an import report. Nothing is activated. `show` summarizes the candidate. Each consequential judgement is a correction: approve or reject it with `approve` and `reject`, and check the activation gate with `review`. See [the dry-run import guide](docs/phase-II.5.5-dry-run-import.md).

## Continue the legacy campaign (Phase II.5.6)

The dry-run candidate carries a legacy chronicle: the records the player was party to, each citing its source passages. Once the import review is ready, `npm run legacy:activate -- …` re-verifies the whole evidence chain and creates a new private gateway campaign. It also retains every source document as campaign provenance. `npm run campaign:author -- …` adds routes and posted work the sources never described. Then serve the campaign with `gateway:start` and continue in a new conversation, with work, research and care. See [the connected continuation guide](docs/phase-II.5.6-connected-continuation.md).

## NPC psychology (Phase II.6.1)

Non-player characters have values, needs, goals, dated memories of what actually happened to them, and beliefs and emotions worked out from those memories. `world.psychology.consider(npc, request)` gives an in-character answer, with the reasons behind it. Conversations are remembered word for word but win no favor by themselves. Players see only an NPC's outward bearing. See [the NPC psychology guide](docs/phase-II.6.1-npc-psychology.md).

## Simulation tiers (Phase II.6.2)

Each person gets the detail their situation needs. That depends on where they are relative to the player, plus floors set by their responsibilities and any pins. Officials keep holding duty sessions and deciding matters in character while the player is elsewhere. Every promotion and demotion is logged, and no memories are lost. See [the simulation tiers guide](docs/phase-II.6.2-simulation-tiers.md).

## Independent choices (Phase II.6.3)

NPCs keep agendas of obligations, agreements, duty sessions and steps of their own plans, and their routines give way to these. A request is weighed in character and against the agenda. The answer is to agree, refuse with reasons, or counter with another time or a price. What an asker offers in return becomes a real promise. People pursue their own goals, going in person to ask each other for help, and can be refused, all without the player. See [the independent choices guide](docs/phase-II.6.3-independent-choices.md).

## Social networks (Phase II.6.4)

Ties between people are directional. During waking hours, people pass newsworthy stories to those they are close enough to, telling their own version, so different people come to believe different things. Every account can be traced back to its source. Hearsay about someone's deeds shapes their reputation, which is scoped to a place. Evidence convinces more than any telling and can be handed on. See [the social networks guide](docs/phase-II.6.4-social-networks.md).

## Species cognition (Phase II.6.5)

Each Pokémon species has its own memory span, learning rate, grasp of human cues, sociality and capacity to plan, and each individual's temperament varies, the same way on every load. Pokémon remember who fed or threatened them for as long as their species does. They react to people from that memory and their temperament, and social species warn each other and learn whom to fear. Only novel choices for species able to plan go to an optional reasoner, which has a budget and whose answer is checked. See [the species cognition guide](docs/phase-II.6.5-species-cognition.md).

## Social continuity (Phase II.6.6)

Every promotion and demotion records a fingerprint of the person's memories, ties, commitments and impressions. `verify` then proves that none of them was lost. A recap gives what someone went through while far from the player. Gossip among distant people is simulated once a day instead of hourly. The Phase II.6 exit gate is covered end to end by `tests/phase-ii6-exit.test.ts`. See [the social continuity guide](docs/phase-II.6.6-social-continuity.md).

## Biological profiles (Phase II.7.1)

Each species has a profile covering anatomy, locomotion, metabolism, senses, environmental tolerance, reproduction, heritability and abilities. Profiles are checked for coherence on load and against the species' ecology and habitats. They are original game design: canonical attributes such as elemental types resolve only from verified official claims. See [the biological profiles guide](docs/phase-II.7.1-biological-profiles.md).

## Individual physiology (Phase II.7.2)

Each Pokémon has a body. Nutrition, hydration, drying, fatigue, elemental energy and growth all follow its species' biology, its activity, its habitat and the care it gets. Sustained stress brings illness and accidents bring injury, and both heal faster with rest and treatment. A tired, hurt, unwell or drained Pokémon refuses exertion and commands. See [the individual physiology guide](docs/phase-II.7.2-individual-physiology.md).

## Evolution (Phase II.7.3)
`systems/evolution.ts`: evolution as a documented biological process. Each process checks maturity, growth, experience, health, nutrition and surroundings, then needs a sustained or stimulus trigger. The transformation takes time, pauses if conditions lapse, and records the evidence for every condition. Bundled processes never state an outcome: it resolves only from verified official claims. See [docs/phase-II.7.3-evolution.md](docs/phase-II.7.3-evolution.md).

## Ecological dynamics (Phase II.7.4)
`systems/populations.ts`: wild populations change day by day on their own. The model covers seeded weather, seasonal food and capacity, breeding seasons, deaths by age, storms, weather and starvation, maturation, disturbance, and migration along linked sites. Wooper move from the estuary to the pond each autumn, driven only by seasonal food. See [docs/phase-II.7.4-ecological-dynamics.md](docs/phase-II.7.4-ecological-dynamics.md).

## Companionship and welfare (Phase II.7.5)
`systems/welfare.ts`: legal custody kept separate from trust and attachment, plus containment, habituation and welfare assessment. Pokémon decline unsafe, risky or untrusted demands, and fatigue alone is enough to refuse. Welfare that stays critical leads to relocation to a sanctuary. Every relocation, and every individual in the wild populations, is counted exactly once. See [docs/phase-II.7.5-companionship-welfare.md](docs/phase-II.7.5-companionship-welfare.md).

## Tactical combat (Phase II.7.6)
`systems/tactics.ts` runs grid encounters with terrain, movement scaled by locomotion, cover and line of sight, range, and proficiency that grows with use. Every ability a body has can be used, with no move cap. Injury weakens attackers and drives retreat. Type interactions apply only from verified claims. Companions enter and act through welfare requests and can refuse; wild Pokémon choose whether to engage. See [docs/phase-II.7.6-tactical-combat.md](docs/phase-II.7.6-tactical-combat.md).

## Medicine and competition (Phase II.7.7)
`systems/medicine.ts`: clinics, consent (from the custodian, or as an emergency), examinations with fitness certification, treatment, fluids, nutrition support, staged rehabilitation through to clearance, and private records. `systems/competition.ts`: competitions with safety-checked rules, entry that needs clearance, freshness and the Pokémon's own agreement, refereed bouts that stop before harm, and skills contests for noncombat abilities. This completes Phase II.7; `tests/phase-ii7-exit.test.ts` checks the exit gate. See [docs/phase-II.7.7-medicine-competition.md](docs/phase-II.7.7-medicine-competition.md).

## Education and credentials (Phase II.8.1)
`systems/education.ts` covers skills built from practice, study and mentoring (both theory and practice are needed, returns diminish, and learning is limited to 16 hours a day), competency checks by qualified assessors, and qualifications awarded only when every requirement is met, with the evidence attached. Credentials can be verified and revoked. Authored expertise is recorded as background. See [docs/phase-II.8.1-education-credentials.md](docs/phase-II.8.1-education-credentials.md).

## Careers and employment (Phase II.8.2)
`systems/careers.ts` adds employers, positions with credential and skill requirements, screened applications, offers the applicant may accept or decline, and contracts. Wages are paid weekly from the employer's own funds, pro rata below 80% of the hours, and unpaid wages become arrears. Promotion needs the next role's requirements and eight good weeks. Workers may resign with notice, and a dismissal needs a reason. Hours are capped at 60 contracted a week and 12 worked a day. See [docs/phase-II.8.2-careers-employment.md](docs/phase-II.8.2-careers-employment.md).

## Scientific methods (Phase II.8.3)
`systems/science.ts` adds study plans with competing hypotheses, a margin of meaningful difference, and a sampling method. Raw data are kept unedited, with corrections recorded alongside. Controlled studies use random assignment, and field counts depend on the observer's skill. The analysis reports a 95% interval and flags confounds, and its evidence grade rewards good design rather than record counts. Revisions are versioned and post-hoc changes are disclosed. A concluded study is closed, so an inconclusive result stays inconclusive. See [docs/phase-II.8.3-scientific-methods.md](docs/phase-II.8.3-scientific-methods.md).

## Scientific institutions (Phase II.8.4)
`systems/institutions.ts` adds institutions with directors, ethics boards and editors. Studies that involve Pokémon need independent ethics approval before collecting data. Funding calls are ranked by plan strength, credentials and standing, and paid from real funds. Concluded studies go through peer review, which checks claims against the recorded finding. Reviewers can miss problems, and disputes correct the record while keeping the history. Replication changes confidence without rewriting observations. Standing rises and falls with this work. See [docs/phase-II.8.4-scientific-institutions.md](docs/phase-II.8.4-scientific-institutions.md).

## Knowledge sharing (Phase II.8.5)
`systems/dissemination.ts` tracks who knows what, which version they know, and how it reached them. Findings stay with the study team until someone shares them in person or by letter. Publications reach authors at once, then institution members at the next seminar and subscribing institutions when the journal arrives. Notices are read by people at the place where they are posted, and close ties pass news on in conversation one step a day. Corrections travel the same way, so outdated beliefs persist until the new version arrives. This completes Phase II.8; `tests/phase-ii8-exit.test.ts` checks the exit gate. See [docs/phase-II.8.5-knowledge-sharing.md](docs/phase-II.8.5-knowledge-sharing.md).

## Organizations (Phase II.9.1)
`systems/organizations.ts` makes governments, universities, companies and other organizations permanent world entities. Each has offices with defined powers and a succession order that fills a vacant leadership. Governments have nested jurisdictions, and their policies apply only within their borders. Organizations also have staff paid weekly from the treasury (shortfalls become arrears), goals marked met or missed, and a treasury whose ledger always reconciles. See [docs/phase-II.9.1-organizations.md](docs/phase-II.9.1-organizations.md).

## Accounting (Phase II.9.2)
`systems/accounting.ts` keeps a double-entry, append-only journal underneath the existing wallet and job interfaces. Wallets, shops, organization treasuries and household accounts all post balanced entries, and wages, grants, fares and deliveries name their counterparty. Mistakes are reversed, never erased. Statements show opening, running and closing balances. An audit checks that the books balance and reconcile with every wallet and treasury. Saves made before accounting can adopt their balances as labelled opening entries. See [docs/phase-II.9.2-accounting.md](docs/phase-II.9.2-accounting.md).

## Market simulation (Phase II.9.3)
`systems/markets.ts` simulates markets at settlements. Producers make goods (`data/goods.json`, original design) using staff and inputs. Prices respond to shortages, gluts and landed costs. Merchants ship goods along routes that have transit times and capacity limits. Wages and employment respond to cash and to disruptions, and every disruption carries a cause. Each day's record explains what changed and why, and each market day posts one balanced transaction to the books. See [docs/phase-II.9.3-market-simulation.md](docs/phase-II.9.3-market-simulation.md).

## Property and finance (Phase II.9.4)
`systems/finance.ts` adds land parcels with titles, sales and uses. Banks pay interest on deposits. Loans are amortized and secured on land, and default leads to foreclosure. Grants go to eligible landholders, and farms financed by shareholders pay out monthly dividends. Land tax, transfer tax, land-use rules and interest caps come from the governments over each place. Every movement is a balanced entry in the books. See [docs/phase-II.9.4-property-finance.md](docs/phase-II.9.4-property-finance.md).

## Law and policy (Phase II.9.5)

Governments now act within chartered powers. A charter lists the policy kinds an authority may make and whether its leader decides or a body votes. Policies of any other kind, and direct changes by a voting council, are refused. Proposals pass by a majority of the whole body, and parents can annul a subordinate's policy. Permits gate regulated activity, including field research. Export bans and price caps shape trade and prices with stated causes, and market-share limits stop one holder from dominating a good. Standing orders let an authority respond to price or stock triggers in its own jurisdiction and stand down afterwards. See [docs/phase-II.9.5-law-policy.md](docs/phase-II.9.5-law-policy.md).

## Nine-region autonomy (Phase II.9.6)

Each region now runs on its own. A region is a registered top-level place with a climate profile. Its weather follows the world seed, the region and the date: every six hours where the player is, daily elsewhere. Remote regions' markets, wildlife and institutions advance weekly by default. They catch up day by day with results identical to daily stepping, and a region the player enters is brought up to date at once. Heavy rain floods farmland, roads and habitats with stated causes. Prices, jobs and standing orders then respond, and accounts stay balanced. This completes the Phase II.9 exit gate. See [docs/phase-II.9.6-regional-autonomy.md](docs/phase-II.9.6-regional-autonomy.md).

## Families and life cycles (Phase II.10.1)

People and Pokémon now live whole lives. Recorded people age through childhood, adolescence, adulthood and old age, and die at a lifespan fixed in advance from a mortality curve. Partnerships are open to unpartnered adults who are not close kin. They have children on dates planned in advance, or adopt. Pokémon mature, grow old and die by their species' biology, and they breed in season into clutches that hatch with inherited genes. The family tree names any kinship, from half-sibling to second cousin once removed. See [docs/phase-II.10.1-families-life-cycles.md](docs/phase-II.10.1-families-life-cycles.md).

## Inheritance and succession (Phase II.10.2)

What people build now outlives them. Wills name heirs, bequests and institutional successors; without a will, a fixed order of intestacy applies. After probate, estates pay their debts and pass on land, shares, cash and companions as balanced entries. Research institutions pass to named successors with their history intact, and organizations follow their succession order. A person can retire and hand on their offices. Legacy records are frozen at retirement and death. When the player's character dies or retires, the player may choose to continue as an adult descendant. See [docs/phase-II.10.2-inheritance-succession.md](docs/phase-II.10.2-inheritance-succession.md).

## Historical development (Phase II.10.3)

The world now changes over the years for reasons it can show. Settlements grow when there is work and room, and lose people to unemployment, dear food and floods. As they grow they become villages, towns and cities. Enterprises expand on sustained profit, close when they cannot pay their way, and are founded where goods run short. Organizations are scored each month for leadership, money and goals, and one left leaderless and penniless falls into crisis and collapses. Funded research and credited publications build knowledge in agriculture, marine work and engineering. Technologies are discovered where that knowledge came from, spread along trade routes, and change farm and fishery output, spoilage and flood damage, with the reason recorded. Every change goes into a chronicle. See [docs/phase-II.10.3-historical-development.md](docs/phase-II.10.3-historical-development.md).

## Adaptive time (Phase II.10.4)

Time can now be skipped by the minute, hour, day, week, month or year, until a date, or until the next event that needs the player. Months and years follow the calendar. Skips stop early for a decision the player must make, and each one is logged with why it stopped. A year skipped in one command leaves the world exactly as a year taken a day at a time. Routine module ticks are tallied instead of stored one by one, so long skips no longer hit the event limit or bloat saves. Players can wait by the calendar through the gateway. Nothing in the simulation reads the wall clock, so the world never moves while nobody plays. See [docs/phase-II.10.4-adaptive-time.md](docs/phase-II.10.4-adaptive-time.md).

## Long-term stress testing (Phase II.10.5)

A synthetic coastal province can now be run for a century. It begins with six founding couples, a council, a bank and a field station whose founder publishes its first study. `npm run stress -- --years 100` audits every year for coherent dates, identities, accounts and archives, replays the second half from a mid-century save, and checks the Phase II.10 exit gate. Over the century the province reaches six generations: the founder's legacy passes to her descendants, play continues as her child and grandchild, and the station and its institute outlive her with their founding research on record. A 50-year replay reproduces the world exactly, and the run takes about two minutes, leaving a 6.4 MB save. Long runs exposed several problems, now fixed: random identifiers, accounts and ledgers that grew without limit, runaway wages and costs that rose year on year. See [docs/phase-II.10.5-long-term-stress.md](docs/phase-II.10.5-long-term-stress.md).

## Graphical RPG client (Phase II.11.1)

`npm run client:start` serves a browser interface for the running gateway on
127.0.0.1 and prints a private launch link. It renders the gateway's status,
choices, journal, history and knowledge, and it uses the same contracts as the
terminal client rather than its own rules. Every action is shown as its exact
intent and runs only after the player approves, and that approval is bound to
a digest of what was shown. The host keeps the gateway credentials, so the
browser never holds them. It also refuses other sites, other host names and
requests without the launch key. The terminal and graphical clients can play
the same campaign. See [docs/phase-II.11.1-rpg-client.md](docs/phase-II.11.1-rpg-client.md).

## Player dashboards (Phase II.11.2)

The graphical client adds seven dashboards beside Play: a map of known
places and routes, a character sheet, Pokémon records, a journal, a family
tree, finances and a timeline. Each one is a gateway query
(`{"kind":"dashboard","section":…}`) answered by the player context reader
from the player's own records at the current revision. So the terminal
client and AI reasoners can read them too, and they show nothing the player
could not know: no remote route closures, no companion condition while it is
away, no lifespans or planned births, and no one else's money or will. See
[docs/phase-II.11.2-player-dashboards.md](docs/phase-II.11.2-player-dashboards.md).

## Admin tools (Phase II.11.3)

Administrator credentials now carry explicit permissions: `inspect`,
`diagnose`, `correct` and `audit`. Older entries keep inspection only. The
gateway adds a world summary, timeline-and-world diagnostics, a place finder,
and canon corrections an administrator may make to any place. Each correction
is reviewed with an approval digest, and the canon record names the
administrator. Every administrator request, including refusals, goes to an
append-only audit log. `npm run admin:start` opens a separate console with
its own key. It shows checkpoint identity rather than raw contents, and
nothing it does reaches a player view. See
[docs/phase-II.11.3-admin-tools.md](docs/phase-II.11.3-admin-tools.md).

## Operational reliability (Phase II.11.4)

**Backups.** `npm run backup -- create|verify|drill|restore` takes consistent,
private backups of a running campaign database, checks them against a
manifest and rehearses restores. A restore never replaces an existing
database, and backups hold no credentials. A restored backup resumes the same
pending decision and commits byte-identical state.

**Module upgrades.** `npm run modules:upgrade` adds optional modules to a
running campaign through one audited revision, taking a backup first.

**AI providers.** `ProviderChain` lets AI providers fail over or be replaced
between turns without the campaign recording which one was used.

**Isolation.** Campaigns sharing a database stay isolated.

**Monitoring.** `GET /v1/health`, `/v1/admin/metrics`, the console's
Monitoring view and `npm run ops:check` provide monitoring.

See [docs/phase-II.11.4-operational-reliability.md](docs/phase-II.11.4-operational-reliability.md).

## Acceptance and release (Phase II.11.5)

`npm run acceptance` runs the suite and checks every approved design decision
against `acceptance/decision-evidence.json`. Each decision needs passing,
current test evidence or an exception its approver signed. Unresolved
critical or high items block the release.

**The report currently says the release is not ready.** All 29 register
decisions are mapped to passing tests. 21 await the owner's confirmation and
8 have known gaps, listed in
[docs/decision-evidence-map.md](docs/decision-evidence-map.md). Phase II.5
still needs the real legacy documents, and II.4 regional connectivity still
needs verified sources.
Draft exceptions and open-item deferrals for the owner to review, none
approved, are in
[docs/acceptance-exception-requests.md](docs/acceptance-exception-requests.md).
A deferral, signed by the owner, turns a blocking open item into a reported
note without marking it done.

The Phase II.11 exit-gate test runs one campaign through the browser client,
the terminal client and two AI providers, then resumes a pending decision
from a restored backup, byte for byte. It also found and fixed a diagnostics
false positive for events cancelled before they fell due.

See [docs/phase-II.11.5-acceptance-and-release.md](docs/phase-II.11.5-acceptance-and-release.md).

## Acceptance gap closure (Phase II.11.5)

Settlements now hold districts, properties, buildings and nested sites. The
nesting rules are checked on every save and load. Tests show that:
- a local business keeps its identity, owners, office holders and premises
  across a reload;
- an established, well-resourced character starts with a campaign-budgeted
  fortune, a credential, an office, a house and a companion;
- the character creation request sets personality traits, a birth date,
  prior learning, appearance and a starting companion, all within the
  campaign's policy (decision 014);
- places made in play stay local: no routes are added and no canon is
  revised.

A ledger audit runs over the end-to-end exit gate. It shows that every
published revision is explained by sourced, correlated ledger records
(decision 005).

See [docs/phase-II.11.5-gap-closure.md](docs/phase-II.11.5-gap-closure.md).

## Phase III (plan v0.2, awaiting owner approval)

The development roadmap ends with Phase II.11. Phase III follows the owner's
revised plan: integrated gameplay, world content and release acceptance, in
eight milestones:
- III.0: a requirements and acceptance audit;
- III.1: legacy campaigns and the Version 1.0 candidate;
- III.2: a real AI game master;
- III.3: connected gameplay and secure deployment;
- III.4: world codices, provenance and spatial simulation;
- III.5: emergent storytelling;
- III.6: a populated regional pilot;
- III.7: sustained gameplay, acceptance and release.

The plan separates four release targets: a local preview, the Version 1.0
candidate, an integrated regional pilot and the full release. It lists ten
decisions for the owner. See [docs/phase-III/README.md](docs/phase-III/README.md).

## Learning through the gateway (Phase III.2.1)

A player can now study or practise a skill through the gateway with the
`learn` intent (15 to 720 minutes, in quarter hours). Time passes as an
ordinary action; only whole quarter hours actually spent are credited, an
interrupted session ends rather than waiting to be resumed, and the engine
refuses unknown skills and more than 16 hours of learning in a day. The
[gateway coverage inventory](docs/phase-III/III.2-gateway-coverage.md) lists
every player intent and which engine modules the player can act on; a test
keeps it in step with the code.

## Buying through the gateway (Phase III.2.2)

A player standing in a shop can buy from it with the `buy` intent, at the
shop's posted price; the request carries no price of its own. The engine checks
presence, stock and funds before anything changes, and money, stock and
inventory move together in one ledgered commit. Choices offer each item the
player can afford.

## Verify

```sh
npm run build
npm test
```

Use `npm start` after building to run the systems demo.
