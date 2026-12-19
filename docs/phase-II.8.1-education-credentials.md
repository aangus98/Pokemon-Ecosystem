# Phase II.8.1 — Education and credentials

## Goal
**Credentials reflect demonstrated achievements.** Skills grow through practice, study and mentorship. Qualifications have clear requirements and competency checks.

## The module
`systems/education.ts` adds the optional `education` module (version 1). New worlds have it turned on. Campaigns that already exist keep the modules they had.

## Skills
- **How people learn.** `practise`, `study` and `mentor` log hours, with sessions of up to 12 hours.
- **Daily limit.** No one logs more than 16 hours of learning in a day.
- **Proficiency.** Each skill has a difficulty *k*. Theory and practical levels are each `100 × (1 − e^(−hours/k))`, so returns diminish. Proficiency is 0.3 × theory + 0.7 × practical, which means study alone tops out at 30 and practice alone at 70.
- **Mentoring.** It needs a mentor with proficiency of 60 or more who is at the same place as the learner. Mentored hours count fully as practice and half as theory.
- **Authored background.** `background` records expertise a character already has when play begins. It is kept as background, not as achievement, and cannot be added once the person has started learning in play.

## Competency checks
- **Who can assess.** `assess` needs an assessor who is not the candidate and whose proficiency is at least max(60, difficulty).
- **Score.** The score is the candidate's proficiency ± 10, seeded by the world and the assessment number. A score at or above the difficulty passes.
- **Retakes.** A failed check can be retaken after seven days.

## Qualifications
`data/education.json` holds original design for nine skills and four qualifications. Three of them form a career path:

| Qualification | Prerequisite | Skills | Checks | Supervised hours |
| --- | --- | --- | --- | --- |
| Field Naturalist Certificate | — | Field observation 40, species identification 40 | Species identification at 40 | — |
| Laboratory Assistant Certificate | Field Naturalist | Specimen handling 50, data recording 50 | Specimen handling at 50 | 20 h of specimen handling |
| Qualified Researcher | Laboratory Assistant | Research design 60, data analysis 60, scientific writing 50 | Research design at 60, data analysis at 60 | 40 h of research design |
| Veterinary Technician | — | Veterinary care 60, Pokémon handling 50 | Veterinary care at 60 | 60 h of veterinary care |

- **Progress.** `progress(person, qualification)` lists each requirement, whether it is met, and the evidence for it.
- **Award.** `award` issues a credential only when every requirement is met. The issuer must be a registrar for that qualification (`appointRegistrar`) or another holder of it. The credential carries the evidence for each requirement.
- **Verify and revoke.** `verify` returns whether the credential is current and the assessments it rests on. `revoke` records a reason, and a revoked credential no longer satisfies any prerequisite.

## Tests
`tests/education.test.ts`:
- **Learning:** study alone and practice alone are both capped, returns diminish, and the 16-hour daily limit holds.
- **Mentoring:** the mentor must be qualified and present, and authored background cannot be added after play starts.
- **The naturalist path:** a full run with unqualified or self assessment refused, seven-day retakes, award refused until every requirement is met, issuer rules, evidence, verification and revocation.
- **Reload:** education state survives a save and reload.
