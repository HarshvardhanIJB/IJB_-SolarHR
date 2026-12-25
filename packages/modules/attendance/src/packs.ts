import type { PackDefinition } from '@solarhr/rules';
import { GRADE_DIMENSION, LATE_PACK, LOCATION_DIMENSION, POLICY_PACK } from './constants';

/*
 * The company attendance policy as a rule pack. Every field is a lookup keyed by grade, so the
 * whole matrix is one table in the rules studio (download, edit, upload as a draft, approve). A
 * `default` row answers for any grade without its own row. No value lives in code: invented demo
 * versions are seeded by `seed-packs.ts`; the company enters its own.
 */

const byGrade = [GRADE_DIMENSION];

const count = (name: string, label: string) => ({
  name,
  kind: 'lookup' as const,
  dimensions: byGrade,
  result: 'count' as const,
  label,
});
const flag = (name: string, label: string) => ({
  name,
  kind: 'lookup' as const,
  dimensions: byGrade,
  result: 'boolean' as const,
  label,
});
const choice = (name: string, label: string) => ({
  name,
  kind: 'lookup' as const,
  dimensions: byGrade,
  result: 'text' as const,
  label,
});

export const attendancePolicyPack: PackDefinition = {
  key: POLICY_PACK,
  label: 'Attendance policy by grade',
  description:
    'Grace, late arrival, early leaving, half-day and full-day minimums, automatic check-out, how punches are captured (selfie, location), and what working a holiday or weekly off earns. Minutes unless stated. Statutory working-hour limits are in the working hours pack.',
  regimeAware: false,
  fields: [
    count('grace_minutes', 'Grace after the shift start before arrival counts as late (minutes)'),
    count(
      'early_leave_grace_minutes',
      'Grace before the shift end before leaving counts as early (minutes)',
    ),
    count('half_day_min_minutes', 'Worked time that makes at least a half day (minutes)'),
    count('full_day_min_minutes', 'Worked time that makes a full day (minutes)'),
    count(
      'late_half_day_after_minutes',
      'Arrival this late counts as a half day (minutes; 0 = off)',
    ),
    count(
      'early_half_day_before_minutes',
      'Leaving this early counts as a half day (minutes; 0 = off)',
    ),
    flag('auto_checkout', 'Check people out automatically when they forget'),
    count(
      'auto_checkout_delay_minutes',
      'Wait this long after the shift end before the automatic check-out (minutes)',
    ),
    choice('selfie', 'Selfie at punch: off, optional or required'),
    count('selfie_retention_days', 'Days a punch selfie is kept'),
    choice('location_check', 'Location check at punch: off, flag or refuse'),
    count(
      'location_max_accuracy_m',
      'Position accuracy worse than this counts as unavailable (metres)',
    ),
    flag('wfh_punch', 'May punch as work from home'),
    flag('on_duty_punch', 'May punch as on duty'),
    choice(
      'holiday_work_outcome',
      'Working a holiday or weekly off earns: comp_off, extra_pay or none',
    ),
    count(
      'holiday_work_min_minutes',
      'Worked time on a holiday or weekly off that raises a claim (minutes)',
    ),
    count('regularisation_window_days', 'How many days back a correction may be asked for'),
  ],
};

const byGradeAndLocation = [GRADE_DIMENSION, LOCATION_DIMENSION];
const scoped = (name: string, result: 'count' | 'boolean' | 'text', label: string) => ({
  name,
  kind: 'lookup' as const,
  dimensions: byGradeAndLocation,
  result,
  label,
});

/*
 * A pack of its own: a stored pack's shape never changes, so the rules added after the first
 * attendance policy live here. Keys are grade and location code; `*` means any.
 */
export const lateArrivalPack: PackDefinition = {
  key: LATE_PACK,
  label: 'Late arrivals and correction window by grade and location',
  description:
    'How many late arrivals a month are allowed, what each further group of them costs and from which leave, and how the correction window is counted. Keys are grade and location code; * means any.',
  regimeAware: false,
  fields: [
    scoped(
      'late_grace_minutes',
      'count',
      'Grace for this grade and location, where it differs from the attendance policy (minutes)',
    ),
    scoped('late_allowance_per_month', 'count', 'Times a month the grace may be used'),
    scoped(
      'late_arrivals_per_deduction',
      'count',
      'Every this many late arrivals cost part of a day (0 = off)',
    ),
    scoped('late_deduction_days', 'count', 'What each such group costs (days, for example 0.5)'),
    scoped(
      'late_counting',
      'text',
      'Which arrivals are counted: after_allowance (the allowed ones are free) or all_once_exceeded (all of the month, once the allowance is passed)',
    ),
    scoped('late_month', 'text', 'What a month is: calendar or cycle (the attendance cycle)'),
    scoped('late_leave_type', 'text', 'Leave type code taken first; none = loss of pay'),
    scoped('late_include_early_exit', 'boolean', 'Count early departures nothing approves too'),
    scoped(
      'correction_window_unit',
      'text',
      'The correction window counts calendar or working days',
    ),
    scoped(
      'correction_until_cutoff',
      'boolean',
      'No correction after the attendance period’s cut-off date',
    ),
  ],
};

export const ATTENDANCE_PACKS: readonly PackDefinition[] = [attendancePolicyPack, lateArrivalPack];

/** Field names, for the reader and the seed. */
export const POLICY_FIELDS = attendancePolicyPack.fields.map((f) => f.name);
