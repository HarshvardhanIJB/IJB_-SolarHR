/**
 * The calculation of one period for one employee, without deductions, recoveries, tax or
 * arrears: earnings and statutory lines under the rule versions that apply to that period (or to
 * a pin). Used for the current period and to recompute earlier periods for arrears.
 */
import type { Pin, Rational, RuleBook } from '@solarhr/rules';
import { ZERO } from '@solarhr/rules';
import { RuleContext } from './context';
import { computeEarnings, type Earnings } from './earnings';
import type { PeriodInput } from './input';
import { PayrollAbort, issue } from './issues';
import type { DraftLine } from './lines';
import type { Facts, Issue } from './output';
import { computeStatutory } from './statutory';
import {
  daysText,
  employmentWindow,
  payableDays,
  salarySegments,
  type Days,
  type Window,
} from './time';

export interface PeriodCalculation {
  readonly ctx: RuleContext;
  readonly window: Window;
  readonly days: Days;
  readonly earnings: Earnings;
  /** Earnings, employer and statutory lines (in that order). */
  readonly lines: DraftLine[];
  readonly facts: Facts;
}

export interface PeriodOptions {
  /** Recompute with exactly these rule versions. */
  readonly pin?: Pin | undefined;
  /** Loss of pay reported later for this period. */
  readonly extraLop?: Rational;
}

export function computePeriod(
  book: RuleBook,
  input: PeriodInput,
  issues: Issue[],
  options: PeriodOptions = {},
): PeriodCalculation {
  let resolver = book;
  if (options.pin) {
    try {
      resolver = book.pinned(options.pin);
    } catch {
      throw new PayrollAbort(
        issue('PIN_VERSION_MISSING', 'blocking', { period: input.period.from }),
      );
    }
  }
  const ctx = new RuleContext(book, resolver, input.scope);
  const window = employmentWindow(input.period, input.employment);
  if (!window) {
    throw new PayrollAbort(
      issue('NOT_EMPLOYED_IN_PERIOD', 'blocking', {
        from: input.period.from,
        to: input.period.to,
        joiningDate: input.employment.joiningDate,
        exitDate: input.employment.exitDate,
      }),
    );
  }
  const segments = salarySegments(input.salary, window);
  const days = payableDays(input, window, options.extraLop ?? ZERO, issues);
  const earnings = computeEarnings(ctx, input, segments, days);
  const statutory = computeStatutory(ctx, input, window, days, earnings, issues);
  for (const line of earnings.lines) {
    line.wageBases = [...(line.category ? (statutory.basesByCategory[line.category] ?? []) : [])];
  }
  const employer = statutory.lines.filter((l) => l.section === 'employer');
  const rest = statutory.lines.filter((l) => l.section !== 'employer');
  return {
    ctx,
    window,
    days,
    earnings,
    lines: [...earnings.lines, ...employer, ...rest],
    facts: {
      ...statutory.facts,
      time: {
        employedFrom: window.from,
        employedTo: window.to,
        employedDays: String(window.days),
        basisDays: daysText(days.basis),
        payableDays: daysText(days.payable),
        lopDays: daysText(days.lop),
      },
    },
  };
}
