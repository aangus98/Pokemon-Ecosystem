/**
 * Adaptive time (Phase II.10.4).
 *
 * The world advances only when a command asks it to; nothing here, or anywhere in the
 * engine, reads the wall clock or runs on a timer, so real-world inactivity never moves
 * the world. A command may advance:
 *
 * - by a span: minutes, hours, days, weeks, or calendar months and years (31 January plus
 *   one month is 28 or 29 February; the time of day is kept);
 * - until a date;
 * - until the next notable event: one that concerns the player (any event marked as
 *   requiring the player), or one of the named event types, within a horizon.
 *
 * Long skips are processed through the ordinary event queue, so a year advanced in one
 * command leaves the world exactly as a year advanced a day at a time. Routine module
 * ticks are tallied rather than recorded one by one (see EventHandler.routine), which
 * keeps long skips cheap in memory and in saves. Every advance is logged here with what
 * was asked, where it stopped and why.
 */
import { TIME } from "../engine/clock.js";
import type { WorldEvent } from "../engine/events.js";
import type { SimulationTime } from "../engine/types.js";
import type { WorldState } from "../saves/worldstate.js";

export const ADVANCE_UNITS = ["minute", "hour", "day", "week", "month", "year"] as const;
export type AdvanceUnit = typeof ADVANCE_UNITS[number];
export type AdvanceRequest =
  | { readonly kind: "span"; readonly unit: AdvanceUnit; readonly count?: number }
  | { readonly kind: "until"; readonly date: string }
  | { readonly kind: "next-event"; readonly within?: { readonly unit: AdvanceUnit; readonly count?: number }; readonly types?: readonly string[] };

export type AdvanceStop =
  /** The target time was reached. */
  | "reached"
  /** A notable event was processed; time stops just after it. */
  | "notable"
  /** An event awaits the player's decision; time stops just before it. */
  | "decision"
  /** An event handler failed; time stops where it failed. */
  | "failure";

export interface AdvancePlan { readonly target: SimulationTime; readonly label: string }

export interface AdvanceEntry {
  readonly seq: number;
  readonly request: AdvanceRequest;
  readonly label: string;
  readonly from: SimulationTime;
  readonly target: SimulationTime;
  readonly to: SimulationTime;
  readonly stopped: AdvanceStop;
  readonly event?: { readonly id: string; readonly type: string; readonly at: SimulationTime };
  /** Events recorded in history during the advance. */
  readonly recorded: number;
  /** Routine ticks run during the advance. */
  readonly routine: number;
}

export interface TimekeepingSnapshot { readonly log: AdvanceEntry[] }

const MAX_COUNT = 1_000;
const SPAN_SECONDS: Partial<Record<AdvanceUnit, number>> = { minute: TIME.MINUTE, hour: TIME.HOUR, day: TIME.DAY, week: TIME.WEEK };
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function startOf(world: WorldState): number { return world.getCurrentDate().getTime() - world.getTime() * 1000; }

export function formatWhen(world: WorldState, time: SimulationTime): string {
  const d = new Date(startOf(world) + time * 1000);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

function count(n: number | undefined): number {
  const c = n ?? 1;
  if (!Number.isSafeInteger(c) || c < 1 || c > MAX_COUNT) throw new Error(`Advance count must be a whole number from 1 to ${MAX_COUNT}.`);
  return c;
}

function plural(n: number, unit: string): string { return `${n} ${unit}${n === 1 ? "" : "s"}`; }

/** The time a span lands on, from `from`, by the calendar. */
export function spanEnd(start: number, from: SimulationTime, unit: AdvanceUnit, n: number): SimulationTime {
  if (!ADVANCE_UNITS.includes(unit)) throw new Error(`Unknown unit of time: ${String(unit)}.`);
  const fixed = SPAN_SECONDS[unit];
  if (fixed !== undefined) return from + fixed * n;
  const d = new Date(start + from * 1000);
  const months = unit === "month" ? n : 12 * n, y = d.getUTCFullYear(), m = d.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const end = Date.UTC(y, m, Math.min(d.getUTCDate(), lastDay), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds());
  return Math.round((end - start) / 1000);
}

/** Work out where a request would stop if nothing interrupted it. Throws on a request that cannot be met. */
export function planAdvance(world: WorldState, request: AdvanceRequest): AdvancePlan {
  const now = world.getTime(), startDate = startOf(world);
  let target: SimulationTime, label: string;
  switch (request?.kind) {
    case "span": {
      const n = count(request.count);
      target = spanEnd(startDate, now, request.unit, n);
      label = plural(n, request.unit);
      break;
    }
    case "until": {
      const at = Date.parse(request.date);
      if (typeof request.date !== "string" || Number.isNaN(at)) throw new Error("Advance date must be an ISO date.");
      target = Math.floor((at - startDate) / 1000);
      if (target <= now) throw new Error("Time cannot be advanced to the past or the present.");
      label = "until a date";
      break;
    }
    case "next-event": {
      const w = request.within ?? { unit: "year" as const, count: 1 }, n = count(w.count);
      if (request.types !== undefined && (!Array.isArray(request.types) || request.types.some(t => typeof t !== "string" || !t.trim()))) throw new Error("Event types must be non-empty names.");
      target = spanEnd(startDate, now, w.unit, n);
      label = `until the next ${request.types?.length ? request.types.join(" or ") : "event for the player"} (within ${plural(n, w.unit)})`;
      break;
    }
    default: throw new Error("Unknown kind of advance.");
  }
  if (!Number.isSafeInteger(target) || target <= now) throw new Error("Invalid advance target.");
  return { target, label: `${label}, to ${formatWhen(world, target)}` };
}

/** Whether an event should stop a next-event advance. */
export function isNotable(event: WorldEvent, types?: readonly string[]): boolean {
  if (types?.length) return types.some(t => event.type === t || event.type.startsWith(t.endsWith(".") ? t : `${t}.`));
  return event.requiresPlayer;
}

export class TimekeepingSystem {
  private log: AdvanceEntry[] = [];

  constructor(private readonly world: WorldState) {}

  /** Where a request would stop if nothing interrupted it. */
  plan(request: AdvanceRequest): AdvancePlan { return planAdvance(this.world, request); }

  record(entry: Omit<AdvanceEntry, "seq">): AdvanceEntry {
    const full = { seq: this.log.length + 1, ...structuredClone(entry) };
    this.log.push(full);
    return structuredClone(full);
  }

  history(options: { since?: SimulationTime } = {}): AdvanceEntry[] {
    return structuredClone(this.log.filter(e => options.since === undefined || e.to >= options.since));
  }

  /** Simulated time advanced, in seconds, by logged commands. */
  elapsed(): number { return this.log.reduce((s, e) => s + (e.to - e.from), 0); }

  isEmpty(): boolean { return !this.log.length; }
  exportSnapshot(): TimekeepingSnapshot { return { log: structuredClone(this.log) }; }
  restore(snapshot: unknown): void {
    const s = snapshot as TimekeepingSnapshot;
    if (!s || !Array.isArray(s.log)) throw new Error("Invalid timekeeping snapshot.");
    let prev = -1, seq = 0;
    for (const e of s.log) {
      if (!e || e.seq !== ++seq || typeof e.label !== "string" || !["reached", "notable", "decision", "failure"].includes(e.stopped) ||
        ![e.from, e.to, e.target, e.recorded, e.routine].every(n => Number.isSafeInteger(n) && n >= 0) || e.to < e.from || e.from < prev) throw new Error("Invalid timekeeping log entry.");
      prev = e.to;
    }
    this.log = structuredClone(s.log);
  }
}
