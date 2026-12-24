/*
 * Pure benefits arithmetic and rules: nothing here touches a database. Money is bigint paise, dates
 * are `YYYY-MM-DD` text (never through a Date, so no time zone can move one).
 */
import {
  MEMBER_CLASSES,
  type BenefitKind,
  type ExitCoverRule,
  type MemberClass,
  type PartMonth,
  type UnpaidLeaveRule,
} from './constants';

export * from './constants';

// ------------------------------------------------------------------------------------------ dates

const parts = (date: string) => date.split('-').map(Number) as [number, number, number];
const iso = (y: number, m: number, d: number) =>
  `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

export function addDays(date: string, n: number): string {
  const [y, m, d] = parts(date);
  const at = new Date(Date.UTC(y, m - 1, d) + n * 86_400_000);
  return iso(at.getUTCFullYear(), at.getUTCMonth() + 1, at.getUTCDate());
}

export const monthStart = (date: string): string => `${date.slice(0, 7)}-01`;

export function daysInMonth(month: string): number {
  const [y, m] = parts(monthStart(month));
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export const monthEnd = (month: string): string =>
  `${month.slice(0, 7)}-${String(daysInMonth(month)).padStart(2, '0')}`;

export function addMonths(month: string, n: number): string {
  const [y, m] = parts(monthStart(month));
  const index = y * 12 + (m - 1) + n;
  return iso(Math.floor(index / 12), (index % 12) + 1, 1);
}

/** Whole months from the month of `from` to the month of `to` (negative when `to` is earlier). */
export function monthsApart(from: string, to: string): number {
  const [fy, fm] = parts(monthStart(from));
  const [ty, tm] = parts(monthStart(to));
  return (ty - fy) * 12 + (tm - fm);
}

export function daysFrom(from: string, to: string): number {
  const [fy, fm, fd] = parts(from);
  const [ty, tm, td] = parts(to);
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86_400_000);
}

export const later = (a: string, b: string): string => (a >= b ? a : b);
export const earlier = (a: string, b: string): string => (a <= b ? a : b);

export function ageOn(dateOfBirth: string, date: string): number {
  const [by, bm, bd] = parts(dateOfBirth);
  const [y, m, d] = parts(date);
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
}

// ------------------------------------------------------------------------------- who may be covered

const RELATIONS: Record<string, MemberClass> = {
  spouse: 'spouse',
  husband: 'spouse',
  wife: 'spouse',
  child: 'child',
  son: 'child',
  daughter: 'child',
  parent: 'parent',
  father: 'parent',
  mother: 'parent',
};

/** The member class a family-list relation stands for, or null when it is none of them. */
export const classOfRelation = (relation: string): MemberClass | null =>
  RELATIONS[relation.trim().toLowerCase()] ?? null;

export interface CoverRule {
  memberClass: MemberClass;
  minAge: number | null;
  maxAge: number | null;
  maxCount: number | null;
}

export type CoverProblem = 'class' | 'too_young' | 'too_old' | 'count' | 'no_birth_date';

export interface Candidate {
  /** Any key the caller can match the problem back to. */
  key: string;
  memberClass: MemberClass;
  dateOfBirth: string | null;
}

/** What is wrong with a selection of people to cover on `date` (empty when it is fine). */
export function coverProblems(
  selected: readonly Candidate[],
  rules: readonly CoverRule[],
  date: string,
): { key: string; problem: CoverProblem }[] {
  const out: { key: string; problem: CoverProblem }[] = [];
  const count = new Map<MemberClass, number>();
  for (const person of selected) {
    const rule = rules.find((r) => r.memberClass === person.memberClass);
    if (!rule) {
      out.push({ key: person.key, problem: 'class' });
      continue;
    }
    if (rule.minAge !== null || rule.maxAge !== null) {
      if (!person.dateOfBirth) {
        // The employee's own age is HR's record; a missing date does not stop their own cover.
        if (person.memberClass !== 'self') out.push({ key: person.key, problem: 'no_birth_date' });
        continue;
      }
      const age = ageOn(person.dateOfBirth, date);
      if (rule.minAge !== null && age < rule.minAge) {
        out.push({ key: person.key, problem: 'too_young' });
        continue;
      }
      if (rule.maxAge !== null && age > rule.maxAge) {
        out.push({ key: person.key, problem: 'too_old' });
        continue;
      }
    }
    const n = (count.get(person.memberClass) ?? 0) + 1;
    count.set(person.memberClass, n);
    const limit = person.memberClass === 'self' ? 1 : rule.maxCount;
    if (limit !== null && n > limit) out.push({ key: person.key, problem: 'count' });
  }
  return out;
}

export interface Rate {
  gradeId: string | null;
  memberClass: MemberClass;
  sumInsuredPaise: bigint;
  premiumPaise: bigint;
  employeePaise: bigint;
}

/** The rate of a grade for a member class: the grade's own row, else the row for every grade. */
export function rateFor(
  rates: readonly Rate[],
  gradeId: string | null,
  memberClass: MemberClass,
): Rate | null {
  return (
    rates.find(
      (r) => r.memberClass === memberClass && r.gradeId !== null && r.gradeId === gradeId,
    ) ??
    rates.find((r) => r.memberClass === memberClass && r.gradeId === null) ??
    null
  );
}

export interface Quote {
  premiumPaise: bigint;
  employeePaise: bigint;
  lines: { key: string; memberClass: MemberClass; rate: Rate }[];
  /** Selected people whose class has no rate for the grade. */
  unrated: string[];
}

export function quote(
  selected: readonly { key: string; memberClass: MemberClass }[],
  rates: readonly Rate[],
  gradeId: string | null,
): Quote {
  const out: Quote = { premiumPaise: 0n, employeePaise: 0n, lines: [], unrated: [] };
  for (const person of selected) {
    const rate = rateFor(rates, gradeId, person.memberClass);
    if (!rate) {
      out.unrated.push(person.key);
      continue;
    }
    out.premiumPaise += rate.premiumPaise;
    out.employeePaise += rate.employeePaise;
    out.lines.push({ key: person.key, memberClass: person.memberClass, rate });
  }
  return out;
}

export const sortByClass = <T extends { memberClass: MemberClass; fullName: string }>(
  rows: readonly T[],
): T[] =>
  [...rows].sort(
    (a, b) =>
      MEMBER_CLASSES.indexOf(a.memberClass) - MEMBER_CLASSES.indexOf(b.memberClass) ||
      a.fullName.localeCompare(b.fullName),
  );

// ----------------------------------------------------------------------------------------- windows

export interface DateRange {
  from: string;
  to: string;
}

export const inRange = (date: string, range: DateRange): boolean =>
  date >= range.from && date <= range.to;

/** The window on joining: `days` from the joining date, when that date falls in the policy period. */
export function joiningWindow(joinedOn: string, period: DateRange, days: number): DateRange | null {
  return inRange(joinedOn, period) ? { from: joinedOn, to: addDays(joinedOn, days - 1) } : null;
}

/** The window at a renewal: `days` from the start of the policy period. */
export const renewalWindow = (period: DateRange, days: number): DateRange => ({
  from: period.from,
  to: addDays(period.from, days - 1),
});

// ------------------------------------------------------------------------------- the monthly share

/** Every month length (28 to 31 days) divides this, so a part of a month is a whole number. */
const MONTH_UNITS = 377_580n;

/** The days of a calendar month that fall inside the period (none when the month is outside it). */
function daysInPeriod(period: DateRange, month: string): number {
  const from = later(monthStart(month), period.from);
  const to = earlier(monthEnd(month), period.to);
  return from <= to ? daysFrom(from, to) + 1 : 0;
}

/**
 * How much of the yearly share each calendar month of a period carries, by the part-month rule, in
 * MONTH_UNITS: `full_month`, a whole month for every month the period touches; `first_day`, a whole
 * month for every month whose 1st is in the period (the first month, if there is none); `daily`,
 * the part of the month the period covers.
 */
function monthWeights(period: DateRange, partMonth: PartMonth): [string, bigint][] {
  const months: string[] = [];
  const last = monthStart(period.to);
  for (let m = monthStart(period.from); m <= last; m = addMonths(m, 1)) months.push(m);
  if (partMonth === 'daily')
    return months.map((m) => [
      m,
      BigInt(daysInPeriod(period, m)) * (MONTH_UNITS / BigInt(daysInMonth(m))),
    ]);
  const counted = partMonth === 'first_day' ? months.filter((m) => m >= period.from) : [...months];
  const carry = new Set(counted.length > 0 ? counted : months.slice(0, 1));
  return months.map((m) => [m, carry.has(m) ? MONTH_UNITS : 0n]);
}

/**
 * The share of one month of a policy period: the yearly amount spread over the period's months by
 * the part-month rule, rounded so that the months add up to it to the paisa (month `i` takes
 * floor(total·upTo(i)/all) − floor(total·before(i)/all)).
 */
export function monthlyShare(
  totalPaise: bigint,
  period: DateRange,
  month: string,
  partMonth: PartMonth,
): bigint {
  const weights = monthWeights(period, partMonth);
  const all = weights.reduce((sum, [, w]) => sum + w, 0n);
  let before = 0n;
  for (const [m, w] of weights) {
    if (m === monthStart(month))
      return (totalPaise * (before + w)) / all - (totalPaise * before) / all;
    before += w;
  }
  return 0n;
}

/**
 * What a month costs as a rule, for showing "a month": the share of the first month from `from` that
 * the period covers from its 1st to its last day (the month of `from` when there is none).
 */
export function usualShare(
  totalPaise: bigint,
  period: DateRange,
  from: string,
  partMonth: PartMonth,
): bigint {
  const first = later(from, period.from);
  let month = monthStart(first);
  while (month <= period.to) {
    if (daysInPeriod(period, month) === daysInMonth(month))
      return monthlyShare(totalPaise, period, month, partMonth);
    month = addMonths(month, 1);
  }
  return monthlyShare(totalPaise, period, first, partMonth);
}

/** The last day of cover an exit leaves, under the policy's rule. */
export const exitCoverEnd = (employmentEnd: string, rule: ExitCoverRule): string =>
  rule === 'month_end' ? monthEnd(employmentEnd) : employmentEnd;

export interface DeductionTerms {
  annualEmployeePaise: bigint;
  period: DateRange;
  fromDate: string;
  toDate: string | null;
  partMonth: PartMonth;
  unpaidLeave: UnpaidLeaveRule;
  exitCover: ExitCoverRule;
}

/** Days of the month of a person, in thousandths, from the closed attendance period. */
export interface MonthTime {
  daysEmployedMilli: number;
  lopMilli: number;
}

const covered = (
  row: DeductionTerms,
  month: string,
  employmentEnd: string | null,
): DateRange | null => {
  let from = later(row.fromDate, monthStart(month));
  from = later(from, row.period.from);
  let to = earlier(monthEnd(month), row.period.to);
  if (row.toDate !== null) to = earlier(to, row.toDate);
  if (employmentEnd !== null) to = earlier(to, exitCoverEnd(employmentEnd, row.exitCover));
  return from <= to ? { from, to } : null;
};

/**
 * What the employee owes for one month of cover, from all of a policy's deduction rows of one person
 * (a change mid-month closes one row and opens another). `full_month`: the row in force on the last
 * covered day, charged in full; `first_day`: the row that covers the 1st, else nothing; `daily`:
 * each row for its days (a paisa half or more rounds up). Unpaid leave is applied to the result.
 */
export function monthCharge(
  rows: readonly DeductionTerms[],
  month: string,
  employmentEnd: string | null,
  time: MonthTime | null,
): bigint {
  const live = rows
    .map((row) => ({ row, range: covered(row, month, employmentEnd) }))
    .filter((x): x is { row: DeductionTerms; range: DateRange } => x.range !== null)
    .sort((a, b) => (a.range.to < b.range.to ? -1 : a.range.to > b.range.to ? 1 : 0));
  if (live.length === 0) return 0n;
  const last = live[live.length - 1]!;
  const share = (row: DeductionTerms) =>
    monthlyShare(row.annualEmployeePaise, row.period, month, row.partMonth);

  let amount = 0n;
  if (last.row.partMonth === 'full_month') amount = share(last.row);
  else if (last.row.partMonth === 'first_day') {
    // The row in force on the 1st; a period with no 1st in it is charged to whoever it covers.
    const period = last.row.period;
    const noFirst = period.from > monthStart(month) && addMonths(month, 1) > period.to;
    const first = live.find((x) => x.range.from === monthStart(month) || noFirst);
    amount = first ? share(first.row) : 0n;
  } else {
    // Day by day within the days of the month the period covers, each row up to its last day less
    // up to the day before its first, so the parts of a month add up to the month.
    const opens = later(monthStart(month), last.row.period.from);
    const days = BigInt(daysInPeriod(last.row.period, month));
    for (const { row, range } of live) {
      const upTo = (n: number) => (share(row) * BigInt(n) * 2n + days) / (days * 2n);
      amount += upTo(daysFrom(opens, range.to) + 1) - upTo(daysFrom(opens, range.from));
    }
  }

  if (!time || time.daysEmployedMilli <= 0 || time.lopMilli <= 0) return amount;
  const paid = Math.max(0, time.daysEmployedMilli - time.lopMilli);
  if (last.row.unpaidLeave === 'waive_if_unpaid') return paid === 0 ? 0n : amount;
  if (last.row.unpaidLeave === 'pro_rata') {
    const whole = BigInt(time.daysEmployedMilli);
    return (amount * BigInt(paid) * 2n + whole) / (whole * 2n);
  }
  return amount;
}

/**
 * The months payroll has still to bill for one person and policy, up to the pay month: every month of
 * cover not yet billed (a month missed because cover was approved late, or the person was left out
 * of a run, is taken with the next).
 */
export function dueMonths(
  rows: readonly DeductionTerms[],
  payMonth: string,
  billed: ReadonlySet<string>,
): string[] {
  if (rows.length === 0) return [];
  const first = rows.map((r) => later(r.fromDate, r.period.from)).sort()[0]!;
  const period = rows[0]!.period;
  const last = earlier(monthStart(payMonth), monthStart(period.to));
  const out: string[] = [];
  for (let month = monthStart(first); month <= last; month = addMonths(month, 1))
    if (!billed.has(month)) out.push(month);
  return out;
}

// --------------------------------------------------------------------------------- what payroll takes

const CODE_RE = /^deduction\.src\.benefits\.(health|accident|term)$/;

/**
 * The kind of insurance a locked payroll line took, or null for any other line. One line per kind: the
 * code is the same every month, so a ledger is mapped to it once.
 */
export function parsePremiumLine(code: string): BenefitKind | null {
  return (CODE_RE.exec(code)?.[1] as BenefitKind | undefined) ?? null;
}

/**
 * What a locked run's line-up for a person says about ESI: covered when it holds an ESI amount;
 * nothing at all (null) when the person had no wages in it, because no amount is written then
 * whether or not ESI covers them.
 */
export function esiFromRun(
  lines: readonly { code: string; amount: string }[],
  grossPaise: string,
): boolean | null {
  if (lines.some((l) => l.code.startsWith('esi.') && BigInt(l.amount) > 0n)) return true;
  return BigInt(grossPaise) > 0n ? false : null;
}

/** Spreads what a run took over the months it asked for, the earliest first. */
export function allocate<T extends { owed: bigint }>(
  entries: readonly T[],
  taken: bigint,
): { entry: T; taken: bigint }[] {
  let left = taken;
  return entries.map((entry) => {
    const part = left < entry.owed ? left : entry.owed;
    left -= part;
    return { entry, taken: part };
  });
}

// ---------------------------------------------------------------------------- the insurer's lists

export interface MemberCover {
  memberId: string;
  coverFrom: string;
  /** The last day of cover, or null while it goes on. */
  coverTo: string | null;
}

export interface Reported {
  action: 'add' | 'delete';
  effectiveDate: string;
}

export interface EndorsementChange {
  memberId: string;
  action: 'add' | 'delete';
  effectiveDate: string;
}

/**
 * The additions and deletions not yet told to the insurer, from each member's cover as it is now and
 * the last thing reported about them. A member whose cover ended before it began is never reported;
 * an end that moved is reported again; a cover that goes on after a reported end is added again.
 */
export function endorsementChanges(
  members: readonly MemberCover[],
  last: ReadonlyMap<string, Reported>,
): EndorsementChange[] {
  const out: EndorsementChange[] = [];
  for (const m of members) {
    const told = last.get(m.memberId);
    const add = (on: string) =>
      out.push({ memberId: m.memberId, action: 'add', effectiveDate: on });
    const del = (on: string) =>
      out.push({ memberId: m.memberId, action: 'delete', effectiveDate: on });
    const never = m.coverTo !== null && m.coverTo < m.coverFrom;
    if (!told) {
      if (never) continue;
      add(m.coverFrom);
      if (m.coverTo !== null) del(m.coverTo);
    } else if (told.action === 'add') {
      if (m.coverTo !== null) del(m.coverTo);
    } else if (m.coverTo === null) {
      add(addDays(told.effectiveDate, 1));
    } else if (m.coverTo !== told.effectiveDate) {
      del(m.coverTo);
    }
  }
  return out;
}
