/*
 * The code and name a company shows for each situation of a day. The eight statuses stay the day
 * engine's; a situation is what a status means once leave is looked at (comp off, optional holiday,
 * each leave type). Browser-safe and pure.
 */

/**
 * The day statuses that mean the person attended, in full or in part: on site, at home, on duty or
 * half a day. The one definition, for whoever asks whether someone came.
 */
export const ATTENDED_STATUSES: ReadonlySet<string> = new Set([
  'present',
  'work_from_home',
  'on_duty',
  'half_day',
]);

export const isAttended = (status: string): boolean => ATTENDED_STATUSES.has(status);

export const DAY_SITUATIONS = [
  'present',
  'work_from_home',
  'on_duty',
  'half_day',
  'half_day_leave',
  'absent',
  'weekly_off',
  'holiday',
  'optional_holiday',
  'comp_off',
  'leave',
  'leave_unpaid',
] as const;
export type BaseSituation = (typeof DAY_SITUATIONS)[number];

/** A code of its own for one leave type: `leave:<leave type code>`. */
export const LEAVE_TYPE_PREFIX = 'leave:';
export const leaveSituation = (typeCode: string): string => `${LEAVE_TYPE_PREFIX}${typeCode}`;

export interface DayCode {
  situation: string;
  /** What is printed in a day cell. */
  code: string;
  /** What the legend says it means. */
  name: string;
}

const code = (situation: BaseSituation, short: string, name: string): DayCode => ({
  situation,
  code: short,
  name,
});

/** What the code screen starts from: the codes the attendance screens print today. */
export const DEFAULT_DAY_CODES: readonly DayCode[] = [
  code('present', 'P', 'Present'),
  code('work_from_home', 'WF', 'WFH'),
  code('on_duty', 'OD', 'On duty'),
  code('half_day', 'H', 'Half day'),
  code('half_day_leave', 'H', 'Half day'),
  code('absent', 'A', 'Absent'),
  code('weekly_off', 'WO', 'Weekly off'),
  code('holiday', 'HL', 'Holiday'),
  code('optional_holiday', 'HL', 'Holiday'),
  code('comp_off', 'L', 'On leave'),
  code('leave', 'L', 'On leave'),
  code('leave_unpaid', 'L', 'On leave'),
];

export const CODE_MAX = 6;
export const NAME_MAX = 60;

export type DayCodeProblem =
  'missing' | 'duplicate' | 'unknownSituation' | 'badCode' | 'badName' | 'sameCodeTwoNames';

/** Problems with a code set (empty when it can be saved). */
export function validateDayCodes(
  codes: readonly DayCode[],
): { problem: DayCodeProblem; situation: string }[] {
  const out: { problem: DayCodeProblem; situation: string }[] = [];
  const seen = new Set<string>();
  const nameOf = new Map<string, string>();
  for (const c of codes) {
    const known =
      (DAY_SITUATIONS as readonly string[]).includes(c.situation) ||
      (c.situation.startsWith(LEAVE_TYPE_PREFIX) &&
        c.situation.length > LEAVE_TYPE_PREFIX.length &&
        c.situation.length <= 40);
    if (!known) out.push({ problem: 'unknownSituation', situation: c.situation });
    if (seen.has(c.situation)) out.push({ problem: 'duplicate', situation: c.situation });
    seen.add(c.situation);
    const short = c.code.trim();
    const name = c.name.trim();
    if (short.length < 1 || short.length > CODE_MAX)
      out.push({ problem: 'badCode', situation: c.situation });
    if (name.length < 1 || name.length > NAME_MAX)
      out.push({ problem: 'badName', situation: c.situation });
    // One code, one meaning: a legend could not say both.
    const other = nameOf.get(short);
    if (other !== undefined && other !== name)
      out.push({ problem: 'sameCodeTwoNames', situation: c.situation });
    else if (short) nameOf.set(short, name);
  }
  for (const situation of DAY_SITUATIONS)
    if (!seen.has(situation)) out.push({ problem: 'missing', situation });
  return out;
}

/** The legend of a set: each code once, in the set's order. */
export function legendOf(codes: readonly DayCode[]): { code: string; name: string }[] {
  const seen = new Set<string>();
  const out: { code: string; name: string }[] = [];
  for (const c of codes) {
    if (seen.has(c.code)) continue;
    seen.add(c.code);
    out.push({ code: c.code, name: c.name });
  }
  return out;
}

/** Approved leave of one person on one day, as the leave module tells it. */
export interface LeaveDayDetail {
  typeCode: string;
  category: string;
  paid: boolean;
  milliDays: number;
}

/** What the day record says, as far as codes care. */
export interface CodedDay {
  status: string;
  flags: readonly string[];
}

/** The situation a day is in, given the codes a company has and the leave taken on it. */
export function situationOf(
  day: CodedDay,
  leave: readonly LeaveDayDetail[],
  codes: readonly DayCode[],
): string {
  if (day.status === 'weekly_off' || day.status === 'holiday') return day.status;
  if (day.status === 'on_leave') {
    const taken = [...leave].sort((a, b) => a.typeCode.localeCompare(b.typeCode))[0];
    if (!taken) return 'leave';
    const own = leaveSituation(taken.typeCode);
    if (codes.some((c) => c.situation === own)) return own;
    if (taken.category === 'optional_holiday') return 'optional_holiday';
    if (taken.category === 'comp_off') return 'comp_off';
    return taken.paid ? 'leave' : 'leave_unpaid';
  }
  if (day.flags.includes('half_day_leave')) return 'half_day_leave';
  return day.status;
}

/** The company's code for a day; null when the set has nothing for it. */
export function codeForDay(
  codes: readonly DayCode[],
  day: CodedDay,
  leave: readonly LeaveDayDetail[] = [],
): DayCode | null {
  const situation = situationOf(day, leave, codes);
  return codes.find((c) => c.situation === situation) ?? null;
}
