/**
 * `separation_tax` — income-tax exemption of the payments made when employment ends (WP-37):
 * gratuity (IT Act 1961 s.10(10)(iii); the 2025 Act's matching schedule entry) and leave
 * encashment on retirement or resignation for non-government employees (s.10(10AA)(ii)). The
 * final settlement splits each payment into an exempt part (not taxable) and the rest (taxable)
 * before the payroll engine computes TDS. Not regime-aware (labour codes): the tax law changes on
 * 1 Apr 2026, so the section references are versioned by date.
 *
 * Leave encashment: the statute takes the least of the amount, the notified limit, ten months'
 * average salary and the cash value of leave earned at 30 days per completed year less leave
 * taken. The settlement has no record of leave taken over the whole service, so the last test uses
 * the days encashed (capped at 30 per completed year); the average salary is the caller's (the
 * last full month's basic + DA). Both are consultant questions (SIGNOFF.md).
 */
import type { PackDefinition } from '../model';
import { prov } from './provenance';
import { BASELINE, IN, bool, components, count, money, seed, text, type Seeded } from './seed';

export const separationTaxPack: PackDefinition = {
  key: 'separation_tax',
  label: 'Income tax on payments at separation',
  description:
    'The part of gratuity and of leave encashment paid on leaving that is exempt from income tax.',
  regimeAware: false,
  fields: [
    { name: 'gratuity_section', kind: 'text', label: 'Law reference for the gratuity exemption' },
    {
      name: 'gratuity_exempt_limit',
      kind: 'money',
      label: 'Most gratuity that can be exempt over a working life',
    },
    {
      name: 'leave_encashment_section',
      kind: 'text',
      label: 'Law reference for the leave encashment exemption',
    },
    {
      name: 'leave_encashment_exempt_limit',
      kind: 'money',
      label: 'Most leave encashment that can be exempt over a working life',
    },
    {
      name: 'leave_encashment_salary_months',
      kind: 'count',
      label: 'Months of average salary that cap the exemption',
    },
    {
      name: 'leave_days_per_year',
      kind: 'count',
      label: 'Days of leave a year counted for the exemption',
    },
    {
      name: 'heirs_payments_exempt',
      kind: 'boolean',
      label: 'Dues paid to the legal heirs after a death are not the employee’s salary (no TDS)',
    },
    {
      name: 'gratuity_exemption',
      kind: 'components',
      variables: [
        { name: 'gratuity_paid', type: 'money' },
        { name: 'statutory_gratuity', type: 'money' },
      ],
    },
    {
      name: 'leave_encashment_exemption',
      kind: 'components',
      variables: [
        { name: 'encashment_paid', type: 'money' },
        { name: 'average_monthly_salary', type: 'money' },
        { name: 'days_encashed', type: 'number' },
        { name: 'completed_years', type: 'number' },
      ],
    },
  ],
};

const GRATUITY = components([
  {
    name: 'exempt',
    label: 'Exempt gratuity',
    formula:
      'min(gratuity_paid, statutory_gratuity, separation_tax.gratuity_exempt_limit)',
  },
]);

const ENCASHMENT = components([
  {
    name: 'salary_cap',
    label: 'Average salary × months',
    formula: 'round_paise(average_monthly_salary * separation_tax.leave_encashment_salary_months)',
  },
  {
    name: 'days_counted',
    label: 'Days counted (capped per completed year)',
    result: 'number',
    formula: 'min(days_encashed, completed_years * separation_tax.leave_days_per_year)',
  },
  {
    name: 'cash_value',
    label: 'Cash value of the days counted',
    formula: 'round_paise(average_monthly_salary * days_counted / 30)',
  },
  {
    name: 'exempt',
    label: 'Exempt leave encashment',
    formula:
      'max(min(encashment_paid, separation_tax.leave_encashment_exempt_limit, salary_cap, cash_value), ₹0)',
  },
]);

const shared = {
  gratuity_exempt_limit: [
    money('2000000'),
    prov(
      'assumed',
      ['catalogue'],
      'Confirm ₹20 lakh (Notification 8 Mar 2019 under s.10(10)(iii)) and its carry-over to the 2025 Act; the limit is per working life, so gratuity exempted earlier (another employer) reduces it.',
      'Earlier exemptions with other employers are not recorded: the whole limit is applied.',
    ),
  ],
  leave_encashment_exempt_limit: [
    money('2500000'),
    prov(
      'assumed',
      ['catalogue'],
      'Confirm ₹25 lakh (Notification 31/2023, from 1 Apr 2023) and its carry-over to the 2025 Act; a per-life limit.',
    ),
  ],
  leave_encashment_salary_months: [
    count('10'),
    prov('assumed', ['catalogue'], 'Confirm ten months’ average salary.'),
  ],
  leave_days_per_year: [
    count('30'),
    prov(
      'assumed',
      ['catalogue'],
      'Confirm 30 days per completed year, and whether leave taken during service must be subtracted.',
    ),
  ],
  heirs_payments_exempt: [
    bool(true),
    prov(
      'assumed',
      ['catalogue'],
      'Confirm that gratuity, leave encashment and other dues paid to legal heirs after a death are not salary of the deceased, so no TDS is deducted from them.',
    ),
  ],
  gratuity_exemption: [
    GRATUITY,
    prov(
      'assumed',
      ['catalogue'],
      'Confirm: exempt = least of gratuity received, 15 days’ wages per completed year (the statutory amount) and the limit.',
    ),
  ],
  leave_encashment_exemption: [
    ENCASHMENT,
    prov(
      'assumed',
      ['catalogue'],
      'Confirm the four-way test; the cash value here uses the days encashed (capped at 30 per completed year) and a 30-day month, and the average salary is the last full month’s basic + DA.',
      'Average salary is defined over the ten months before retirement; the settlement passes the last month.',
    ),
  ],
} as const;

export const separationTaxVersions: Seeded[] = [
  seed({
    packKey: 'separation_tax',
    scope: IN,
    effectiveFrom: BASELINE,
    effectiveTo: '2026-03-31',
    changeNote: 'Income-tax Act 1961 s.10(10)(iii) and s.10(10AA)(ii).',
    fields: {
      gratuity_section: [
        text('10(10)(iii)'),
        prov('assumed', ['catalogue'], 'Confirm the section reference.'),
      ],
      leave_encashment_section: [
        text('10(10AA)(ii)'),
        prov('assumed', ['catalogue'], 'Confirm the section reference.'),
      ],
      ...shared,
    },
  }),
  seed({
    packKey: 'separation_tax',
    scope: IN,
    effectiveFrom: '2026-04-01',
    changeNote: 'Income-tax Act 2025 (schedule of exempt salary receipts); references to confirm.',
    fields: {
      gratuity_section: [
        text(''),
        prov(
          'assumed',
          ['catalogue'],
          'Enter the 2025-Act reference for exempt gratuity (not found in the WP-37 session).',
        ),
      ],
      leave_encashment_section: [
        text(''),
        prov(
          'assumed',
          ['catalogue'],
          'Enter the 2025-Act reference for exempt leave encashment (not found in the WP-37 session).',
        ),
      ],
      ...shared,
    },
  }),
];
