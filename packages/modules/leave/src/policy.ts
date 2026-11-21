import { ScopedSession, getFieldCipher, systemActor } from '@solarhr/core';
import { loadRuleBook } from '@solarhr/module-rules';
import {
  compileFormula,
  evaluateFormula,
  evaluateLookup,
  type Resolution,
  type RuleBook,
} from '@solarhr/rules';
import {
  FREQUENCIES,
  PRORATIONS,
  ROUNDINGS,
  type Frequency,
  type PolicySegment,
  type Proration,
  type Rounding,
} from './pure';
import { leavePolicyPack } from './packs';
import { COUNTRY, POLICY_PACK } from './constants';

/*
 * Reading the leave policy. Every number comes from the rule versions in force on the date asked
 * for (the rules studio is the only place they are edited). The functions here are pure over a
 * `RuleBook`; `policyBook` loads the organisation's book. Policy is not personal data, so the module
 * reads the book as the system, after its own permission checks.
 */

export function policyBook(s: ScopedSession): Promise<RuleBook> {
  const system = new ScopedSession(s.tx, systemActor(s.actor.orgId), getFieldCipher());
  return loadRuleBook(system);
}

export interface LeavePolicy {
  eligible: boolean;
  annualMilli: number;
  frequency: Frequency;
  proration: Proration;
  minServiceDays: number;
  rounding: Rounding;
  capMilli: number;
  balanceCheck: boolean;
  skipWeeklyOffs: boolean;
  skipHolidays: boolean;
  maxConsecutiveMilli: number;
  backdateDays: number;
  compOffValidityDays: number;
  compOffNoticeDays: number;
  versionIds: string[];
}

class Reader {
  constructor(
    private readonly resolution: Resolution,
    private readonly keys: string[],
  ) {}
  private raw(field: string) {
    return evaluateLookup(this.resolution.lookup(field), this.keys);
  }
  /** A count as thousandths (exact for up to three decimals). */
  milli(field: string): number {
    const v = this.raw(field);
    if (v.t !== 'number') throw new TypeError(`${field} is not a number`);
    return Number((v.v.n * 1000n) / v.v.d);
  }
  whole(field: string): number {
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

function oneOf<T extends string>(value: string, allowed: readonly T[], fallback: T): T {
  return (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

/**
 * The leave policy of a grade and leave type on a date, or null when no version of the pack is in
 * force or it has no value (and no default) for them. A type with no policy cannot be applied for.
 */
export function readLeavePolicy(
  book: RuleBook,
  input: { gradeCode: string | null; typeCode: string; date: string },
): LeavePolicy | null {
  try {
    const resolution = book.resolve(POLICY_PACK, {
      date: input.date,
      scope: { country: COUNTRY },
    });
    const r = new Reader(resolution, [input.gradeCode ?? '', input.typeCode]);
    return {
      eligible: r.bool('eligible'),
      annualMilli: r.milli('annual_days'),
      frequency: oneOf(r.text('accrual_frequency'), FREQUENCIES, 'monthly'),
      proration: oneOf(r.text('proration'), PRORATIONS, 'daily'),
      minServiceDays: r.whole('min_service_days'),
      rounding: oneOf(r.text('rounding'), ROUNDINGS, 'none'),
      capMilli: r.milli('balance_cap_days'),
      balanceCheck: r.bool('balance_check'),
      skipWeeklyOffs: r.bool('skip_weekly_offs'),
      skipHolidays: r.bool('skip_holidays'),
      maxConsecutiveMilli: r.milli('max_consecutive_days'),
      backdateDays: r.whole('backdate_days'),
      compOffValidityDays: r.whole('comp_off_validity_days'),
      compOffNoticeDays: r.whole('comp_off_notice_days'),
      versionIds: [resolution.versionId],
    };
  } catch {
    return null;
  }
}

/**
 * The accrual policy of a person over a period as segments: one per run of days under the same rule
 * version and grade, so a rule change or a grade change inside the period is two segments. `gradeAt`
 * gives the grade code on a date (null before the person's first seat).
 */
export function accrualSegments(
  book: RuleBook,
  input: {
    typeCode: string;
    accrues: boolean;
    from: string;
    to: string;
    gradeAt: (date: string) => string | null;
    addDays: (date: string, days: number) => string;
  },
): PolicySegment[] {
  const segments: PolicySegment[] = [];
  for (let date = input.from; date <= input.to; date = input.addDays(date, 1)) {
    const policy = readLeavePolicy(book, {
      gradeCode: input.gradeAt(date),
      typeCode: input.typeCode,
      date,
    });
    if (!policy) continue;
    const next: PolicySegment = {
      from: date,
      to: date,
      eligible: input.accrues && policy.eligible,
      annualMilli: policy.annualMilli,
      minServiceDays: policy.minServiceDays,
      proration: policy.proration,
      rounding: policy.rounding,
      capMilli: policy.capMilli,
      versionIds: policy.versionIds,
    };
    const last = segments[segments.length - 1];
    const same =
      last &&
      input.addDays(last.to, 1) === date &&
      last.eligible === next.eligible &&
      last.annualMilli === next.annualMilli &&
      last.minServiceDays === next.minServiceDays &&
      last.proration === next.proration &&
      last.rounding === next.rounding &&
      last.capMilli === next.capMilli &&
      last.versionIds.join() === next.versionIds.join();
    if (last && same) last.to = date;
    else segments.push(next);
  }
  return segments;
}

// ---------------------------------------------------------------------------------------------
// The whole matrix, for the policy screen, and the comparison with the statutory minimum

export interface PolicyMatrix {
  versionId: string;
  effectiveFrom: string;
  source: string;
  verified: boolean;
  grades: string[];
  types: string[];
  fields: {
    name: string;
    label: string;
    result: string;
    /** grade code -> leave type code -> value */
    values: Record<string, Record<string, string>>;
    fallback: string | null;
  }[];
}

export function readPolicyMatrix(
  book: RuleBook,
  date: string,
  gradeCodes: readonly string[],
  typeCodes: readonly string[],
): PolicyMatrix | null {
  try {
    const resolution = book.resolve(POLICY_PACK, { date, scope: { country: COUNTRY } });
    const fields = leavePolicyPack.fields.map((field) => {
      const table = resolution.lookup(field.name);
      const values: Record<string, Record<string, string>> = {};
      for (const grade of gradeCodes) {
        values[grade] = {};
        for (const type of typeCodes) {
          values[grade]![type] =
            table.rows.find((row) => row.keys[0] === grade && row.keys[1] === type)?.value ??
            table.default ??
            '';
        }
      }
      return {
        name: field.name,
        label: ('label' in field && field.label) || field.name,
        result: table.result,
        values,
        fallback: table.default ?? null,
      };
    });
    return {
      versionId: resolution.versionId,
      effectiveFrom: resolution.version.effectiveFrom,
      source: resolution.version.source ?? '',
      verified: resolution.version.verified,
      grades: [...gradeCodes],
      types: [...typeCodes],
      fields,
    };
  } catch {
    return null;
  }
}

export interface StatutoryShortfall {
  gradeCode: string;
  typeCode: string;
  category: 'earned' | 'casual' | 'sick';
  policyMilli: number;
  statutoryMilli: number;
  statutoryVersionId: string;
}

/**
 * Where the company policy grants less per year than the statutory minimum (casual, sick and earned
 * leave). The statutory values are read, never copied; the comparison is advisory. Earned leave is
 * judged for a full year of service with every day of the year worked.
 */
export function statutoryShortfalls(
  book: RuleBook,
  input: {
    date: string;
    stateCode: string | null;
    grades: readonly string[];
    types: readonly { code: string; category: string }[];
  },
): StatutoryShortfall[] {
  const out: StatutoryShortfall[] = [];
  let statutory: Resolution;
  try {
    statutory = book.resolve('leave_statutory', {
      date: input.date,
      scope: { country: COUNTRY, ...(input.stateCode ? { state: input.stateCode } : {}) },
    });
  } catch {
    return out;
  }
  const minimum = (category: 'earned' | 'casual' | 'sick'): number | null => {
    try {
      if (category === 'casual' || category === 'sick') {
        const value = statutory.count(
          category === 'casual' ? 'casual_leave_days' : 'sick_leave_days',
        );
        return Number((value.n * 1000n) / value.d);
      }
      const spec = statutory.formula('annual_earned_leave');
      const year = Number(input.date.slice(0, 4));
      const daysInYear = (Date.UTC(year + 1, 0, 1) - Date.UTC(year, 0, 1)) / 86_400_000;
      const env = book.formulaEnv([
        { name: 'days_worked', type: 'number' },
        { name: 'months_of_service', type: 'number' },
      ]);
      const compiled = compileFormula(spec.source, env, { result: 'number' });
      const result = evaluateFormula(compiled, {
        date: input.date,
        variables: { days_worked: daysInYear, months_of_service: 12 },
        rules: book.session().rules({
          date: input.date,
          scope: { country: COUNTRY, ...(input.stateCode ? { state: input.stateCode } : {}) },
        }),
      });
      const v = result.value as { t?: string; v?: { n: bigint; d: bigint } };
      if (v.t !== 'number' || !v.v) return null;
      return Number((v.v.n * 1000n) / v.v.d);
    } catch {
      return null;
    }
  };
  for (const type of input.types) {
    if (type.category !== 'earned' && type.category !== 'casual' && type.category !== 'sick')
      continue;
    const statutoryMilli = minimum(type.category);
    if (statutoryMilli === null || statutoryMilli <= 0) continue;
    for (const gradeCode of input.grades) {
      const policy = readLeavePolicy(book, { gradeCode, typeCode: type.code, date: input.date });
      if (!policy || !policy.eligible) continue;
      if (policy.annualMilli < statutoryMilli) {
        out.push({
          gradeCode,
          typeCode: type.code,
          category: type.category,
          policyMilli: policy.annualMilli,
          statutoryMilli,
          statutoryVersionId: statutory.versionId,
        });
      }
    }
  }
  return out;
}
