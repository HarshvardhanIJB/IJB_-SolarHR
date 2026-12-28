import { ConflictError, type ScopedSession } from '@solarhr/core';
import type { LeaveDayDetail } from './pure/day-codes';

/*
 * Seams for later packages. Until they register, there are no holidays, no leave and no closed
 * periods:
 *  - WP-22 (leave and holidays) calls `registerHolidayProvider` and `registerLeaveProvider`;
 *  - WP-21 (verification and period close) calls `registerPeriodLock`.
 * After any of their data changes they call `recomputeDays` for the people and dates affected.
 */

export interface HolidayQuery {
  from: string;
  to: string;
  legalEntityId: string | null;
  locationId: string | null;
  /** State of the work location (`locations.state_code`), for state holiday lists. */
  stateCode: string | null;
}
export interface HolidayEntry {
  date: string;
  label: string;
}
/** Holidays that apply to people working at one entity / location / state, between two dates. */
export type HolidayProvider = (
  s: ScopedSession,
  query: HolidayQuery,
) => Promise<readonly HolidayEntry[]>;

export interface LeaveQuery {
  personIds: readonly string[];
  from: string;
  to: string;
}
export interface LeaveEntry {
  personId: string;
  date: string;
  portion: 'full' | 'first_half' | 'second_half';
  label: string;
}
/** Approved leave of the given people between two dates, one entry per person and day. */
export type LeaveProvider = (s: ScopedSession, query: LeaveQuery) => Promise<readonly LeaveEntry[]>;

/** True when the person's day belongs to a closed period: the day is then never changed. */
export type PeriodLock = (
  s: ScopedSession,
  query: { personId: string; date: string },
) => Promise<boolean>;

/** Approved leave with the type of each day, for the codes days are shown with. */
export type LeaveDetailProvider = (
  s: ScopedSession,
  query: LeaveQuery,
) => Promise<readonly (LeaveDayDetail & { personId: string; date: string })[]>;

/** The attendance period (cycle) holding a person's day, and its cut-off date; null without one. */
export type CycleProvider = (
  s: ScopedSession,
  query: { personId: string; date: string },
) => Promise<{ from: string; to: string; cutOffDate: string } | null>;

/**
 * The ways into the leave module that a late-arrival deduction needs. All are called with a trusted
 * session after the caller's own right and scope were checked.
 */
export interface LateLedger {
  /** What may still be taken from a leave type, less what already waits for approval; null: no such type. */
  availableMilli(
    s: ScopedSession,
    input: { personId: string; leaveTypeCode: string },
  ): Promise<number | null>;
  /** Raises the balance deduction (decided by a second person there). `s` carries the maker. */
  debitLeave(
    s: ScopedSession,
    input: { personId: string; leaveTypeCode: string; milliDays: number; reason: string },
  ): Promise<{ id: string }>;
  /** Raises the give-back of a deduction, decided the same way. */
  creditLeave(
    s: ScopedSession,
    input: { personId: string; leaveTypeCode: string; milliDays: number; reason: string },
  ): Promise<{ id: string }>;
  /** Where each raised adjustment stands. */
  debitStatuses(
    s: ScopedSession,
    raised: readonly { id: string; personId: string }[],
  ): Promise<Map<string, string>>;
  /**
   * Loss of pay for a day attended; absent until the leave module offers it. A repeat with the same
   * `ref` adds nothing.
   */
  recordLossOfPay?(
    s: ScopedSession,
    input: { personId: string; date: string; milliDays: number; reason: string; ref: string },
  ): Promise<{ id: string }>;
  reverseLossOfPay?(
    s: ScopedSession,
    input: { id: string; reason: string },
  ): Promise<{ id: string }>;
}

let leaveDetailProvider: LeaveDetailProvider | null = null;
let cycleProvider: CycleProvider | null = null;
let lateLedger: LateLedger | null = null;

export function registerLeaveDetailProvider(provider: LeaveDetailProvider | null): void {
  leaveDetailProvider = provider;
}
export function registerCycleProvider(provider: CycleProvider | null): void {
  cycleProvider = provider;
}
export function registerLateLedger(ledger: LateLedger | null): void {
  lateLedger = ledger;
}
export const lateLedgerInUse = (): LateLedger | null => lateLedger;
export async function leaveDetailFor(s: ScopedSession, query: LeaveQuery) {
  return leaveDetailProvider && query.personIds.length > 0 ? leaveDetailProvider(s, query) : [];
}
export async function cycleFor(s: ScopedSession, query: { personId: string; date: string }) {
  return cycleProvider ? cycleProvider(s, query) : null;
}

let holidayProvider: HolidayProvider | null = null;
let leaveProvider: LeaveProvider | null = null;
let periodLock: PeriodLock | null = null;
/** Period close works a person's overtime out again when an approval for a day arrives. */
export type DutyApprovedHook = (
  s: ScopedSession,
  input: { personId: string; date: string },
  options: { now: Date },
) => Promise<void>;
let dutyApproved: DutyApprovedHook | null = null;

/**
 * Where an eligible person stands against the statutory hours on a date, for the approval of extra
 * work: the figures to show, and which of them the company has chosen to enforce. Null for anyone
 * else. Period close answers it.
 */
export interface OvertimeStanding {
  /** Overtime of the quarter: worked so far, and approved for days still to come. */
  quarterUsedMinutes: number;
  quarterLimitMinutes: number;
  /** Time worked in the date's week so far, and what the law allows in a day and a week. */
  weekWorkedMinutes: number;
  dailyMinutes: number;
  weeklyMinutes: number;
  /** What the date's shift asks, and the rest of its week as worked and approved so far. */
  dayRosteredMinutes: number;
  weekOtherMinutes: number;
  /** An approval past one of these is refused; otherwise it is only shown. */
  ceilingBinds: boolean;
  dailyBinds: boolean;
  weeklyBinds: boolean;
}
export type OvertimeStandingProvider = (
  s: ScopedSession,
  query: { personId: string; date: string; today: string },
) => Promise<OvertimeStanding | null>;
let overtimeStanding: OvertimeStandingProvider | null = null;
export function registerOvertimeStanding(provider: OvertimeStandingProvider | null): void {
  overtimeStanding = provider;
}
export async function overtimeStandingFor(
  s: ScopedSession,
  query: { personId: string; date: string; today: string },
): Promise<OvertimeStanding | null> {
  return overtimeStanding ? overtimeStanding(s, query) : null;
}

export function registerHolidayProvider(provider: HolidayProvider | null): void {
  holidayProvider = provider;
}
export function registerLeaveProvider(provider: LeaveProvider | null): void {
  leaveProvider = provider;
}
export function registerPeriodLock(lock: PeriodLock | null): void {
  periodLock = lock;
}
export function registerDutyApprovedHook(hook: DutyApprovedHook | null): void {
  dutyApproved = hook;
}
export async function dutyWasApproved(
  s: ScopedSession,
  input: { personId: string; date: string },
  options: { now: Date },
): Promise<void> {
  if (dutyApproved) await dutyApproved(s, input, options);
}
export function resetSeams(): void {
  holidayProvider = null;
  leaveProvider = null;
  periodLock = null;
  dutyApproved = null;
  overtimeStanding = null;
  leaveDetailProvider = null;
  cycleProvider = null;
  lateLedger = null;
}

export async function holidaysFor(
  s: ScopedSession,
  query: HolidayQuery,
): Promise<readonly HolidayEntry[]> {
  return holidayProvider ? holidayProvider(s, query) : [];
}
export async function leaveFor(
  s: ScopedSession,
  query: LeaveQuery,
): Promise<readonly LeaveEntry[]> {
  return leaveProvider && query.personIds.length > 0 ? leaveProvider(s, query) : [];
}
export async function isPeriodLocked(
  s: ScopedSession,
  query: { personId: string; date: string },
): Promise<boolean> {
  return periodLock ? periodLock(s, query) : false;
}
/** Refuses a change to a closed period. */
export async function assertPeriodOpen(
  s: ScopedSession,
  query: { personId: string; date: string },
): Promise<void> {
  if (await isPeriodLocked(s, query)) throw new ConflictError('errors.attendance.periodClosed');
}
