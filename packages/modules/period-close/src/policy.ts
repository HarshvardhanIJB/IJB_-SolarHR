import { ScopedSession, getFieldCipher, systemActor } from '@solarhr/core';
import { loadRuleBook } from '@solarhr/module-rules';
import { evaluateLookup, RulesError, type Resolution, type RuleBook } from '@solarhr/rules';
import { COUNTRY, OVERTIME_PACK } from './constants';
import type { LimitWindowKind, OvertimePolicy, RoundingMode } from './pure';

/*
 * Reading the overtime policy and the statutory limit. Every number comes from the rule versions in
 * force on the date asked for. Policy is not personal data, so the module reads the book as the
 * system, after its own permission checks.
 */

export function policyBook(s: ScopedSession): Promise<RuleBook> {
  const system = new ScopedSession(s.tx, systemActor(s.actor.orgId), getFieldCipher());
  return loadRuleBook(system);
}

class Reader {
  constructor(
    private readonly resolution: Resolution,
    private readonly grade: string,
  ) {}
  private raw(field: string) {
    return evaluateLookup(this.resolution.lookup(field), [this.grade]);
  }
  number(field: string): number {
    const v = this.raw(field);
    if (v.t !== 'number') throw new TypeError(`${field} is not a number`);
    return Number(v.v.n / v.v.d);
  }
  bool(field: string): boolean {
    const v = this.raw(field);
    if (v.t !== 'boolean') throw new TypeError(`${field} is not a yes/no value`);
    return v.v;
  }
  text(field: string): string {
    const v = this.raw(field);
    if (v.t !== 'text') throw new TypeError(`${field} is not text`);
    return v.v;
  }
}

const MODES: readonly RoundingMode[] = ['down', 'nearest', 'up'];

/**
 * The overtime policy of a grade on a date, or null when no version is in force or it has no value
 * for the grade (and no default). With no policy nobody earns overtime.
 */
export function readOvertimePolicy(
  book: RuleBook,
  gradeCode: string | null,
  date: string,
): (OvertimePolicy & { yearStartMonth: number }) | null {
  try {
    const resolution = book.resolve(OVERTIME_PACK, { date, scope: { country: COUNTRY } });
    const r = new Reader(resolution, gradeCode ?? '');
    const mode = r.text('rounding_mode') as RoundingMode;
    const start = resolution.count('year_start_month');
    return {
      eligible: r.bool('eligible'),
      minMinutes: r.number('min_minutes'),
      roundingMinutes: r.number('rounding_minutes'),
      roundingMode: MODES.includes(mode) ? mode : 'down',
      needsApproval: r.bool('needs_approval'),
      yearStartMonth: Math.min(12, Math.max(1, Number(start.n / start.d))),
      versionIds: [resolution.versionId],
    };
  } catch {
    return null;
  }
}

/**
 * What the law gives someone eligible for overtime, read from the `statutory_overtime` pack (and the
 * rest day's window from `worker_protection`). Read only where an eligible person needs it.
 */
export interface StatutoryRules {
  dailyMinutes: number;
  weeklyMinutes: number;
  firstWeekday: number;
  halfHourFromMinutes: number;
  hourAboveMinutes: number;
  multipleHundredths: number;
  dayDivisor: number;
  quarterLimitMinutes: number;
  compHolidaysPerWeek: number;
  restDayFollowingMonths: number;
  versionIds: readonly string[];
}

/**
 * The statutory figures in force on a date, or null where no rule was in force yet. Anything else
 * that goes wrong is thrown: an eligible person is never paid as if there were no rule by mistake.
 */
export function readStatutoryRules(book: RuleBook, date: string): StatutoryRules | null {
  try {
    const scope = { date, scope: { country: COUNTRY } };
    const resolution = book.resolve('statutory_overtime', scope);
    const protection = book.resolve('worker_protection', scope);
    const value = (from: typeof resolution, field: string) => {
      const found = from.count(field);
      return Number(found.n) / Number(found.d);
    };
    const number = (field: string) => value(resolution, field);
    return {
      dailyMinutes: number('daily_hours') * 60,
      weeklyMinutes: number('weekly_hours') * 60,
      firstWeekday: number('week_first_weekday'),
      halfHourFromMinutes: number('rounding_half_from_minutes'),
      hourAboveMinutes: number('rounding_hour_above_minutes'),
      multipleHundredths: number('overtime_multiple') * 100,
      dayDivisor: number('wage_day_divisor'),
      quarterLimitMinutes: number('overtime_quarter_limit_hours') * 60,
      compHolidaysPerWeek: number('compensatory_holidays_per_week'),
      restDayFollowingMonths: value(protection, 'rest_day_following_months'),
      versionIds: [...resolution.versionIds, ...protection.versionIds],
    };
  } catch (error) {
    if (error instanceof RulesError && error.code === 'NO_RULE') return null;
    throw error;
  }
}

export interface OvertimeLimit {
  limitMinutes: number | null;
  window: LimitWindowKind | null;
  versionIds: readonly string[];
}

/**
 * The statutory overtime limit in force on a date for a state, in minutes, and whether it is per
 * quarter or per year. Null when the working hours pack has nothing for the state.
 */
export function readOvertimeLimit(
  book: RuleBook,
  date: string,
  stateCode: string | null,
): OvertimeLimit | null {
  try {
    const resolution = book.resolve('working_hours', {
      date,
      scope: { country: COUNTRY, ...(stateCode ? { state: stateCode } : {}) },
    });
    const window = resolution.text('overtime_limit_period') as LimitWindowKind;
    const hours = resolution.count('overtime_limit_hours');
    const known = window === 'quarter' || window === 'year';
    return {
      limitMinutes: known ? Number((hours.n * 60n) / hours.d) : null,
      window: known || window === 'not_seeded' ? window : null,
      versionIds: resolution.versionIds,
    };
  } catch (error) {
    // Only where no rule is in force: anything else would quietly leave the central figure standing
    // where the state's is lower.
    if (error instanceof RulesError && error.code === 'NO_RULE') return null;
    throw error;
  }
}
