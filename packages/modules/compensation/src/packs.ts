import type { PackDefinition } from '@solarhr/rules';
import {
  ALLOWANCE_KEYS,
  GRADE_ALLOWANCES_PACK,
  GRADE_POLICY_PACK,
  PER_DAY_ALLOWANCES,
  SALARY_BAND_PACK,
} from './constants';

/*
 * Company-policy rule packs defined by this module. They are ordinary rule packs: versions are
 * edited as drafts in the rules studio, approved there, and every field is a lookup keyed by
 * grade, so a whole matrix can be downloaded, edited and uploaded as one table. No value lives in
 * code: the numbers are rule versions in the database (invented demo versions are seeded by
 * `seed.ts`; the company enters its own).
 */

export const COUNTRY = 'IN';
/** Lookup dimension holding the grade code (a `grades.code`). */
export const GRADE_DIMENSION = 'grade';
export const CITY_TIER_DIMENSION = 'city_tier';

export {
  ALLOWANCE_KEYS,
  GRADE_ALLOWANCES_PACK,
  GRADE_POLICY_PACK,
  PER_DAY_ALLOWANCES,
  SALARY_BAND_PACK,
  type AllowanceKey,
} from './constants';

const byGrade = [GRADE_DIMENSION];

export const salaryBandPack: PackDefinition = {
  key: SALARY_BAND_PACK,
  label: 'Salary band per grade',
  description: 'Annual pay band (minimum and maximum) of each grade. Amounts are per year.',
  regimeAware: false,
  fields: [
    {
      name: 'band_min',
      kind: 'lookup',
      dimensions: byGrade,
      result: 'money',
      label: 'Band minimum (per year)',
    },
    {
      name: 'band_max',
      kind: 'lookup',
      dimensions: byGrade,
      result: 'money',
      label: 'Band maximum (per year)',
    },
  ],
};

export const gradeAllowancesPack: PackDefinition = {
  key: GRADE_ALLOWANCES_PACK,
  label: 'Allowances per grade',
  description:
    'Monthly allowance entitlement of each grade. The daily allowance is per day and also depends on the city tier.',
  regimeAware: false,
  fields: [
    ...ALLOWANCE_KEYS.filter((k) => !PER_DAY_ALLOWANCES.includes(k)).map((name) => ({
      name,
      kind: 'lookup' as const,
      dimensions: byGrade,
      result: 'money' as const,
      label: `${name} allowance (per month)`,
    })),
    {
      name: 'daily',
      kind: 'lookup' as const,
      dimensions: [GRADE_DIMENSION, CITY_TIER_DIMENSION],
      result: 'money' as const,
      label: 'Daily allowance (per day, by city tier)',
    },
  ],
};

export const gradePolicyPack: PackDefinition = {
  key: GRADE_POLICY_PACK,
  label: 'Grade policy',
  description: 'Notice period, probation, approval limit and travel class of each grade.',
  regimeAware: false,
  fields: [
    {
      name: 'notice_days',
      kind: 'lookup',
      dimensions: byGrade,
      result: 'count',
      label: 'Notice period (days)',
    },
    {
      name: 'probation_months',
      kind: 'lookup',
      dimensions: byGrade,
      result: 'count',
      label: 'Probation (months)',
    },
    {
      name: 'approval_limit',
      kind: 'lookup',
      dimensions: byGrade,
      result: 'money',
      label: 'Approval limit (per request)',
    },
    {
      name: 'travel_class',
      kind: 'lookup',
      dimensions: byGrade,
      result: 'text',
      label: 'Travel class',
    },
  ],
};

export const COMPENSATION_PACKS: readonly PackDefinition[] = [
  salaryBandPack,
  gradeAllowancesPack,
  gradePolicyPack,
];
