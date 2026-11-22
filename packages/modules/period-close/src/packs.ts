import type { PackDefinition } from '@solarhr/rules';
import { GRADE_DIMENSION, OVERTIME_PACK } from './constants';

/*
 * The company overtime policy as a rule pack. Lookups are keyed by grade (a `default` row answers
 * for any grade without its own row), so the matrix is one table in the rules studio. Nothing is
 * priced here: the statutory `working_hours` pack carries the multiplier and the pay formula, and
 * the payroll engine applies them to the approved hours. The statutory limit per quarter or year
 * is read from `working_hours` to flag a person who goes over; it is never copied.
 */

const byGrade = [GRADE_DIMENSION];

export const overtimePolicyPack: PackDefinition = {
  key: OVERTIME_PACK,
  label: 'Overtime policy by grade',
  description:
    'Who earns overtime, the minimum extra time in a day before it counts, how counted minutes are rounded, and whether the reporting manager has to approve it. Overtime is worked time beyond the expected time on a working day. Pay multiples and statutory limits are in the working hours pack.',
  regimeAware: false,
  fields: [
    {
      name: 'eligible',
      kind: 'lookup',
      dimensions: byGrade,
      result: 'boolean',
      label: 'This grade earns overtime',
    },
    {
      name: 'min_minutes',
      kind: 'lookup',
      dimensions: byGrade,
      result: 'count',
      label: 'Extra time in a day before any of it counts (minutes)',
    },
    {
      name: 'rounding_minutes',
      kind: 'lookup',
      dimensions: byGrade,
      result: 'count',
      label: 'Counted minutes are rounded to a multiple of this (0 = no rounding)',
    },
    {
      name: 'rounding_mode',
      kind: 'lookup',
      dimensions: byGrade,
      result: 'text',
      label: 'Rounding: down, nearest or up',
    },
    {
      name: 'needs_approval',
      kind: 'lookup',
      dimensions: byGrade,
      result: 'boolean',
      label: 'The reporting manager approves overtime before it counts',
    },
    {
      name: 'year_start_month',
      kind: 'count',
      label: 'Month the statutory overtime year starts (1 to 12); quarters follow it',
    },
  ],
};

export const PERIOD_CLOSE_PACKS: readonly PackDefinition[] = [overtimePolicyPack];
