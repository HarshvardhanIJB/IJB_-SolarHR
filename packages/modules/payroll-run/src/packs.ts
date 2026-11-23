import type { PackDefinition } from '@solarhr/rules';
import { POLICY_PACK } from './constants';

/*
 * The company's payroll policy as one rule pack: the choices the payroll engine needs that no
 * statutory pack makes (proration, rounding formulas, recovery order, how a rule change inside a
 * month is applied, the tax options) and the thresholds of this module (variance, age bands). A
 * change is a rule draft in the rules studio with its own approval, effective date and pin, like
 * any other policy. Nothing of it is a literal in code.
 *
 * Gap to report: the ages that start the tax age bands (and the assumption of residence) belong in
 * the income tax pack; they sit here until that pack carries them.
 */

const money = (name: string) => ({ name, type: 'money' as const });
const number = (name: string) => ({ name, type: 'number' as const });

export const payrollPolicyPack: PackDefinition = {
  key: POLICY_PACK,
  label: 'Payroll policy',
  description:
    'How the company runs payroll: how a part month is prorated, the rounding of every amount the statutory packs leave open, the order in which deductions are recovered, how a change of rule inside a month is applied, the tax options, and when a change from last month needs a second look.',
  regimeAware: false,
  fields: [
    {
      name: 'proration_method',
      kind: 'text',
      options: ['calendar_days', 'fixed_days', 'working_days'],
      label:
        'Part-month pay is prorated over: calendar days, a fixed number of days or working days',
    },
    {
      name: 'proration_fixed_days',
      kind: 'count',
      label: 'Days in a month when the fixed-days method is chosen',
    },
    {
      name: 'prorate',
      kind: 'formula',
      result: 'money',
      variables: [money('full_amount'), number('payable_days'), number('basis_days')],
      label: 'Pay for the days payable out of the days in the basis (rounding included)',
    },
    {
      name: 'apportion',
      kind: 'formula',
      result: 'money',
      variables: [money('amount'), number('part_days'), number('total_days')],
      label: 'Share of an amount for a part of the month when a rule changes inside it',
    },
    {
      name: 'average_daily_wage',
      kind: 'formula',
      result: 'money',
      variables: [money('wage'), number('days')],
      label: 'Average daily wage used for the ESI daily-wage test',
    },
    {
      name: 'tds_instalment',
      kind: 'formula',
      result: 'money',
      variables: [money('remaining_tax'), number('remaining_periods')],
      label: 'Income tax deducted in a month from the tax still to be recovered',
    },
    {
      name: 'voluntary_pf',
      kind: 'formula',
      result: 'money',
      variables: [money('contribution_wage'), number('vpf_rate')],
      label: 'Voluntary PF given as a percent of the PF wage',
    },
    {
      name: 'mid_period_default',
      kind: 'text',
      options: ['apportion_wages', 'apportion_contributions'],
      label: 'When a rule changes inside a month: apportion the wages, or the contributions',
    },
    {
      name: 'mid_period_pf',
      kind: 'text',
      options: ['apportion_wages', 'apportion_contributions'],
      label: 'The same for provident fund',
    },
    {
      name: 'recovery_priority',
      kind: 'text',
      label: 'Deductions and recoveries in the order they are recovered (codes, comma separated)',
    },
    {
      name: 'tax_one_off_method',
      kind: 'text',
      options: ['tax_in_month', 'spread'],
      label: 'Tax on a one-off payment: deducted in the month paid, or spread over the year',
    },
    {
      name: 'tax_proofs_from_month',
      kind: 'count',
      label:
        'Calendar month from which only proven tax claims count (0 = declared claims always count)',
    },
    {
      name: 'tax_resident',
      kind: 'boolean',
      label: 'Staff are treated as resident for income tax',
    },
    {
      name: 'age_senior',
      kind: 'count',
      label: 'Age at which the senior-citizen tax band starts',
    },
    {
      name: 'age_super_senior',
      kind: 'count',
      label: 'Age at which the super-senior tax band starts',
    },
    {
      name: 'overtime_category',
      kind: 'text',
      label: 'Pay category overtime pay is counted in',
    },
    {
      name: 'holiday_work_category',
      kind: 'text',
      label: 'Pay category pay for work on a holiday is counted in',
    },
    {
      name: 'off_cycle_pt_exempt',
      kind: 'boolean',
      label:
        'An off-cycle or one-off-only run deducts no professional tax (it was deducted in the month’s run)',
    },
    {
      name: 'variance_percent',
      kind: 'rate',
      label:
        'A change in net pay of at least this share of last month’s net needs a second look (0 = off)',
    },
    {
      name: 'variance_amount',
      kind: 'money',
      label: 'A change in net pay of at least this amount needs a second look (0 = off)',
    },
  ],
};

export const PAYROLL_RUN_PACKS: readonly PackDefinition[] = [payrollPolicyPack];
