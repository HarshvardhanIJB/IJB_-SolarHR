import { ConflictError, type ScopedSession } from '@solarhr/core';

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

let holidayProvider: HolidayProvider | null = null;
let leaveProvider: LeaveProvider | null = null;
let periodLock: PeriodLock | null = null;

export function registerHolidayProvider(provider: HolidayProvider | null): void {
  holidayProvider = provider;
}
export function registerLeaveProvider(provider: LeaveProvider | null): void {
  leaveProvider = provider;
}
export function registerPeriodLock(lock: PeriodLock | null): void {
  periodLock = lock;
}
export function resetSeams(): void {
  holidayProvider = null;
  leaveProvider = null;
  periodLock = null;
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
