# Phase II.8.2 — Careers and employment

## Goal
**Players can pursue real livelihoods beyond Trainer work.** Jobs come with applications, contracts, requirements, wages and advancement. Changing career is always the worker's own choice.

## The module
`systems/careers.ts` adds the optional `careers` module (version 1), which depends on `education` and `economy`. New worlds have it turned on. Campaigns that already exist keep the modules they had.

## Employers and positions
- **Employers.** `registerEmployer` names an organisation, the person whose wallet pays the wages, and its managers.
- **Positions.** `postPosition` sets a title, a level, the weekly wage and hours, the duties (skills that the work exercises), and the requirements: credentials and minimum skill proficiencies, checked against `education`.

## Applying
- **Screening.** `apply` checks the requirements. If any are missing, the application is rejected with reasons such as "Requires Laboratory Assistant Certificate." or "Requires specimen-handling 50 (has 31)." Otherwise it is shortlisted.
- **Offers.** Only a manager of the employer can make an offer.
- **Accepting.** The applicant accepts or declines. Accepting creates a contract and closes the position.
- **Hours cap.** No one can hold more than 60 contracted hours a week across all their jobs.

## Working and pay
- **Logging work.** `logWork` records up to 12 hours a day. The work counts as practice of the position's duties in `education`.
- **Payday.** Wages are paid every seven days from the employer's payer wallet. Working at least 80% of the contracted hours earns the full wage; less than that is paid pro rata.
- **Arrears.** An employer that cannot pay owes the shortfall as arrears. Money is never created: arrears are paid first once funds return.

## Advancement and leaving
- **Promotion.** `promote` moves a worker to a higher-level position at the same employer. It needs a manager, the new position's requirements, and eight consecutive good weeks (full hours, full pay) in the current role. Otherwise it says what is missing. The old contract ends as "promoted" and the old position reopens.
- **Resigning.** `resign` is the worker's alone. The default notice is seven days; with zero days the contract ends at once.
- **Dismissal.** `dismiss` needs a manager and a stated reason.
- **Final pay.** Any ending settles a part week pro rata, along with any arrears.
- **Career history.** `career` lists each role with its title, employer, dates, earnings, money still owed, and why it ended.

## Determinism and saves
The daily `careers.day` tick runs payday and ends contracts whose notice has run out. It is scheduled lazily at midnight. IDs come from counters. All of the state is saved and reloaded with the world.

## Tests
`tests/careers.test.ts` covers screening, offers and declining, wages from real funds, pro-rata pay, arrears, the requirements and record needed for promotion, resignation with notice, dismissal reasons, the hours caps, and reloading.
