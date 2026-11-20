import { ScopedSession, getFieldCipher, systemActor } from '@solarhr/core';
import { loadRuleBook } from '@solarhr/module-rules';
import { evaluateLookup, type Resolution, type RuleBook } from '@solarhr/rules';
import { attendancePolicyPack } from './packs';
import type { DayPolicy, StatutoryLimits } from './engine';
import {
  COUNTRY,
  HOLIDAY_WORK_OUTCOMES,
  LOCATION_MODES,
  POLICY_PACK,
  SELFIE_MODES,
  type HolidayWorkOutcome,
  type LocationMode,
  type SelfieMode,
} from './constants';

/*
 * Reading the attendance policy. Every number comes from the rule versions in force on the date
 * asked for (the rules studio is the only place they are edited). The functions here are pure over
 * a `RuleBook`; `policyBook` loads the organisation's book. Policy is not personal data, so the
 * module reads the book as the system, after its own permission checks.
 */

export function policyBook(s: ScopedSession): Promise<RuleBook> {
  const system = new ScopedSession(s.tx, systemActor(s.actor.orgId), getFieldCipher());
  return loadRuleBook(system);
}

export interface CapturePolicy {
  selfie: SelfieMode;
  selfieRetentionDays: number;
  locationCheck: LocationMode;
  locationMaxAccuracyM: number;
  wfhPunch: boolean;
  onDutyPunch: boolean;
  versionIds: readonly string[];
}

export interface HolidayWorkPolicy {
  outcome: HolidayWorkOutcome;
  minMinutes: number;
  versionIds: readonly string[];
}

export interface GradePolicy {
  day: DayPolicy;
  capture: CapturePolicy;
  holidayWork: HolidayWorkPolicy;
  regularisationWindowDays: number;
}

/** What a punch is captured with when no policy version applies: nothing extra, nothing refused. */
export const NO_CAPTURE: CapturePolicy = {
  selfie: 'off',
  selfieRetentionDays: 0,
  locationCheck: 'off',
  locationMaxAccuracyM: 0,
  wfhPunch: true,
  onDutyPunch: true,
  versionIds: [],
};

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

function oneOf<T extends string>(value: string, allowed: readonly T[], fallback: T): T {
  return (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

/**
 * The attendance policy of a grade on a date, or null when no version of the pack is in force or
 * it has no value for the grade (and no default). A day with no policy is not computed.
 */
export function readGradePolicy(
  book: RuleBook,
  gradeCode: string | null,
  date: string,
): GradePolicy | null {
  try {
    const resolution = book.resolve(POLICY_PACK, { date, scope: { country: COUNTRY } });
    // A missing grade reads the `default` row.
    const r = new Reader(resolution, gradeCode ?? '');
    const versionIds = [resolution.versionId];
    return {
      day: {
        graceMinutes: r.number('grace_minutes'),
        earlyLeaveGraceMinutes: r.number('early_leave_grace_minutes'),
        halfDayMinMinutes: r.number('half_day_min_minutes'),
        fullDayMinMinutes: r.number('full_day_min_minutes'),
        lateHalfDayAfterMinutes: r.number('late_half_day_after_minutes'),
        earlyHalfDayBeforeMinutes: r.number('early_half_day_before_minutes'),
        autoCheckoutEnabled: r.bool('auto_checkout'),
        autoCheckoutDelayMinutes: r.number('auto_checkout_delay_minutes'),
        versionIds,
      },
      capture: {
        selfie: oneOf(r.text('selfie'), SELFIE_MODES, 'off'),
        selfieRetentionDays: r.number('selfie_retention_days'),
        locationCheck: oneOf(r.text('location_check'), LOCATION_MODES, 'off'),
        locationMaxAccuracyM: r.number('location_max_accuracy_m'),
        wfhPunch: r.bool('wfh_punch'),
        onDutyPunch: r.bool('on_duty_punch'),
        versionIds,
      },
      holidayWork: {
        outcome: oneOf(r.text('holiday_work_outcome'), HOLIDAY_WORK_OUTCOMES, 'none'),
        minMinutes: r.number('holiday_work_min_minutes'),
        versionIds,
      },
      regularisationWindowDays: r.number('regularisation_window_days'),
    };
  } catch {
    return null;
  }
}

/**
 * Statutory working-hour limits in force on a date for a state, as minutes, for flags only.
 * Null when the working hours pack has nothing for the state (the day is then not flagged).
 */
export function readStatutoryLimits(
  book: RuleBook,
  date: string,
  stateCode: string | null,
): StatutoryLimits | null {
  try {
    const resolution = book.resolve('working_hours', {
      date,
      scope: { country: COUNTRY, ...(stateCode ? { state: stateCode } : {}) },
    });
    const minutes = (field: string) => {
      const value = resolution.count(field);
      return Number((value.n * 60n) / value.d);
    };
    return {
      dailyMinutes: minutes('daily_hours'),
      spreadOverMinutes: minutes('spread_over_hours'),
      versionIds: resolution.versionIds,
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// The whole matrix, for the settings screen

export interface PolicyMatrix {
  versionId: string;
  effectiveFrom: string;
  source: string;
  verified: boolean;
  grades: string[];
  fields: {
    name: string;
    label: string;
    result: string;
    values: Record<string, string>;
    fallback: string | null;
  }[];
}

/** The policy version in force on a date as a table (field by grade); null when none applies. */
export function readPolicyMatrix(
  book: RuleBook,
  date: string,
  gradeCodes: readonly string[],
): PolicyMatrix | null {
  try {
    const resolution = book.resolve(POLICY_PACK, { date, scope: { country: COUNTRY } });
    const fields = attendancePolicyPack.fields.map((field) => {
      const table = resolution.lookup(field.name);
      const values: Record<string, string> = {};
      for (const grade of gradeCodes) {
        values[grade] =
          table.rows.find((row) => row.keys[0] === grade)?.value ?? table.default ?? '';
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
      fields,
    };
  } catch {
    return null;
  }
}
