/*
 * The pure rules of joining and probation (WP-18): due dates of tasks and policies, which tasks and
 * plans apply, what stands in the way of a conversion, and where a probation stands. No database and
 * no clock: the organisation's date is always passed in, so every function here is a plain test. No
 * number of days, months or limit is written here: each comes in from settings or from a template.
 */

const DAY = 86_400_000;
const parse = (date: string) => Date.parse(`${date}T00:00:00Z`);
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export const addDays = (date: string, days: number): string => iso(parse(date) + days * DAY);
export const daysBetween = (from: string, to: string): number =>
  Math.round((parse(to) - parse(from)) / DAY);

const lastDayOfMonth = (year: number, month: number) =>
  new Date(Date.UTC(year, month, 0)).getUTCDate();

/** `date` plus whole months; a day that the month does not have (31st, 29 February) falls on its last day. */
export function addMonthsClamped(date: string, months: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const total = y * 12 + (m - 1) + months;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  const day = Math.min(d, lastDayOfMonth(year, month));
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export const isLastDayOfMonth = (date: string): boolean => {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return d === lastDayOfMonth(y, m);
};

// --------------------------------------------------------------------------------------- tasks

export const TASK_STATES = ['open', 'done', 'not_needed', 'cancelled'] as const;
export type TaskState = (typeof TASK_STATES)[number];
export type TaskAction = 'done' | 'not_needed' | 'cancel';

/** Only an open task moves: it is done, found not needed (with a reason) or cancelled with its joining. */
export function nextTaskState(from: TaskState, action: TaskAction): TaskState | null {
  if (from !== 'open') return null;
  return action === 'done' ? 'done' : action === 'not_needed' ? 'not_needed' : 'cancelled';
}

/** The date a task is due: the joining date moved by the template's offset (negative is before joining). */
export const taskDueDate = (joiningDate: string, offsetDays: number): string =>
  addDays(joiningDate, offsetDays);

export interface TaskLike {
  status: TaskState;
  dueDate: string;
  blocksConversion: boolean;
}

export const isTaskOverdue = (task: Pick<TaskLike, 'status' | 'dueDate'>, today: string): boolean =>
  task.status === 'open' && task.dueDate < today;

export const blockingTasksOpen = (tasks: readonly TaskLike[]): number =>
  tasks.filter((t) => t.status === 'open' && t.blocksConversion).length;

/** Done and not-needed tasks count as finished; cancelled ones do not count at all. */
export function taskProgress(tasks: readonly TaskLike[]): { done: number; total: number } {
  const counted = tasks.filter((t) => t.status !== 'cancelled');
  return { done: counted.filter((t) => t.status !== 'open').length, total: counted.length };
}

// ------------------------------------------------------------------------------------ policies

export type PolicyTiming = 'before_joining' | 'after_joining';

/** Before joining: signed by the joining date. After joining: within the template's days after it. */
export function policyDueDate(
  timing: PolicyTiming,
  dueDaysAfterJoining: number | null,
  joiningDate: string,
): string {
  return timing === 'after_joining' ? addDays(joiningDate, dueDaysAfterJoining ?? 0) : joiningDate;
}

// ---------------------------------------------------------------------------------- conversion

export interface ConversionInput {
  /** The onboarding case is verified (documents promised for later count as in). */
  caseVerified: boolean;
  joiningStatus: 'preparing' | 'joined' | 'did_not_join';
  blockingTasksOpen: number;
  /** Policies marked "before joining" that apply and are not signed yet. */
  beforeJoiningPoliciesUnsigned: number;
  seatVacant: boolean;
  joiningDate: string;
  today: string;
  report: { recorded: boolean; signed: boolean; confirmed: boolean };
  conversionPending: boolean;
}

export const BLOCKERS = [
  'already_converted',
  'did_not_join',
  'conversion_pending',
  'case_not_verified',
  'blocking_tasks_open',
  'policies_unsigned',
  'seat_not_vacant',
  'joining_in_future',
  'report_missing',
  'report_unsigned',
  'report_unconfirmed',
] as const;
export type Blocker = (typeof BLOCKERS)[number];

export interface BlockerLine {
  code: Blocker;
  count?: number;
}

/** What stands in the way of converting, in the order a person would clear it. Empty: ready. */
export function conversionBlockers(input: ConversionInput): BlockerLine[] {
  const out: BlockerLine[] = [];
  if (input.joiningStatus === 'joined') return [{ code: 'already_converted' }];
  if (input.joiningStatus === 'did_not_join') return [{ code: 'did_not_join' }];
  if (input.conversionPending) out.push({ code: 'conversion_pending' });
  if (!input.caseVerified) out.push({ code: 'case_not_verified' });
  if (input.blockingTasksOpen > 0)
    out.push({ code: 'blocking_tasks_open', count: input.blockingTasksOpen });
  if (input.beforeJoiningPoliciesUnsigned > 0)
    out.push({ code: 'policies_unsigned', count: input.beforeJoiningPoliciesUnsigned });
  if (!input.seatVacant) out.push({ code: 'seat_not_vacant' });
  if (!input.report.recorded) out.push({ code: 'report_missing' });
  else {
    if (!input.report.signed) out.push({ code: 'report_unsigned' });
    if (!input.report.confirmed) out.push({ code: 'report_unconfirmed' });
  }
  if (input.joiningDate > input.today) out.push({ code: 'joining_in_future' });
  return out;
}

// ------------------------------------------------------------------------------------ probation

/** The last day of a probation of `months` months that starts on `startDate`. */
export const probationEndFor = (startDate: string, months: number): string =>
  addDays(addMonthsClamped(startDate, months), -1);

/**
 * The end of a probation pushed out by `months`. An end that falls on the last day of a month stays
 * on the last day of the month it lands in (30 June plus three months is 30 September; 28 February
 * plus one month is 31 March, not 28 March); any other end keeps its day of the month.
 */
export function extendedEnd(currentEnd: string, months: number): string {
  const later = addMonthsClamped(currentEnd, months);
  if (!isLastDayOfMonth(currentEnd)) return later;
  const [y, m] = later.split('-').map(Number) as [number, number];
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(lastDayOfMonth(y, m)).padStart(2, '0')}`;
}

export interface ExtensionCheck {
  ok: boolean;
  newEnd: string;
  /** The latest end a probation that started on `startDate` may have: the limit of the settings. */
  latestEnd: string;
}

/** Whether a probation that began on `startDate` and ends on `currentEnd` may be extended by `months`. */
export function checkExtension(
  startDate: string,
  currentEnd: string,
  months: number,
  maxTotalMonths: number,
): ExtensionCheck {
  const newEnd = extendedEnd(currentEnd, months);
  const latestEnd = probationEndFor(startDate, maxTotalMonths);
  return { ok: Number.isInteger(months) && months > 0 && newEnd <= latestEnd, newEnd, latestEnd };
}

export const PROBATION_STATES = [
  'on_track',
  'ending_soon',
  'due',
  'overdue',
  'confirmed',
  'not_confirmed',
] as const;
export type ProbationState = (typeof PROBATION_STATES)[number];

/**
 * Where a probation stands today. Confirmed once the employment has a confirmation date; "ending
 * soon" within the settings' window before the end; "due" on the last day; "overdue" after it with
 * no decision.
 */
export function probationState(input: {
  endDate: string;
  today: string;
  dueSoonDays: number;
  confirmed: boolean;
  notConfirmed?: boolean;
}): ProbationState {
  if (input.confirmed) return 'confirmed';
  if (input.notConfirmed) return 'not_confirmed';
  const left = daysBetween(input.today, input.endDate);
  if (left < 0) return 'overdue';
  if (left === 0) return 'due';
  return left <= input.dueSoonDays ? 'ending_soon' : 'on_track';
}

/** The probation reminder lead that is due: the tightest lead already reached (see `reminderLead`). */
export function reminderLead(
  dueDate: string,
  today: string,
  leadDays: readonly number[],
): number | null {
  const left = daysBetween(today, dueDate);
  const reached = leadDays.filter((lead) => left <= lead);
  return reached.length === 0 ? null : Math.min(...reached);
}

// ------------------------------------------------------------------------------------- welcome

export interface PlanLike {
  id: string;
  departmentId: string | null;
  locationKind: string | null;
  sortOrder: number;
}

/**
 * The plan that fits best: one for the joiner's department and kind of place, then department only,
 * then kind of place only, then a general one with neither. Null when there is none.
 */
export function pickPlan<T extends PlanLike>(
  plans: readonly T[],
  where: { departmentId: string | null; locationKind: string | null },
): T | null {
  const score = (p: T): number | null => {
    if (p.departmentId && p.departmentId !== where.departmentId) return null;
    if (p.locationKind && p.locationKind !== where.locationKind) return null;
    return (p.departmentId ? 2 : 0) + (p.locationKind ? 1 : 0);
  };
  let best: { plan: T; score: number } | null = null;
  for (const plan of [...plans].sort((a, b) => a.sortOrder - b.sortOrder)) {
    const s = score(plan);
    if (s !== null && (!best || s > best.score)) best = { plan, score: s };
  }
  return best?.plan ?? null;
}

/** The staff-side welcome page shows for a number of days (a setting) after the joining date. */
export const welcomeIsOpen = (joiningDate: string, today: string, daysAfter: number): boolean =>
  today <= addDays(joiningDate, daysAfter);

/** `HH:MM` on a 24-hour clock. */
export const isClockTime = (value: string): boolean => /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

// ----------------------------------------------------------------------------------------- time

/** Minutes the zone is ahead of UTC at the given instant (Asia/Kolkata: 330). */
function zoneOffsetMinutes(at: number, zone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(at));
  const n = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  const asUtc = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'));
  return Math.round((asUtc - Math.floor(at / 1000) * 1000) / 60_000);
}

/** The instant of a wall-clock date and time in a time zone (the organisation's own). */
export function instantInZone(date: string, time: string, zone: string): Date {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const [hh, mm] = time.split(':').map(Number) as [number, number];
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const first = guess - zoneOffsetMinutes(guess, zone) * 60_000;
  // Once more: the offset at the first answer may differ from the offset at the guess (daylight saving).
  return new Date(guess - zoneOffsetMinutes(first, zone) * 60_000);
}

/**
 * A "did not join" can be undone the day it was recorded or on the company's next working day
 * (and on the days off between them).
 */
export function withinUndoWindow(
  markedOn: string,
  today: string,
  isOff: (date: string) => boolean,
): boolean {
  let next = addDays(markedOn, 1);
  for (let i = 0; i < 30 && isOff(next); i += 1) next = addDays(next, 1);
  return today <= next;
}
