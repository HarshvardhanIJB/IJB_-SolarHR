/**
 * `holiday_work` — work on a national/festival holiday or weekly off. Country version = company
 * policy defaults (assumed); state versions where a state holidays Act sets the minimum (KA seeded).
 * The state version overrides the country version for that state (scope weight).
 */
import type { PackDefinition } from '../model';
import { prov } from './provenance';
import { BASELINE, IN, bool, count, formula, inState, seed, type Seeded } from './seed';

export const holidayWorkPack: PackDefinition = {
  key: 'holiday_work',
  label: 'Work on holidays and weekly offs',
  regimeAware: false,
  fields: [
    {
      name: 'min_paid_holidays',
      kind: 'count',
      label: 'Minimum paid national and festival holidays per calendar year',
    },
    {
      name: 'holiday_wage_multiplier',
      kind: 'count',
      label: 'Wages for a worked holiday as a multiple of a day’s wage',
    },
    {
      name: 'substitute_holiday_allowed',
      kind: 'boolean',
      label: 'Day’s wage plus a substituted holiday may replace the multiplier',
    },
    {
      name: 'comp_off_validity_days',
      kind: 'count',
      label: 'Days within which a substituted holiday / comp-off must be taken (policy)',
    },
    {
      name: 'extra_pay',
      kind: 'formula',
      result: 'money',
      label: 'Pay on top of the monthly salary for holidays worked',
      variables: [
        { name: 'daily_wage', type: 'money' },
        { name: 'holidays_worked', type: 'number' },
        { name: 'substitute_taken', type: 'boolean' },
      ],
    },
  ],
};

const EXTRA = formula(
  'if(substitute_taken and holiday_work.substitute_holiday_allowed, ₹0, round_rupee(daily_wage * holidays_worked * (holiday_work.holiday_wage_multiplier - 1)))',
);
const extraProv = prov(
  'assumed',
  ['policy'],
  'Confirm that a monthly-salaried employee already paid for the holiday gets (multiplier − 1) × day’s wage extra, or nothing extra when a substituted holiday is taken.',
);

export const holidayWorkVersions: Seeded[] = [
  seed({
    packKey: 'holiday_work',
    scope: IN,
    effectiveFrom: BASELINE,
    changeNote: 'Country default: company policy proposal pending state holiday Acts.',
    fields: {
      min_paid_holidays: [
        count('3'),
        prov(
          'assumed',
          ['modelKnowledge'],
          'Confirm the national floor (26 Jan, 15 Aug, 2 Oct) and add each state’s festival-holiday minimum as a state version.',
        ),
      ],
      holiday_wage_multiplier: [
        count('2'),
        prov('assumed', ['catalogue'], 'Policy: twice the day’s wage for a worked holiday.'),
      ],
      substitute_holiday_allowed: [
        bool(true),
        prov('assumed', ['catalogue'], 'Policy: comp-off may replace the extra wage.'),
      ],
      comp_off_validity_days: [
        count('30'),
        prov('assumed', ['policy'], 'Policy choice: comp-off validity (30 days proposed).'),
      ],
      extra_pay: [EXTRA, extraProv],
    },
  }),
  seed({
    packKey: 'holiday_work',
    scope: inState('KA'),
    effectiveFrom: BASELINE,
    changeNote:
      'Karnataka Industrial Establishments (National and Festival Holidays) Act 1963: 10 holidays; twice wages or wages plus substituted holiday.',
    fields: {
      min_paid_holidays: [
        count('10'),
        prov(
          'secondary_only',
          ['nfhKarnataka'],
          'Confirm 10 holidays a year under amended s.3 and whether it covers office staff of the company.',
        ),
      ],
      holiday_wage_multiplier: [
        count('2'),
        prov(
          'secondary_only',
          ['nfhKarnataka'],
          'Confirm s.5(2): twice the wages at the employee’s option.',
        ),
      ],
      substitute_holiday_allowed: [
        bool(true),
        prov(
          'secondary_only',
          ['nfhKarnataka'],
          'Confirm s.5(2) option of wages plus substituted holiday.',
        ),
      ],
      comp_off_validity_days: [
        count('30'),
        prov(
          'assumed',
          ['policy', 'nfhKarnataka'],
          'Policy: no statutory time limit found for the substituted holiday; 30 days proposed.',
        ),
      ],
      extra_pay: [EXTRA, extraProv],
    },
  }),
];
