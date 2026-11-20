/*
 * A frozen, INVENTED rule book for the compensation tests. It reuses the payroll package's frozen
 * statutory fixture (invented rates, an invented 40 % cap share) and gives the wage definition
 * both regimes: the old Acts until 31 Mar 2026 and the Code from 1 Apr 2026, plus invented
 * company policy for grades L1 to L3. No value here is real; change one and only these tests move.
 */
import { RuleBook, type FieldValue, type RuleVersion } from '@solarhr/rules';
import { STATUTORY_PACKS } from '@solarhr/rules/packs';
import type { StructureComponentSnapshot } from '@solarhr/db';
import { FROZEN_VERSIONS } from '../../../../payroll/src/__tests__/fixtures/frozen-book';
import { demoPolicyVersions } from '../demo-policy';
import { COMPENSATION_PACKS } from '../packs';

const OLD_END = '2026-03-31';
const NEW_START = '2026-04-01';
const text = (value: string): FieldValue => ({ kind: 'text', value });

const REGIME_PACKS = new Set([
  'wages_definition',
  'wages_definition:regime',
  'wage_payment',
  'wage_payment:regime',
]);

function twoRegimes(): RuleVersion[] {
  const out: RuleVersion[] = [];
  for (const version of FROZEN_VERSIONS.filter((v) => REGIME_PACKS.has(v.packKey))) {
    out.push({ ...version, id: `${version.id}.code`, effectiveFrom: NEW_START });
    const old = { ...version, id: `${version.id}.old`, effectiveTo: OLD_END };
    if (version.packKey.endsWith(':regime')) {
      out.push({ ...old, values: { regime: text('old_act') } });
    } else if (version.packKey === 'wages_definition') {
      // Old Acts: PF wage is basic and DA only; no add-back, so no share cap on exclusions.
      out.push({
        ...old,
        regime: 'old_act',
        values: {
          ...version.values,
          bases: {
            kind: 'components',
            components: [
              { name: 'basic_da', formula: 'basic + da + retaining_allowance' },
              {
                name: 'excluded_total',
                formula:
                  'statutory_bonus + other_excluded + employer_contributions + conveyance + special_expenses + hra + overtime + commission',
              },
              {
                name: 'total_remuneration',
                formula: 'basic_da + other_allowances + excluded_total',
              },
              { name: 'add_back', formula: '₹0' },
              { name: 'code_wages', formula: '₹0' },
              { name: 'pf_wage', formula: 'basic_da' },
              { name: 'esi_wage', formula: 'basic_da + other_allowances + hra + conveyance' },
              {
                name: 'esi_coverage_wage',
                formula: 'basic_da + other_allowances + hra + conveyance',
              },
              { name: 'bonus_wage', formula: 'basic_da' },
              { name: 'gratuity_wage', formula: 'basic_da' },
              { name: 'ordinary_rate_wage', formula: 'basic_da + other_allowances' },
              {
                name: 'basic_da_share',
                result: 'number',
                formula: 'if(total_remuneration > ₹0, basic_da / total_remuneration, 0)',
              },
            ],
          },
        },
      });
    } else {
      out.push({ ...old, regime: 'old_act' });
    }
  }
  return out;
}

export function testVersions(overrides: RuleVersion[] = []): RuleVersion[] {
  return [
    ...FROZEN_VERSIONS.filter((v) => !REGIME_PACKS.has(v.packKey)),
    ...twoRegimes().map((v) =>
      v.packKey === 'wages_definition' && v.regime === 'new_code'
        ? (overrides.find((o) => o.id === 'cap') ?? v)
        : v,
    ),
    ...demoPolicyVersions(['L1', 'L2', 'L3']).map((v) => ({ ...v, effectiveFrom: '2025-04-01' })),
  ];
}

export function testBook(overrides: RuleVersion[] = []): RuleBook {
  return RuleBook.create({
    packs: [...STATUTORY_PACKS, ...COMPENSATION_PACKS],
    versions: testVersions(overrides),
  });
}

/** The frozen book with its versions changed by `mutate` (to remove, move or add versions). */
export function bookFrom(mutate: (versions: RuleVersion[]) => RuleVersion[]): RuleBook {
  return RuleBook.create({
    packs: [...STATUTORY_PACKS, ...COMPENSATION_PACKS],
    versions: mutate(testVersions()),
  });
}

/** A frozen book whose Code cap share is changed (the pack decides the threshold, not the code). */
export function bookWithCapShare(percent: string): RuleBook {
  const base = twoRegimes().find(
    (v) => v.packKey === 'wages_definition' && v.regime === 'new_code',
  )!;
  return testBook([
    {
      ...base,
      id: 'cap',
      values: { ...base.values, exclusion_cap_share: { kind: 'rate', percent } },
    },
  ]);
}

const comp = (
  code: string,
  category: string,
  formula: string,
  extra: Partial<StructureComponentSnapshot> = {},
): StructureComponentSnapshot => ({
  code,
  revision: 1,
  label: code,
  category,
  formula,
  eligibility: null,
  paid: true,
  taxable: true,
  prorate: true,
  ...extra,
});

/** Half the pay is basic: the excluded allowances stay under the invented 40 % share. */
export const VALID_COMPONENTS: StructureComponentSnapshot[] = [
  comp('basic', 'basic', 'round_rupee(annual_pay * 50% / 12)'),
  comp('hra', 'hra', 'round_rupee(basic * 40%)'),
  comp('conveyance', 'conveyance', 'lookup(grade_allowances.conveyance, grade)', {
    prorate: false,
  }),
  comp('special', 'other_allowances', 'round_rupee(annual_pay / 12) - basic - hra - conveyance'),
];

/** A quarter basic and a big HRA: the excluded allowances are more than 40 % of the pay. */
export const INVALID_COMPONENTS: StructureComponentSnapshot[] = [
  comp('basic', 'basic', 'round_rupee(annual_pay * 25% / 12)'),
  comp('hra', 'hra', 'round_rupee(annual_pay * 40% / 12)'),
  comp('conveyance', 'conveyance', 'lookup(grade_allowances.conveyance, grade)', {
    prorate: false,
  }),
  comp('special', 'other_allowances', 'round_rupee(annual_pay / 12) - basic - hra - conveyance'),
];

export { comp };
