import type { PackDefinition } from '@solarhr/rules';
import { WAGE_CATEGORY_VARIABLES } from '@solarhr/rules/packs';
import { POLICY_PACK } from './constants';

/*
 * The company's settlement and bonus policy as one rule pack (rules studio: drafts, approval,
 * effective dates, pins). Statute lives in `gratuity`, `bonus`, `wage_payment` and
 * `separation_tax`; this pack holds what the company chooses: how leave is encashed and notice is
 * priced, whether a notice shortfall is recovered or paid, the rate used for the pro-rata bonus in
 * a settlement, ex-gratia above the bonus eligibility wage, the wage category of each payment, the
 * gratuity provision rule, and the weekly off used to count working days to the deadline.
 */

const money = (name: string) => ({ name, type: 'money' as const });
const number = (name: string) => ({ name, type: 'number' as const });
const RATE_VARS = [number('days'), money('basic_da'), money('gross'), number('month_days')];
const category = (name: string, label: string) => ({
  name,
  kind: 'text' as const,
  options: [...WAGE_CATEGORY_VARIABLES],
  label,
});

export const settlementPolicyPack: PackDefinition = {
  key: POLICY_PACK,
  label: 'Settlement and bonus policy',
  description:
    'How the company settles a leaver’s dues and pays bonus: leave encashment, notice pay and recovery, the bonus rate and ex-gratia, the wage category of each payment, the gratuity provision and the working week used for the settlement deadline.',
  regimeAware: false,
  fields: [
    {
      name: 'encashable_leave_types',
      kind: 'text',
      label: 'Leave types encashed on leaving (codes, comma-separated)',
    },
    {
      name: 'encashment_cap_days',
      kind: 'count',
      label: 'Most days encashed per leave type (0 = no cap)',
    },
    {
      name: 'encashment',
      kind: 'formula',
      result: 'money',
      variables: RATE_VARS,
      label: 'Leave encashment for the days (basic_da and gross are a full month)',
    },
    {
      name: 'notice_pay',
      kind: 'formula',
      result: 'money',
      variables: RATE_VARS,
      label: 'Pay for days of notice (paid or recovered)',
    },
    {
      name: 'recover_notice_shortfall',
      kind: 'boolean',
      label: 'Recover unserved notice from a person who resigns',
    },
    {
      name: 'pay_notice_shortfall',
      kind: 'boolean',
      label: 'Pay unserved notice when the company ends the employment',
    },
    {
      name: 'notice_recovery_type',
      kind: 'text',
      label: 'Recovery order type of a notice recovery (payroll policy order)',
    },
    {
      name: 'settlement_bonus',
      kind: 'boolean',
      label: 'Pay the pro-rata statutory bonus in the settlement',
    },
    { name: 'bonus_rate', kind: 'rate', label: 'Bonus rate (within the statutory limits)' },
    {
      name: 'bonus_year_start_month',
      kind: 'count',
      label: 'First month of the bonus accounting year (4 = April)',
    },
    { name: 'pay_ex_gratia', kind: 'boolean', label: 'Pay ex-gratia above the eligibility wage' },
    {
      name: 'ex_gratia',
      kind: 'formula',
      result: 'money',
      variables: [money('year_wages'), number('months')],
      label: 'Ex-gratia for the year’s wages of the months above the eligibility wage',
    },
    {
      name: 'ex_gratia_monthly_cap',
      kind: 'money',
      label: 'Each month’s wage counted for ex-gratia is capped at (0 = no cap)',
    },
    category('encashment_category', 'Wage category of leave encashment'),
    category('notice_pay_category', 'Wage category of notice pay'),
    category('gratuity_category', 'Wage category of gratuity'),
    category('ex_gratia_category', 'Wage category of ex-gratia'),
    {
      name: 'gratuity_provision',
      kind: 'formula',
      result: 'money',
      variables: [money('wage'), number('service_years'), money('statutory_liability')],
      label:
        'Monthly gratuity provision: the liability on a date (service_years = completed months / 12)',
    },
    {
      name: 'gratuity_accrue_before_eligibility',
      kind: 'boolean',
      label: 'Provide for gratuity before the service threshold is reached',
    },
    {
      name: 'weekly_off_days',
      kind: 'text',
      label: 'Weekly off days for the settlement deadline (mon … sun, comma-separated)',
    },
    {
      name: 'resignation_settlement_days',
      kind: 'count',
      label: 'Days to settle when the statute sets no deadline (calendar days)',
    },
  ],
};

export const SETTLEMENT_PACKS: readonly PackDefinition[] = [settlementPolicyPack];
