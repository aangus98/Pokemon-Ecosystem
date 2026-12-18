# Phase II.6.1 — NPC psychology

## Goal
Give inhabitants values, beliefs, needs, emotions, goals and dated personal memories, so **people react in character according to what they believe and remember**.

## The mind
`systems/psychology.ts` adds the optional `psychology` module (version 1, needs `human`). It is on in new worlds. A campaign that already exists keeps its module set: modules cannot be switched on mid-campaign.

Every non-player human has a mind; one with no authored profile is neutral.

| Part | What it is |
| --- | --- |
| **Values** | How much the person cares about each of ten things, 0–100: `honesty`, `loyalty`, `generosity`, `knowledge`, `achievement`, `security`, `tradition`, `autonomy`, `nature`, `fairness`. Neutral is 50. |
| **Needs** | `rest`, `sustenance`, `safety`, `belonging`, `purpose`: satisfaction 0–100, losing a set amount per hour. |
| **Goals** | What the person is working toward, the value each serves, its priority and deadline; active, achieved or abandoned. |
| **Memories** | Dated, append-only records of what happened to them, each with its source. |
| **Beliefs** | Worked out from memories and prior beliefs; not stored. |
| **Emotions** | Worked out from memories; they fade. |

Authoring: `world.psychology.establish(npcId, { values, needs, goals, beliefs })` sets these up once. `addGoal` and `setGoalStatus` change goals later. `rememberAuthored` adds history from before the simulation; it may be dated before time zero.

## Memories come from what actually happened
`perceive()` takes in, once each and in the order they happened, the records the simulation already keeps:

| Source | Memory | Appraisal |
| --- | --- | --- |
| A conversation (dialogue action) | `conversation`, with both parties' exact words | none |
| An observation | `witnessed`, supporting its claim at confidence 90 | none |
| A delivered report | `told`. Its confidence is 60, adjusted by regard for the teller (10–85). | none |
| A promise agreed | `agreement`, for both parties | none |
| A promise kept or missed | `kept_promise` / `broken_promise`, for both parties | honesty, upheld or violated by the person who made the promise |
| A witnessed favor | `favor` | generosity, upheld by the benefactor |

Every memory keeps the simulation time it happened and a `sourceRef` (action, report, promise or favor ID). It is never taken in twice, including across saves. Every read of the mind perceives first, so it is never out of date.

**Words alone are neutral.** A conversation is remembered verbatim, but greeting someone or talking to them adds no regard or trust. Only appraised deeds do.

## Appraisal, emotion and regard
When a memory carries an appraisal, it is weighed against the person's values and temperament:

- Someone else upholds a value → **gratitude**; violates one → **anger**. Anger is stronger in less agreeable people.
- The person upholds a value themselves → **pride**; violates one → **shame**. Shame is stronger in people high in integrity.
- Intensity scales with how much they care about that value.
- An emotion fades to nothing over one to three days. Emotionally stable people recover faster.
- Regard toward the other person is ± the value's weight. It does not fade with the emotion: older memories count for less, but never below a quarter.

`disposition(npc, other)` sums regard into a band: hostile, wary, neutral, friendly or warm. It also counts encounters separately (acquaintance is not liking) and lists the memories it rests on.

## Beliefs
`belief(npc, topic)` gives the claim the person holds and the other accounts they have met. Claims are ranked by confidence, then recency:
- seeing something outweighs being told;
- a report from someone they regard poorly is discounted;
- a strong prior belief can outweigh a weak report.

Two people can therefore hold different beliefs about the same thing.

## Reacting in character
`consider(npc, request)` returns `agree`, `hesitate` or `refuse`, with weighted reasons that cite what produced them. It weighs:
- the values the request serves or offends;
- the goals it advances or hinders;
- regard for the person asking, and any lingering feelings toward them;
- whether the person believes the request's premise;
- a need it would cost them;
- their temperament.

Patient people hesitate across a wider band before refusing. Which values a request touches is judged by trusted engine or scenario code, never by the AI.

Needs also shape everyday choices. An activity option may say which need it `satisfies`. When that need is pressing (urgency 50 or more), it outranks personality among options of the same priority, deadline and reschedulability, and doing it meets the need. The decision result records the need and how urgent it was.

## What the player can see
Nothing of an NPC's mind is in the player's context: no values, memories, beliefs or reasons. A present NPC whose strongest emotion is intense enough to notice (40 or more) shows only an outward bearing, for example "They seem angry." The cause is not shown. Operators can see minds in admin checkpoint inspection.

## Verification
`tests/psychology.test.ts` covers:
- verbatim conversation memories that award no regard;
- two NPCs who remember a kept and a missed promise, and answer the same request differently;
- different beliefs from seeing versus being told by a distrusted source, and their effect on a request;
- emotions fading with temperament while memories and regard remain;
- a pressing need changing an everyday choice;
- goals and authored history;
- save round trips and tamper refusal;
- the gateway showing a bearing without its cause.
