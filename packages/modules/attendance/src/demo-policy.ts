import type { RuleVersion } from '@solarhr/rules';
import { COUNTRY, POLICY_PACK } from './constants';

/*
 * INVENTED demo policy for the demo organisation: these numbers belong to no real company; they
 * exist so every screen has data. The company enters its own in the rules studio. Demo versions
 * are seeded approved, unverified, with source "demo", and are replaced by new versions, never edited.
 */

export const DEMO_EFFECTIVE_FROM = '2026-04-01';
export const DEMO_SOURCE = 'demo';

/** The demo seniority of a grade code: L1..L9 as 1..9, the top grade 0. */
function level(code: string): number {
  const m = /^L(\d+)$/.exec(code);
  return m ? Number(m[1]) : 0;
}

type Row = { keys: string[]; value: string };

export function demoPolicyVersion(gradeCodes: readonly string[]): RuleVersion {
  const grades = gradeCodes.map((code) => ({ code, n: level(code) }));
  const table = (
    result: 'count' | 'boolean' | 'text',
    f: (n: number) => string,
    defaultValue: string,
  ) => ({
    kind: 'lookup' as const,
    dimensions: ['grade'],
    result,
    rows: grades.map(({ code, n }): Row => ({ keys: [code], value: f(n) })),
    default: defaultValue,
  });
  const site = (n: number) => n >= 7;
  return {
    id: `${POLICY_PACK}:demo:1`,
    packKey: POLICY_PACK,
    effectiveFrom: DEMO_EFFECTIVE_FROM,
    scope: { country: COUNTRY },
    status: 'approved',
    verified: false,
    source: DEMO_SOURCE,
    changeNote: 'Invented demo values.',
    values: {
      grace_minutes: table('count', (n) => (n <= 3 ? '30' : n <= 6 ? '15' : '10'), '10'),
      early_leave_grace_minutes: table('count', () => '10', '10'),
      half_day_min_minutes: table('count', () => '240', '240'),
      full_day_min_minutes: table('count', (n) => (n <= 3 ? '360' : '420'), '420'),
      late_half_day_after_minutes: table('count', () => '120', '120'),
      early_half_day_before_minutes: table('count', () => '120', '120'),
      auto_checkout: table('boolean', () => 'true', 'true'),
      auto_checkout_delay_minutes: table('count', () => '60', '60'),
      selfie: table('text', (n) => (site(n) ? 'optional' : 'off'), 'off'),
      selfie_retention_days: table('count', () => '30', '30'),
      location_check: table('text', (n) => (site(n) ? 'flag' : 'off'), 'off'),
      location_max_accuracy_m: table('count', () => '200', '200'),
      wfh_punch: table('boolean', () => 'true', 'true'),
      on_duty_punch: table('boolean', () => 'true', 'true'),
      holiday_work_outcome: table(
        'text',
        (n) => (n === 0 ? 'none' : site(n) ? 'extra_pay' : 'comp_off'),
        'comp_off',
      ),
      holiday_work_min_minutes: table('count', () => '240', '240'),
      regularisation_window_days: table('count', () => '30', '30'),
    },
  } as RuleVersion;
}
