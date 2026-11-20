/*
 * Inputs and outputs of the day engine. Everything is plain data: instants are ISO strings,
 * dates are YYYY-MM-DD in the organisation's time zone, durations are whole minutes.
 */

export const DAY_STATUSES = [
  'present',
  'half_day',
  'absent',
  'weekly_off',
  'holiday',
  'on_leave',
  'work_from_home',
  'on_duty',
] as const;
export type DayStatus = (typeof DAY_STATUSES)[number];

export type PunchDirection = 'in' | 'out';
export type PunchKind = 'office' | 'wfh' | 'on_duty';
export type PunchSource = 'web' | 'phone' | 'regularisation' | 'system';
export type DayType = 'working' | 'weekly_off' | 'holiday';

export interface PunchInput {
  id: string;
  /** The server's time of the punch (ISO instant). */
  at: string;
  direction: PunchDirection;
  kind: PunchKind;
  source: PunchSource;
  /** Result of the location check at the time of the punch. */
  locationStatus?: 'not_checked' | 'inside' | 'outside' | 'no_boundary' | 'unavailable' | undefined;
}

export interface ShiftBreak {
  start: string;
  end: string;
  paid: boolean;
}

export interface ShiftTimes {
  versionId: string;
  code: string;
  /** HH:MM. */
  start: string;
  /** HH:MM; at or before `start` means the shift ends the next day. */
  end: string;
  breaks: readonly ShiftBreak[];
}

/** The numbers of the company policy for one person's grade on one day. Rule data, never code. */
export interface DayPolicy {
  graceMinutes: number;
  earlyLeaveGraceMinutes: number;
  halfDayMinMinutes: number;
  fullDayMinMinutes: number;
  /** Arrival this many minutes after the shift start counts as a half day; 0 switches it off. */
  lateHalfDayAfterMinutes: number;
  /** Leaving this many minutes before the shift end counts as a half day; 0 switches it off. */
  earlyHalfDayBeforeMinutes: number;
  autoCheckoutEnabled: boolean;
  autoCheckoutDelayMinutes: number;
  /** Rule version ids this policy was read from. */
  versionIds: readonly string[];
}

/** Statutory working-hour limits, read for flags only. */
export interface StatutoryLimits {
  dailyMinutes: number | null;
  spreadOverMinutes: number | null;
  versionIds: readonly string[];
}

export interface DayMarkerInput {
  id: string;
  kind: 'wfh' | 'on_duty';
}

export interface LeaveInput {
  portion: 'full' | 'first_half' | 'second_half';
  label: string;
}

export interface DayInput {
  date: string;
  timeZone: string;
  /** The instant the computation is made at (ISO). Decides whether the day is still running. */
  now: string;
  shift: ShiftTimes | null;
  /** Punches at or after `from` and before `to` belong to this day. */
  window: { from: string; to: string };
  weeklyOff: boolean;
  holiday: { label: string } | null;
  leave: LeaveInput | null;
  punches: readonly PunchInput[];
  markers: readonly DayMarkerInput[];
  policy: DayPolicy;
  limits: StatutoryLimits | null;
}

export type Flag =
  | 'late'
  | 'early_leaving'
  | 'half_day_late'
  | 'half_day_early'
  | 'missing_out'
  | 'out_without_in'
  | 'duplicate_in'
  | 'duplicate_out'
  | 'in_progress'
  | 'auto_checkout'
  | 'auto_checkout_pending'
  | 'regularised'
  | 'worked_on_weekly_off'
  | 'worked_on_holiday'
  | 'worked_on_leave'
  | 'half_day_leave'
  | 'below_minimum_hours'
  | 'no_roster'
  | 'not_in_yet'
  | 'outside_boundary'
  | 'over_daily_hours'
  | 'over_spread_over';

export interface ExplanationStep {
  /** Translation key suffix (`attendance.explain.<code>`). */
  code: string;
  params: Record<string, string | number | boolean>;
  /** Rule versions this step used. */
  versionIds: string[];
}

export interface DayResult {
  date: string;
  status: DayStatus;
  dayType: DayType;
  holidayLabel: string | null;
  expectedMinutes: number;
  workedMinutes: number;
  lateMinutes: number;
  earlyMinutes: number;
  firstIn: string | null;
  lastOut: string | null;
  flags: Flag[];
  explanation: ExplanationStep[];
  /** Every rule version the answer depends on. */
  versionIds: string[];
  /** When the worker should add a check-out, if the day has an open check-in. */
  autoCheckoutAt: string | null;
  /** Worked a holiday or weekly off: a claim may be raised. */
  offDayWork: { kind: 'holiday' | 'weekly_off'; workedMinutes: number } | null;
  /** True when the answer would differ at another `now` (the day is still running). */
  dependsOnNow: boolean;
}
