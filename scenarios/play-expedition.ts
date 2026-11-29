import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { TIME } from "../engine/clock.js";
import { requiresPlayerDecision } from "../engine/events.js";
import type { SimulationActionResult } from "../engine/simulation.js";
import { Expedition } from "./expedition.js";
import type { ExpeditionSnapshot, ExpeditionStop } from "./expedition.js";
import { STUDY_PAYOUT } from "./field-campaign.js";
import type { StudyFinding } from "./field-study.js";

const HELP = `status | go <store|office|estuary|pond> | wait <minutes>
accept | deliver | buy <rations> | feed | rest
survey [minutes] | track [minutes] | log | report <hypothesis> | reports | notices
board | take-study | study | extend | submit-study
plan <hypothesis> | <alternative>
permit | blind | check-in | attend
ack | resume | cancel | save [file] | load [file] | help | quit`;
const QUESTION = "How does the tide change what wildlife can be observed at the estuary?";
const DEFAULT_SAVE = "expedition-save.json";

function timestamp(date: Date): string {
  return date.toISOString().replace("T", " ").slice(0, 19) + " UTC";
}

async function save(expedition: Expedition, path: string): Promise<void> {
  const temporaryPath = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporaryPath, JSON.stringify(expedition.checkpoint()), { flag: "wx" });
    await rename(temporaryPath, path);
  } finally {
    await rm(temporaryPath, { force: true });
  }
}

async function load(path: string): Promise<Expedition> {
  const snapshot: ExpeditionSnapshot = JSON.parse(await readFile(path, "utf8"));
  return Expedition.fromSnapshot(snapshot);
}

function printStatus(expedition: Expedition): void {
  const { world, playerId, companionId, rationId, stops } = expedition;
  const now = world.getCurrentDate();
  const locationId = world.getPlayer()?.locationId;
  const location = locationId ? world.entities.get(locationId) : undefined;
  const guide = locationId ? world.ecology.getFieldGuide(locationId) : undefined;
  const condition = world.companions.getCondition(companionId);
  console.log(`${timestamp(now)} | ${location?.name ?? "Unknown location"}${guide?.tide ? ` | ${guide.tide} tide` : ""}`);
  console.log(`Coins ${world.economy.getWallet(playerId).balance} | Rations ${world.economy.getItemQuantity(playerId, rationId)} | Turtwig nutrition ${condition?.nutrition}/100, energy ${condition?.energy}/100`);
  if (condition?.trackPractice?.length) console.log(`Track search practice: ${condition.trackPractice.length}/3 days.`);
  const routes = locationId ? world.routes.getRoutesFrom(locationId) : [];
  const passage = routes.map(route => {
    const stop = Object.entries(stops).find(([, id]) => id === route.destinationId)?.[0];
    return `${stop} (${route.closed ? "closed" : `${route.durationSeconds / TIME.MINUTE} min`})`;
  });
  if (passage.length) console.log(`Trails: ${passage.join(", ")}`);
  if (world.entities.get(expedition.reviewerId)?.locationId === locationId) console.log("Mara is here.");
  if (expedition.delivery) console.log(`Parcel: ${expedition.delivery.status}.`);
  else if (locationId === stops.store) console.log(expedition.deliveryOffer);
  const assignment = expedition.campaign.assignment;
  if (assignment) {
    const deadline = timestamp(dateAt(expedition, assignment.promise.deadline));
    console.log(`Follow-up study: ${assignment.promise.status}${assignment.promise.status === "pending" ? ` | due ${deadline}` : ""}.`);
  } else if (locationId === stops.office && expedition.campaign.offerReady) {
    console.log("The board has a post-storm research assignment.");
  }
  const event = world.events.getPending()[0];
  if (event && event.dueAt <= world.getTime() && requiresPlayerDecision(event)) {
    console.log("A notice awaits acknowledgment. Use `notices` to read it, then `ack`.");
  } else if (world.actions.getPending()) {
    console.log("Action paused. Use `resume` or `cancel`.");
  }
}

function printResult(expedition: Expedition, result: SimulationActionResult): void {
  if (result.status === "interrupted") {
    printNotices(expedition);
    console.log("Use `ack`, then `resume` or `cancel`.");
  } else if (result.status === "rejected") {
    console.log(result.issue.message);
  } else {
    console.log(`Action ${result.status} after ${result.elapsedSeconds / TIME.MINUTE} min.${result.reason ? ` ${result.reason}` : ""}`);
    if (result.action.request.kind === "survey" && result.action.surveyIntervals?.length) printLog(expedition, true);
  }
  printStatus(expedition);
}

function printNotices({ world, playerId }: Expedition): void {
  const reports = world.knowledge.getReports(playerId);
  if (!reports.length) console.log("No notices received.");
  const epoch = world.getCurrentDate().getTime() - world.getTime() * 1000;
  for (const report of reports) {
    console.log(`${timestamp(new Date(epoch + report.learnedAt * 1000))} | ${report.text}`);
  }
}

function printLog({ world, playerId }: Expedition, latestOnly = false): void {
  const notes = world.actions.getSurveyNotes(playerId);
  const epoch = world.getCurrentDate().getTime() - world.getTime() * 1000;
  if (!notes.length) console.log("No field notes yet.");
  for (const note of latestOnly ? notes.slice(-1) : notes) {
    for (const interval of note.intervals) {
      const date = timestamp(new Date(epoch + interval.endedAt * 1000));
      const site = world.entities.get(note.habitatId)?.name;
      const description = interval.status === "interrupted"
        ? interval.reason
        : interval.evidence.map(entry => {
            const species = world.ecology.getSpeciesProfile(entry.speciesId)?.name ?? entry.speciesId;
            return entry.kind === "sign"
              ? `${species} ${entry.sign}${entry.detectedBy === "companion" ? " found by Turtwig" : ""}`
              : `${species} ${entry.behavior}`;
          }).join(", ") || "No sightings or signs";
      const tide = interval.status === "completed" && interval.tide ? ` (${interval.tide} tide)` : "";
      const station = note.station === "blind" ? " observation blind" : "";
      console.log(`${date} | ${site}${station}${tide} | ${description}`);
    }
  }
}

function dateAt({ world }: Expedition, time: number): Date {
  return new Date(world.getCurrentDate().getTime() + (time - world.getTime()) * 1000);
}

function printFinding(finding: StudyFinding): void {
  console.log(`${finding.outcome === "pattern_observed" ? "Pattern observed" : "Inconclusive"}. ${finding.feedback}`);
  for (const sample of finding.samples) {
    console.log(`${sample.date} | ${sample.station}, ${sample.tide} tide, ${sample.light} | Foraging: Wingull ${sample.wingull}, Wooper ${sample.wooper}`);
  }
}

function printStudy(expedition: Expedition): void {
  const { assignment, samples, reliability, permit, checkIn } = expedition.campaign;
  if (assignment) {
    console.log(`Post-storm study: ${assignment.promise.status}. Deadline ${timestamp(dateAt(expedition, assignment.promise.deadline))}.`);
    console.log(`Hypothesis A — ${assignment.plan.interaction}
Hypothesis B — ${assignment.plan.sharedTide}`);
    for (const sample of samples) {
      console.log(`${timestamp(dateAt(expedition, sample.startedAt))} | 15 min, ${sample.station}, ${sample.tide} tide, ${sample.light} | Foraging: Wingull ${sample.wingull}, Wooper ${sample.wooper}`);
    }
    if (assignment.finding) printFinding(assignment.finding);
  } else {
    console.log("Visit the survey office board from noon on May 30 to get the follow-up assignment.");
  }
  if (expedition.world.getPlayer()?.locationId === expedition.stops.office) {
    console.log(`Mara's view of your fieldwork reliability: ${reliability}.`);
  }
  if (permit && (reliability === "uncertain" || reliability === "unreliable")) {
    console.log("Blind permission is suspended. Speak with Mara about a check-in.");
  } else if (permit?.kind === "independent") {
    console.log("Blind permission: independent.");
  } else if (permit?.kind === "supervised") {
    console.log(`Supervised blind slot ${timestamp(dateAt(expedition, permit.opensAt))}–${timestamp(dateAt(expedition, permit.closesAt))}.`);
  }
  if (checkIn?.promise.status === "pending") {
    console.log(`Office check-in ${timestamp(dateAt(expedition, checkIn.opensAt))}–${timestamp(dateAt(expedition, checkIn.promise.deadline))}.`);
  }
}

async function play(): Promise<void> {
  let expedition = process.argv[2] ? await load(process.argv[2]) : Expedition.start();
  const input = createInterface({ input: process.stdin, output: process.stdout, terminal: !!process.stdin.isTTY });
  console.log("Saltmarsh Expedition and Field Campaign");
  console.log("Survey briefing — Visit the estuary during falling tide on May 30 (09:00–10:00), then compare it with low tide on May 31 (12:00–15:00). Record at least 15 minutes in each condition.");
  console.log("Missed the planned window? Any two suitable observations at the same site can support a report. Mara reviews notes in person at the survey office.");
  console.log("From noon after the storm, check the survey office board for a paid follow-up.");
  console.log(HELP);
  printStatus(expedition);

  if (process.stdin.isTTY) input.prompt();
  for await (const line of input) {
    const [command = "", ...words] = line.trim().split(/\s+/);
    const argument = words.join(" ");
    const { simulation, world, playerId, companionId } = expedition;
    try {
      switch (command.toLowerCase()) {
        case "status": printStatus(expedition); break;
        case "help": console.log(HELP); break;
        case "go": {
          const stop = argument.toLowerCase();
          if (!Object.hasOwn(expedition.stops, stop)) throw new Error("Choose store, office, estuary, or pond.");
          printResult(expedition, expedition.travel(stop as ExpeditionStop));
          break;
        }
        case "accept":
          expedition.acceptDelivery();
          console.log(expedition.deliveryOffer);
          break;
        case "deliver":
          expedition.deliver();
          console.log("Parcel delivered.");
          printStatus(expedition);
          break;
        case "buy": {
          const purchase = expedition.buyRations(Number(argument || "1"));
          console.log(`Bought ${purchase.quantity} ration(s) for ${purchase.total} coins.`);
          break;
        }
        case "feed":
        case "rest":
          printResult(expedition, simulation.careFor(playerId, companionId, command.toLowerCase() === "feed" ? "feed" : "rest"));
          break;
        case "board": {
          if (world.getPlayer()?.locationId !== expedition.stops.office) throw new Error("The assignment board is at the survey office.");
          if (!expedition.campaign.offerReady || expedition.campaign.assignment) printStudy(expedition);
          else {
            console.log(`Post-storm estuary follow-up — ${STUDY_PAYOUT} coins. If accepted today, due ${timestamp(dateAt(expedition, expedition.campaign.offeredDeadline))}.`);
            console.log("Compare Wingull and Wooper foraging in 15-minute surveys at the same station, UTC time, tide and light on two days. Quiet intervals count. Try 06:00 UTC at the estuary. Speak to Mara with `take-study`.");
          }
          break;
        }
        case "take-study":
          expedition.campaign.accept();
          printStudy(expedition);
          break;
        case "study": printStudy(expedition); break;
        case "plan": {
          const hypotheses = argument.split("|");
          if (hypotheses.length !== 2) throw new Error("Enter two hypotheses separated by |.");
          expedition.campaign.changePlan(hypotheses[0]!, hypotheses[1]!);
          printStudy(expedition);
          break;
        }
        case "extend": {
          const promise = expedition.campaign.extend();
          console.log(`Mara agrees. The new deadline is ${timestamp(dateAt(expedition, promise.deadline))}.`);
          break;
        }
        case "submit-study": {
          const alreadyPaid = expedition.campaign.assignment?.promise.status === "kept";
          printFinding(expedition.campaign.submit());
          console.log(alreadyPaid ? "Assignment already paid." : `Assignment complete. Received ${STUDY_PAYOUT} coins.`);
          break;
        }
        case "permit": expedition.campaign.requestPermit(); printStudy(expedition); break;
        case "blind": printResult(expedition, expedition.campaign.surveyBlind()); break;
        case "check-in": expedition.campaign.bookCheckIn(); printStudy(expedition); break;
        case "attend": expedition.campaign.attendCheckIn(); printStudy(expedition); break;
        case "track": printResult(expedition, expedition.survey(Number(argument || "15"), true)); break;
        case "survey": printResult(expedition, expedition.survey(Number(argument || "15"))); break;
        case "wait": {
          const minutes = Number(argument);
          if (!Number.isSafeInteger(minutes) || minutes <= 0) throw new Error("Enter a positive number of minutes.");
          printResult(expedition, simulation.submitAction({ kind: "wait", actorId: playerId, durationSeconds: minutes * TIME.MINUTE }));
          break;
        }
        case "log": printLog(expedition); break;
        case "report": {
          if (!argument) throw new Error("Enter a hypothesis after the report command.");
          const review = expedition.submitReport(QUESTION, argument);
          console.log(`${review.outcome === "approved" ? "Approved" : "Needs revision"}. ${review.feedback}`);
          break;
        }
        case "reports": {
          const reports = world.research.exportSnapshot().filter(report => report.researcherId === playerId);
          if (!reports.length) console.log("No research reports yet.");
          for (const { hypothesis, review } of reports) {
            console.log(`Hypothesis: ${hypothesis}`);
            if (review) console.log(review.feedback);
          }
          const skill = world.research.getFieldResearchSkill(playerId);
          console.log(`Field Research: ${skill.experience} mark(s), rank ${skill.proficiency}.`);
          break;
        }
        case "notices": printNotices(expedition); break;
        case "ack": {
          const event = world.events.getPending()[0];
          if (!event) throw new Error("No notice awaits acknowledgment.");
          const decision = simulation.acknowledgeEvent(event.id);
          console.log(decision.blockedAction?.reason ?? "Notice acknowledged.");
          break;
        }
        case "resume": printResult(expedition, simulation.resumeAction()); break;
        case "cancel": printResult(expedition, simulation.cancelAction()); break;
        case "save": await save(expedition, argument || DEFAULT_SAVE); console.log("Expedition saved."); break;
        case "load": expedition = await load(argument || DEFAULT_SAVE); printStatus(expedition); break;
        case "quit": return;
        case "": break;
        default: console.log("Unknown command. Type `help`.");
      }
    } catch (error) {
      console.log(error instanceof Error ? error.message : String(error));
    }
    if (process.stdin.isTTY) input.prompt();
  }
}

play().catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
