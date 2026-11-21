import { ScopedSession, getFieldCipher, systemActor } from '@solarhr/core';
import { loadRuleBook } from '@solarhr/module-rules';
import { evaluateLookup, type Resolution, type RuleBook } from '@solarhr/rules';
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
  } catch {
    return null;
  }
}
