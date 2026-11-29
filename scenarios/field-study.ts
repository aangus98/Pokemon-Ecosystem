import type { SurveyInterval } from "../engine/actions.js";
import { getSeason, TIME } from "../engine/clock.js";
import type { WorldState } from "../saves/worldstate.js";
import type { SurveyCitation } from "../systems/research.js";

export interface StudyPlan {
  interaction: string;
  sharedTide: string;
}

export const DEFAULT_PLAN: StudyPlan = {
  interaction: "Wingull forage more often near feeding Wooper because Wooper may expose food.",
  sharedTide: "Wingull and Wooper forage at the same tide because it suits both species."
};

type Observation = Extract<SurveyInterval, { status: "completed" }>;

export type StudySample = SurveyCitation & {
  endedAt: number;
  date: string;
  slot: number;
  station: "shore" | "blind";
  tide: NonNullable<Observation["tide"]>;
  light: "daylight" | "low light";
  season: string;
  wingull: number;
  wooper: number;
};

export interface StudyFinding {
  outcome: "pattern_observed" | "inconclusive";
  feedback: string;
  samples: [StudySample, StudySample];
}

function lightAt(date: Date): StudySample["light"] {
  const hour = date.getUTCHours();
  return hour >= 6 && hour < 18 ? "daylight" : "low light";
}

export function collectSamples(world: WorldState, actorId: string, habitatId: string, since: number): StudySample[] {
  const epoch = world.getCurrentDate().getTime() - world.getTime() * 1000;
  const samples: StudySample[] = [];
  for (const note of world.actions.getSurveyNotes(actorId)) {
    if (note.habitatId !== habitatId || note.status === "pending") continue;
    for (const interval of note.intervals) {
      const { startedAt, endedAt } = interval;
      if (interval.status !== "completed" || !interval.tide || startedAt < since ||
        endedAt - startedAt !== TIME.QUARTER_HOUR) continue;
      const start = new Date(epoch + startedAt * 1000);
      const end = new Date(epoch + endedAt * 1000);
      const light = lightAt(start);
      if (lightAt(end) !== light || world.ecology.getFieldGuide(habitatId, start)?.tide !== interval.tide) continue;
      const count = (speciesId: string) => interval.evidence.filter(entry =>
        entry.kind === "sighting" && entry.speciesId === speciesId && entry.behavior === "foraging").length;
      samples.push({
        actionId: note.actionId, startedAt, endedAt, date: start.toISOString().slice(0, 10),
        slot: (start.getTime() % (TIME.DAY * 1000) + TIME.DAY * 1000) % (TIME.DAY * 1000),
        station: note.station ?? "shore", tide: interval.tide, light,
        season: getSeason(start.getUTCMonth() + 1), wingull: count("wingull"), wooper: count("wooper")
      });
    }
  }
  return samples;
}

export function compareSamples(samples: readonly StudySample[]): StudyFinding | undefined {
  let matched: [StudySample, StudySample] | undefined;
  let bestMatch = -1;
  for (const [index, first] of samples.entries()) {
    for (const second of samples.slice(index + 1)) {
      if (first.date === second.date || first.slot !== second.slot || first.station !== second.station ||
        first.light !== second.light || first.tide !== second.tide) continue;
      const contrast = (first.wooper > 0) !== (second.wooper > 0);
      const score = Number(contrast) * 2 + Number(first.season === second.season);
      if (score <= bestMatch) continue;
      matched = [first, second];
      bestMatch = score;
    }
  }
  if (!matched) return undefined;

  const [first, second] = matched;
  const [withWooper, withoutWooper] = first.wooper > 0 ? matched : [second, first] as const;
  let outcome: StudyFinding["outcome"] = "inconclusive";
  let feedback = "The observations are too sparse to distinguish the explanations.";
  if (bestMatch < 2) {
    feedback = "The visits match, but both observations recorded the same Wooper foraging status. Look for a visit with contrasting evidence under similar conditions.";
  } else if (withWooper.wingull > withoutWooper.wingull) {
    outcome = "pattern_observed";
    feedback = "More Wingull were seen foraging when foraging Wooper were recorded. The association is worth testing again.";
  } else if (withWooper.wingull > 0 && withoutWooper.wingull > 0) {
    outcome = "pattern_observed";
    feedback = "Wingull foraged at the same tide with and without recorded Wooper foraging. This pair gives no evidence of increased Wingull foraging near Wooper.";
  }
  if (first.season !== second.season) {
    feedback += " The season changed between visits, so food and cover may also differ.";
  }
  return { outcome, feedback, samples: matched };
}
