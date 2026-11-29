
// ==========================================
// Pokemon Ecosystem
// Core Engine — Simulation Clock
// ==========================================

import type { SimulationTime } from "./types.js";
import type { WorldState } from "../saves/worldstate.js";

// ==========================================
// Time Constants
// ==========================================

export const TIME = {
  SECOND: 1,
  MINUTE: 60,
  QUARTER_HOUR: 900,
  HOUR: 3600,
  DAY: 86400,
  WEEK: 604800
} as const;

// ==========================================
// Time Types
// ==========================================

export type TimeUnit =
  | "seconds"
  | "minutes"
  | "hours"
  | "days"
  | "weeks";

export type Season =
  | "spring"
  | "summer"
  | "autumn"
  | "winter";

export type TimeOfDay =
  | "night"
  | "dawn"
  | "morning"
  | "afternoon"
  | "dusk"
  | "evening";

export interface CalendarDate {
  year: number;
  month: number;
  day: number;
  weekday: number;
  hour: number;
  minute: number;
  second: number;

  season: Season;
  timeOfDay: TimeOfDay;
}

export interface TickSummary {
  minutes: number;
  quarterHours: number;
  hours: number;
  days: number;
  weeks: number;
  months: number;
  seasons: number;
  years: number;
}

export interface TimeAdvanceResult {
  previousTime: SimulationTime;
  currentTime: SimulationTime;
  elapsedSeconds: number;

  previousDate: string;
  currentDate: string;

  ticks: TickSummary;
}

// ==========================================
// Time Conversion
// ==========================================

export function toSeconds(
  amount: number,
  unit: TimeUnit
): number {

  if (!Number.isFinite(amount) || amount < 0) {
    throw new Error("Invalid time duration.");
  }

  const multipliers: Record<TimeUnit, number> = {
    seconds: TIME.SECOND,
    minutes: TIME.MINUTE,
    hours: TIME.HOUR,
    days: TIME.DAY,
    weeks: TIME.WEEK
  };

  const seconds = amount * multipliers[unit];

  if (!Number.isSafeInteger(seconds)) {
    throw new Error(
      "Duration must resolve to whole, safe seconds."
    );
  }

  return seconds;
}

// ==========================================
// Calendar Utilities
// ==========================================

export function isLeapYear(year: number): boolean {
  return (
    year % 4 === 0 &&
    (year % 100 !== 0 || year % 400 === 0)
  );
}

export function getSeason(month: number): Season {

  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new Error("Invalid calendar month.");
  }

  if (month >= 3 && month <= 5) {
    return "spring";
  }

  if (month >= 6 && month <= 8) {
    return "summer";
  }

  if (month >= 9 && month <= 11) {
    return "autumn";
  }

  return "winter";
}

export function getTimeOfDay(
  hour: number
): TimeOfDay {

  if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
    throw new Error("Invalid hour.");
  }

  if (hour < 5) return "night";
  if (hour < 7) return "dawn";
  if (hour < 12) return "morning";
  if (hour < 17) return "afternoon";
  if (hour < 19) return "dusk";
  if (hour < 22) return "evening";

  return "night";
}

function getSeasonIndex(date: Date): number {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();

  return Math.floor(
    (year * 12 + month - 2) / 3
  );
}

function countBoundaries(
  previous: number,
  current: number,
  interval: number
): number {

  return (
    Math.floor(current / interval) -
    Math.floor(previous / interval)
  );
}

// ==========================================
// World Clock
// ==========================================

export class WorldClock {

  constructor(
    private readonly world: WorldState
  ) {}

  // Retrieve elapsed simulation seconds

  getTime(): SimulationTime {
    return this.world.getTime();
  }

  // Retrieve current world date

  getDate(): Date {
    return this.world.getCurrentDate();
  }

  // Retrieve calendar information

  getCalendar(): CalendarDate {

    const date = this.getDate();

    return {
      year: date.getUTCFullYear(),
      month: date.getUTCMonth() + 1,
      day: date.getUTCDate(),
      weekday: date.getUTCDay(),

      hour: date.getUTCHours(),
      minute: date.getUTCMinutes(),
      second: date.getUTCSeconds(),

      season: getSeason(date.getUTCMonth() + 1),

      timeOfDay: getTimeOfDay(
        date.getUTCHours()
      )
    };
  }

  // Determine whether it is daytime

  isDaytime(): boolean {
    const hour = this.getDate().getUTCHours();

    return hour >= 6 && hour < 18;
  }

  // Advance simulation time

  advance(
    amount: number,
    unit: TimeUnit = "seconds"
  ): TimeAdvanceResult {

    const elapsedSeconds = toSeconds(amount, unit);

    const previousTime = this.world.getTime();
    const previousDate = this.getDate();

    const currentTime =
      previousTime + elapsedSeconds;

    if (!Number.isSafeInteger(currentTime)) {
      throw new Error("Simulation time overflow.");
    }

    const currentDate = new Date(
      previousDate.getTime() +
      elapsedSeconds * 1000
    );

    if (Number.isNaN(currentDate.getTime())) {
      throw new Error("Calendar date overflow.");
    }

    // Absolute calendar timestamps in seconds

    const before = previousDate.getTime() / 1000;
    const after = currentDate.getTime() / 1000;

    const previousMonth =
      previousDate.getUTCFullYear() * 12 +
      previousDate.getUTCMonth();

    const currentMonth =
      currentDate.getUTCFullYear() * 12 +
      currentDate.getUTCMonth();

    const ticks: TickSummary = {
      minutes: countBoundaries(
        before, after, TIME.MINUTE
      ),

      quarterHours: countBoundaries(
        before, after, TIME.QUARTER_HOUR
      ),

      hours: countBoundaries(
        before, after, TIME.HOUR
      ),

      days: countBoundaries(
        before, after, TIME.DAY
      ),

      // Monday-based weekly boundaries
      weeks: countBoundaries(
        before - 4 * TIME.DAY,
        after - 4 * TIME.DAY,
        TIME.WEEK
      ),

      months: currentMonth - previousMonth,

      seasons:
        getSeasonIndex(currentDate) -
        getSeasonIndex(previousDate),

      years:
        currentDate.getUTCFullYear() -
        previousDate.getUTCFullYear()
    };

    this.world.setTime(currentTime);

    return {
      previousTime,
      currentTime,
      elapsedSeconds,

      previousDate: previousDate.toISOString(),
      currentDate: currentDate.toISOString(),

      ticks
    };
  }

  // Advance to a specific calendar date

  advanceTo(date: string | Date): TimeAdvanceResult {

    const target = new Date(date);

    if (Number.isNaN(target.getTime())) {
      throw new Error("Invalid target date.");
    }

    const difference =
      (target.getTime() - this.getDate().getTime()) /
      1000;

    if (difference < 0) {
      throw new Error(
        "Cannot advance to a past date."
      );
    }

    return this.advance(difference, "seconds");
  }

  // Advance to the beginning of tomorrow

  advanceToNextDay(): TimeAdvanceResult {

    const target = this.getDate();

    target.setUTCHours(0, 0, 0, 0);

    target.setUTCDate(
      target.getUTCDate() + 1
    );

    return this.advanceTo(target);
  }

  // Human-readable date

  formatDate(): string {

    return this.getDate().toLocaleString(
      "en-US",
      {
        timeZone: "UTC",
        weekday: "long",
        year: "numeric",
        month: "long",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        second: "2-digit",
        hour12: true
      }
    );
  }
}
