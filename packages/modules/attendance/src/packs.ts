import type { PackDefinition } from '@solarhr/rules';
import { GRADE_DIMENSION, POLICY_PACK } from './constants';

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

export const ATTENDANCE_PACKS: readonly PackDefinition[] = [attendancePolicyPack];

/** Field names, for the reader and the seed. */
export const POLICY_FIELDS = attendancePolicyPack.fields.map((f) => f.name);
