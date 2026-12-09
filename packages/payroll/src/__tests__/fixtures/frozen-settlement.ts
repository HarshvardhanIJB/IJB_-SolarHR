/**
 * ============================================================================================
 *  FROZEN, INVENTED RULES FOR THE SETTLEMENT GOLDEN TESTS (WP-37) — NOT STATUTORY VALUES.
 *  Same pack shapes as the WP-31/WP-37 statutory packs (`gratuity`, `bonus`, `separation_tax`),
 *  values written here so later corrections to the statutory data cannot change the figures:
 *    gratuity 15/26 per year, 5 years (1 for fixed-term), part year > 6 months counts, ceiling
 *      ₹20,00,000, fixed-term pro rata (a second book has it off);
 *    bonus eligible up to ₹21,000, computed on ₹7,000 (or the minimum wage if higher), rate
 *      8.33–20 %, at least ₹100, at least 30 days worked;
 *    separation tax: gratuity exempt to ₹20,00,000, leave encashment to ₹25,00,000 / 10 months'
 *      salary / 30 days a completed year; dues paid to heirs exempt.
 *  The policy below is an invented company policy.
 * ============================================================================================
 */
import { RuleBook, type FieldValue, type RuleVersion } from '@solarhr/rules';
import { STATUTORY_PACKS } from '@solarhr/rules/packs';
import type { SettlementPolicy } from '../../index';
import { FROZEN_VERSIONS, p } from './frozen-book';

const money = (rupees: string): FieldValue => ({ kind: 'money', paise: p(rupees) });
const rate = (percent: string): FieldValue => ({ kind: 'rate', percent });
const count = (value: string): FieldValue => ({ kind: 'count', value });
const text = (value: string): FieldValue => ({ kind: 'text', value });
const bool = (value: boolean): FieldValue => ({ kind: 'boolean', value });
const formula = (source: string): FieldValue => ({ kind: 'formula', source });
const components = (
  list: {
    name: string;
    formula: string;
    eligibility?: string;
    result?: 'money' | 'number' | 'boolean';
    label?: string;
  }[],
): FieldValue => ({ kind: 'components', components: list });

function v(
  id: string,
  packKey: string,
  values: Record<string, FieldValue>,
  extra: Partial<RuleVersion> = {},
): RuleVersion {
  return {
    id,
    packKey,
    effectiveFrom: '2000-04-01',
    scope: { country: 'IN' },
    status: 'approved',
    verified: true,
    source: 'INVENTED settlement test fixture — not a statutory value',
    changeNote: 'Invented for WP-37 golden tests.',
    values,
    ...extra,
  };
}

const GRATUITY_AMOUNT = components([
  {
    name: 'service_years',
    result: 'number',
    formula: 'completed_years + extra_months / 12',
  },
  {
    name: 'eligible',
    result: 'boolean',
    formula:
      'death_or_disablement or service_years >= if(is_fixed_term, gratuity.fixed_term_minimum_service_years, gratuity.minimum_service_years)',
  },
  {
    name: 'countable_years',
    result: 'number',
    formula:
      'if(is_fixed_term and gratuity.fixed_term_pro_rata, service_years, completed_years + if(extra_months > gratuity.part_year_months, 1, 0))',
  },
  {
    name: 'gratuity',
    eligibility: 'eligible',
    formula:
      'min(round_rupee(last_wage * gratuity.days_wages_per_year / gratuity.days_divisor * countable_years), gratuity.ceiling)',
  },
]);

const gratuity = (proRata: boolean): Record<string, FieldValue> => ({
  days_wages_per_year: count('15'),
  days_divisor: count('26'),
  minimum_service_years: count('5'),
  fixed_term_minimum_service_years: count('1'),
  fixed_term_pro_rata: bool(proRata),
  part_year_months: count('6'),
  ceiling: money('2000000'),
  payment_within_days: count('30'),
  amount: GRATUITY_AMOUNT,
});

const BONUS: Record<string, FieldValue> = {
  eligibility_wage_ceiling: money('21000'),
  calculation_ceiling: money('7000'),
  minimum_rate: rate('8.33'),
  maximum_rate: rate('20'),
  minimum_amount: money('100'),
  minimum_days_worked: count('30'),
  payment_within_months: count('8'),
  monthly_bonus_wage: formula(
    'if(bonus_wage <= bonus.eligibility_wage_ceiling, min(bonus_wage, max(bonus.calculation_ceiling, minimum_wage_monthly)), ₹0)',
  ),
  annual_bonus: components([
    {
      name: 'rate_applied',
      result: 'number',
      formula: 'clamp(declared_rate, bonus.minimum_rate, bonus.maximum_rate)',
    },
    {
      name: 'bonus',
      eligibility: 'days_worked >= bonus.minimum_days_worked and year_bonus_wages > ₹0',
      formula: 'max(round_rupee(year_bonus_wages * rate_applied), bonus.minimum_amount)',
    },
  ]),
};

const SEPARATION_TAX: Record<string, FieldValue> = {
  gratuity_section: text('invented-g'),
  gratuity_exempt_limit: money('2000000'),
  leave_encashment_section: text('invented-l'),
  leave_encashment_exempt_limit: money('2500000'),
  leave_encashment_salary_months: count('10'),
  leave_days_per_year: count('30'),
  heirs_payments_exempt: bool(true),
  gratuity_exemption: components([
    {
      name: 'exempt',
      formula: 'min(gratuity_paid, statutory_gratuity, separation_tax.gratuity_exempt_limit)',
    },
  ]),
  leave_encashment_exemption: components([
    {
      name: 'salary_cap',
      formula:
        'round_paise(average_monthly_salary * separation_tax.leave_encashment_salary_months)',
    },
    {
      name: 'days_counted',
      result: 'number',
      formula: 'min(days_encashed, completed_years * separation_tax.leave_days_per_year)',
    },
    {
      name: 'cash_value',
      formula: 'round_paise(average_monthly_salary * days_counted / 30)',
    },
    {
      name: 'exempt',
      formula:
        'max(min(encashment_paid, separation_tax.leave_encashment_exempt_limit, salary_cap, cash_value), ₹0)',
    },
  ]),
};

export function settlementVersions(options: { proRata?: boolean } = {}): RuleVersion[] {
  return [
    v('t.gratuity:regime', 'gratuity:regime', { regime: text('new_code') }),
    v('t.gratuity', 'gratuity', gratuity(options.proRata ?? true), { regime: 'new_code' }),
    v('t.bonus:regime', 'bonus:regime', { regime: text('new_code') }),
    v('t.bonus', 'bonus', BONUS, { regime: 'new_code' }),
    v('t.separation_tax', 'separation_tax', SEPARATION_TAX),
  ];
}

/** The frozen payroll book plus the settlement packs. */
export function settlementBook(options: { proRata?: boolean } = {}): RuleBook {
  return RuleBook.create({
    packs: STATUTORY_PACKS,
    versions: [...FROZEN_VERSIONS, ...settlementVersions(options)],
  });
}

/** Invented company policy for the settlement tests. */
export const SETTLEMENT_POLICY: SettlementPolicy = {
  encashmentFormula: 'round_rupee(basic_da * days / 30)',
  noticeFormula: 'round_rupee(gross * days / month_days)',
  recoverNoticeShortfall: true,
  payNoticeShortfall: true,
  noticeRecoveryType: 'notice',
  bonusRatePercent: '12',
  exGratia: { formula: 'round_rupee(year_wages * 10 / 100)', monthlyCap: 700000n },
  categories: {
    encashment: 'other_excluded',
    noticePay: 'other_allowances',
    gratuity: 'terminal_benefits',
    bonus: 'statutory_bonus',
    exGratia: 'other_excluded',
  },
};
