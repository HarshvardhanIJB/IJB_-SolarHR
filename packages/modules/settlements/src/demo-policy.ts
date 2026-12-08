import type { RuleVersion } from '@solarhr/rules';
import { COUNTRY, POLICY_PACK } from './constants';

/*
 * INVENTED demo policy for the demo organisation: it belongs to no real company and exists so every
 * screen has data. A company enters its own in the rules studio. Seeded approved, unverified, with
 * source "demo"; replaced by new versions, never edited.
 */

export const DEMO_EFFECTIVE_FROM = '2025-04-01';

export function demoSettlementPolicy(): RuleVersion {
  return {
    id: `${POLICY_PACK}:demo:1`,
    packKey: POLICY_PACK,
    effectiveFrom: DEMO_EFFECTIVE_FROM,
    scope: { country: COUNTRY },
    status: 'approved',
    verified: false,
    source: 'demo',
    changeNote: 'Invented demo values.',
    values: {
      encashable_leave_types: { kind: 'text', value: 'EL' },
      encashment_cap_days: { kind: 'count', value: '45' },
      encashment: { kind: 'formula', source: 'round_rupee(basic_da * days / 30)' },
      notice_pay: { kind: 'formula', source: 'round_rupee(gross * days / month_days)' },
      recover_notice_shortfall: { kind: 'boolean', value: true },
      pay_notice_shortfall: { kind: 'boolean', value: true },
      notice_recovery_type: { kind: 'text', value: 'notice' },
      settlement_bonus: { kind: 'boolean', value: true },
      bonus_rate: { kind: 'rate', percent: '8.33' },
      bonus_year_start_month: { kind: 'count', value: '4' },
      pay_ex_gratia: { kind: 'boolean', value: true },
      ex_gratia: { kind: 'formula', source: 'round_rupee(year_wages * 8.33 / 100)' },
      ex_gratia_monthly_cap: { kind: 'money', paise: '700000' },
      encashment_category: { kind: 'text', value: 'other_allowances' },
      notice_pay_category: { kind: 'text', value: 'other_allowances' },
      gratuity_category: { kind: 'text', value: 'terminal_benefits' },
      ex_gratia_category: { kind: 'text', value: 'other_excluded' },
      gratuity_provision: {
        kind: 'formula',
        source:
          'min(round_rupee(wage * gratuity.days_wages_per_year / gratuity.days_divisor * service_years), gratuity.ceiling)',
      },
      gratuity_accrue_before_eligibility: { kind: 'boolean', value: true },
      weekly_off_days: { kind: 'text', value: 'sun' },
      resignation_settlement_days: { kind: 'count', value: '30' },
    },
  } as RuleVersion;
}
