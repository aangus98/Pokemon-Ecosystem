import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { TIME } from "../engine/clock.js";
import { requiresPlayerDecision } from "../engine/events.js";
import type { SimulationActionResult } from "../engine/simulation.js";
import type { WorldSnapshot } from "../saves/worldstate.js";
import { Expedition } from "./expedition.js";
import type { ExpeditionStop } from "./expedition.js";

const HELP = `status | go <store|office|estuary|pond> | wait <minutes>
accept | deliver | buy <rations> | feed | rest
survey [minutes] | log | report <hypothesis> | reports | notices
ack | resume | cancel | save [file] | load [file] | help | quit`;
const QUESTION = "How does the tide change what wildlife can be observed at the estuary?";
const DEFAULT_SAVE = "expedition-save.json";

function timestamp(date: Date): string {
  return date.toISOString().replace("T", " ").slice(0, 19) + " UTC";
}

async function save(expedition: Expedition, path: string): Promise<void> {
  const temporaryPath = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporaryPath, JSON.stringify(expedition.simulation.checkpoint()), { flag: "wx" });
    await rename(temporaryPath, path);
  } finally {
    await rm(temporaryPath, { force: true });
  }
}

async function load(path: string): Promise<Expedition> {
  const snapshot: WorldSnapshot = JSON.parse(await readFile(path, "utf8"));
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
  const routes = locationId ? world.routes.getRoutesFrom(locationId) : [];
  const passage = routes.map(route => {
    const stop = Object.entries(stops).find(([, id]) => id === route.destinationId)?.[0];
    return `${stop} (${route.closed ? "closed" : `${route.durationSeconds / TIME.MINUTE} min`})`;
  });
  if (passage.length) console.log(`Trails: ${passage.join(", ")}`);
  if (world.entities.get(expedition.reviewerId)?.locationId === locationId) console.log("Mara is here.");
  if (expedition.delivery) console.log(`Parcel: ${expedition.delivery.status}.`);
  else if (locationId === stops.store) console.log(expedition.deliveryOffer);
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
    if (result.status === "succeeded" && result.action.request.kind === "survey") printLog(expedition, true);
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
            return entry.kind === "sign" ? `${species} ${entry.sign}` : `${species} ${entry.behavior}`;
          }).join(", ") || "No sightings or signs";
      const tide = interval.status === "completed" && interval.tide ? ` (${interval.tide} tide)` : "";
      console.log(`${date} | ${site}${tide} | ${description}`);
    }
  }
}

async function play(): Promise<void> {
  let expedition = process.argv[2] ? await load(process.argv[2]) : Expedition.start();
  const input = createInterface({ input: process.stdin, output: process.stdout, terminal: !!process.stdin.isTTY });
  console.log("Saltmarsh Expedition");
  console.log("Survey briefing — Visit the estuary during falling tide on May 30 (09:00–10:00), then compare it with low tide on May 31 (12:00–15:00). Record at least 15 minutes in each condition.");
  console.log("Missed the planned window? Any two suitable observations at the same site can support a report. Mara reviews notes in person at the survey office.");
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
