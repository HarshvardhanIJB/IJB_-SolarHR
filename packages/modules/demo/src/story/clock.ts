import { businessDate } from '@solarhr/core';
import { setClockOverride } from '@solarhr/module-attendance';
import { setBenefitsClockOverride } from '@solarhr/module-benefits';
import { zonedMs } from '@solarhr/module-attendance/client';
import { setExpensesClockOverride } from '@solarhr/module-expenses';
import { setPettyCashClockOverride } from '@solarhr/module-petty-cash';
import { setHelpdeskClockOverride } from '@solarhr/module-helpdesk';
import { setIncentivesClockOverride } from '@solarhr/module-incentives';
import { setLearningClockOverride } from '@solarhr/module-learning';
import { setLeaveClockOverride } from '@solarhr/module-leave';
import { setPayrollRunClockOverride } from '@solarhr/module-payroll-run';
import { setPeriodCloseClockOverride } from '@solarhr/module-period-close';
import { setSettlementsClockOverride } from '@solarhr/module-settlements';

/*
 * One clock for the whole demo story. "Today" is the organisation's business date when the story runs
 * (DEMO_STORY_TODAY=YYYY-MM-DD pins it, for tests and for a local run). Every event is placed relative
 * to it, and the modules whose services read a clock of their own are pinned to the instant of the
 * event being written (their exported clock overrides), so a service sees the day the story is at.
 * Pure date arithmetic on YYYY-MM-DD strings (UTC days: no time zone enters a date here).
 */

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The story's today: the pinned date, or the organisation's date now. */
export function storyToday(timeZone: string, pinned = process.env['DEMO_STORY_TODAY']): string {
  if (pinned) {
    if (!DATE.test(pinned) || Number.isNaN(Date.parse(`${pinned}T00:00:00Z`)))
      throw new Error(`DEMO_STORY_TODAY is not a date (YYYY-MM-DD): ${pinned}`);
    return pinned;
  }
  return businessDate(timeZone);
}

/** The date of an instant in a time zone. */
export const businessDateOf = (at: Date, timeZone: string): string => businessDate(timeZone, at);

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** YYYY-MM of a date. */
export const monthOf = (date: string): string => date.slice(0, 7);

/** A month moved by n (YYYY-MM). */
export function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const index = y * 12 + (m - 1) + n;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
}

export function lastDayOf(month: string): string {
  return addDays(`${addMonths(month, 1)}-01`, -1);
}

/** Months from `from` to `to`, both included. */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let m = from; m <= to; m = addMonths(m, 1)) out.push(m);
  return out;
}

/** 0 = Sunday. */
export const weekday = (date: string): number => new Date(`${date}T00:00:00Z`).getUTCDay();

export function eachDay(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

/**
 * The attendance period a pay month reads (the demo cycle starts on `startDay`, 26 in the seed): for
 * December with start day 26 it is 26 November to 25 December.
 */
export function periodOfMonth(month: string, startDay: number): { from: string; to: string } {
  if (startDay === 1) return { from: `${month}-01`, to: lastDayOf(month) };
  const previous = addMonths(month, -1);
  return {
    from: `${previous}-${String(startDay).padStart(2, '0')}`,
    to: `${month}-${String(startDay - 1).padStart(2, '0')}`,
  };
}

/** A small stable number from a text (spreading variety over people and days without randomness). */
export function hashOf(text: string): number {
  let h = 2166136261;
  for (const ch of text) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export class StoryClock {
  constructor(
    readonly timeZone: string,
    readonly today: string,
  ) {}

  /** The instant of a wall-clock time on a date, in the organisation's zone. */
  at(date: string, hhmm = '10:00'): Date {
    return new Date(zonedMs(date, hhmm, this.timeZone));
  }

  /**
   * The story's "now" for things that happen today: a fixed morning time on today, or the real time
   * when that is earlier (so nothing is stamped ahead of the real clock on a real-time run).
   */
  get now(): Date {
    const morning = this.at(this.today, '09:30');
    const real = new Date();
    return businessDate(this.timeZone, real) === this.today && real < morning
      ? new Date(real.getTime() - 60_000)
      : morning;
  }

  get yesterday(): string {
    return addDays(this.today, -1);
  }

  get month(): string {
    return monthOf(this.today);
  }

  /** Pins the clocks of the modules that read one of their own (null puts the real clock back). */
  pin(instant: Date | null): void {
    const fn = instant ? () => instant : null;
    setClockOverride(fn);
    setLeaveClockOverride(fn);
    setPeriodCloseClockOverride(fn);
    setPayrollRunClockOverride(fn);
    setExpensesClockOverride(fn);
    setPettyCashClockOverride(fn);
    setSettlementsClockOverride(fn);
    setHelpdeskClockOverride(fn);
    setIncentivesClockOverride(fn);
    setBenefitsClockOverride(fn);
    setLearningClockOverride(fn);
  }
}

// ---------------------------------------------------------------------------------------------
// Story time for the services that read the JS clock themselves (recruitment, offers, onboarding,
// joining): only inside the story's own process, only around one step, always put back. The same
// technique the pinned-date browser runs use (apps/web/e2e/pin-date/preload.mjs). Rows the database
// stamps itself (created_at, audit rows) keep the real time.

const RealDate = globalThis.Date;
let shiftMs = 0;
let installed = false;

function installStoryDate(): void {
  if (installed) return;
  installed = true;
  class StoryDate extends RealDate {
    constructor(...args: unknown[]) {
      if (args.length === 0) super(RealDate.now() + shiftMs);
      else super(...(args as [string | number | Date]));
    }
    static override now(): number {
      return RealDate.now() + shiftMs;
    }
    // A date made before the shift (or by a library holding the real constructor) is still a Date.
    static override [Symbol.hasInstance](value: unknown): boolean {
      return value instanceof RealDate;
    }
  }
  globalThis.Date = StoryDate as DateConstructor;
}

/** Runs one step with the process clock at a story instant, and puts the real clock back after. */
export async function atStoryTime<R>(instant: Date, work: () => Promise<R>): Promise<R> {
  installStoryDate();
  const before = shiftMs;
  shiftMs = instant.getTime() - RealDate.now();
  try {
    return await work();
  } finally {
    shiftMs = before;
  }
}

/**
 * Runs one call with the real process clock inside a story step: object storage signs its requests
 * and addresses with the clock, and refuses one that is far off. The story runs one step at a time,
 * so nothing else reads the clock meanwhile.
 */
export async function atRealTime<R>(work: () => Promise<R>): Promise<R> {
  const before = shiftMs;
  shiftMs = 0;
  try {
    return await work();
  } finally {
    shiftMs = before;
  }
}

/** Puts the real process clock back (after every chapter, whatever happened in it). */
export function resetStoryTime(): void {
  shiftMs = 0;
}

/** True when the process clock is the real one. */
export function realClockIsOn(): boolean {
  return shiftMs === 0;
}
