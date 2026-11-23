import type { RuleVersion } from '@solarhr/rules';
import { COUNTRY, POLICY_PACK } from './constants';

/*
 * INVENTED demo policy for the demo organisation: the numbers and formulas belong to no real
 * company; they exist so every screen has data. The company enters its own in the rules studio.
 * Demo versions are seeded approved, unverified, with source "demo", and replaced by new versions,
 * never edited.
 */

export const DEMO_EFFECTIVE_FROM = '2026-04-01';
export const DEMO_SOURCE = 'demo';

export function demoPolicyVersion(): RuleVersion {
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
      proration_method: { kind: 'text', value: 'calendar_days' },
      proration_fixed_days: { kind: 'count', value: '30' },
      prorate: { kind: 'formula', source: 'round_rupee(full_amount * payable_days / basis_days)' },
      apportion: { kind: 'formula', source: 'round_rupee(amount * part_days / total_days)' },
      average_daily_wage: { kind: 'formula', source: 'round_up_rupee(wage / days)' },
      tds_instalment: {
        kind: 'formula',
        source: 'round_up_rupee(remaining_tax / remaining_periods)',
      },
      voluntary_pf: { kind: 'formula', source: 'round_rupee(contribution_wage * vpf_rate / 100)' },
      mid_period_default: { kind: 'text', value: 'apportion_contributions' },
      mid_period_pf: { kind: 'text', value: 'apportion_wages' },
      recovery_priority: { kind: 'text', value: 'loan,advance,penalty,other' },
      tax_one_off_method: { kind: 'text', value: 'tax_in_month' },
      tax_proofs_from_month: { kind: 'count', value: '0' },
      tax_resident: { kind: 'boolean', value: true },
      age_senior: { kind: 'count', value: '60' },
      age_super_senior: { kind: 'count', value: '80' },
      overtime_category: { kind: 'text', value: 'overtime' },
      holiday_work_category: { kind: 'text', value: 'overtime' },
      off_cycle_pt_exempt: { kind: 'boolean', value: true },
      variance_percent: { kind: 'rate', percent: '10' },
      variance_amount: { kind: 'money', paise: '500000' },
    },
  } as RuleVersion;
}
