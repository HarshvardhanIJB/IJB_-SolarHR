/**
 * `minimum_wage` — floor check for junior-grade salaries (state scope; zone × skill lookup of
 * monthly rates, VDA included). Values are seeded only where an official order was read.
 *
 * Only Delhi has a version, from the official order of 20 Apr 2023, closed on 30 Sep 2023 (DA is
 * revised every 1 April / 1 October). No current order could be read for any seeded state, so
 * `minimum_wage` resolves to NO_RULE for every state today and blocks payroll until the
 * consultant enters the current orders. Zone mapping of an office (district → zone) is HR data.
 */
import type { PackDefinition } from '../model';
import { prov } from './provenance';
import { formula, inState, seed, text, type Seeded } from './seed';

export const minimumWagePack: PackDefinition = {
  key: 'minimum_wage',
  label: 'Minimum wages',
  regimeAware: false,
  fields: [
    {
      name: 'monthly_rate',
      kind: 'lookup',
      dimensions: ['zone', 'skill'],
      result: 'money',
      label: 'Monthly minimum wage incl. VDA',
    },
    { name: 'zones', kind: 'text', label: 'Zone keys and what they cover' },
    {
      name: 'meets_minimum',
      kind: 'formula',
      result: 'boolean',
      variables: [
        { name: 'monthly_wage', type: 'money' },
        { name: 'zone', type: 'text' },
        { name: 'skill', type: 'text' },
      ],
    },
  ],
};

const order = prov(
  'primary_confirmed',
  ['mwDelhi2023'],
  'Historical only (1 Apr – 30 Sep 2023). Enter the current Delhi order; confirm which skill category each junior grade maps to.',
);

export const minimumWageVersions: Seeded[] = [
  seed({
    packKey: 'minimum_wage',
    scope: inState('DL'),
    effectiveFrom: '2023-04-01',
    effectiveTo: '2023-09-30',
    changeNote:
      'Delhi DA order 20 Apr 2023: monthly rates w.e.f. 1 Apr 2023 for all scheduled employments (structure example; superseded by later DA orders not seeded).',
    fields: {
      monthly_rate: [
        {
          kind: 'lookup',
          dimensions: ['zone', 'skill'],
          result: 'money',
          rows: [
            { keys: ['all', 'unskilled'], value: '1723400' },
            { keys: ['all', 'semi_skilled'], value: '1899300' },
            { keys: ['all', 'skilled'], value: '2090300' },
            { keys: ['all', 'clerical_non_matriculate'], value: '1899300' },
            { keys: ['all', 'clerical_matriculate'], value: '2090300' },
            { keys: ['all', 'clerical_graduate'], value: '2274400' },
          ],
        },
        order,
      ],
      zones: [text('all = whole NCT of Delhi (single zone).'), order],
      meets_minimum: [
        formula('monthly_wage >= lookup(minimum_wage.monthly_rate, zone, skill)'),
        prov('assumed', ['catalogue'], 'Formula only: wage at or above the zone × skill rate.'),
      ],
    },
  }),
];
