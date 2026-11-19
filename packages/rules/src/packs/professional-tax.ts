/**
 * `professional_tax` — state tax on employments (state scope only; no country version, so a
 * state without a seeded version fails with NO_RULE and blocks payroll instead of silently
 * deducting nothing).
 *
 * WP-32: in every month where `dueDate(due, 'deduction', month)` is not null, evaluate `amount`
 * with `basis_amount` = gross salary for `basis_period` (month or half-year), the employee's
 * category and exemption; cap the year's total at `annual_cap`. Payment due date: entry `payment`.
 */
import type { CalendarValue, FieldValue, PackDefinition } from '../model';
import { prov, type FieldProvenance } from './provenance';
import {
  BASELINE,
  bool,
  calendar,
  flatMoneySlabs,
  formula,
  inState,
  money,
  seed,
  text,
  type Seeded,
} from './seed';

export const professionalTaxPack: PackDefinition = {
  key: 'professional_tax',
  label: 'Professional tax',
  regimeAware: false,
  fields: [
    { name: 'levied', kind: 'boolean', label: 'The state levies professional tax on salaries' },
    {
      name: 'basis_period',
      kind: 'text',
      options: ['month', 'half_year'],
      label: 'Income period the slabs apply to',
    },
    { name: 'slabs_general', kind: 'slabs', mode: 'flat', basis: 'money', result: 'money' },
    { name: 'slabs_women', kind: 'slabs', mode: 'flat', basis: 'money', result: 'money' },
    { name: 'annual_cap', kind: 'money', label: 'Maximum per employee per year' },
    { name: 'exemptions', kind: 'text', label: 'Exempt categories (HR sets the exempt flag)' },
    { name: 'due', kind: 'calendar', label: 'Entries: deduction (months deducted), payment' },
    {
      name: 'amount',
      kind: 'formula',
      result: 'money',
      variables: [
        { name: 'basis_amount', type: 'money' },
        { name: 'is_woman', type: 'boolean' },
        { name: 'exempt', type: 'boolean' },
      ],
    },
  ],
};

const AMOUNT = formula(
  'if(not professional_tax.levied or exempt, ₹0, if(is_woman, slab(professional_tax.slabs_women, basis_amount), slab(professional_tax.slabs_general, basis_amount)))',
);
const NIL = flatMoneySlabs([[null, '0']]);

type Entries = CalendarValue['entries'];
const monthly = (payDay: number | 'last', payOffset: number): Entries => [
  { id: 'deduction', label: 'Deduct from salary', day: 'last', monthOffset: 0 },
  { id: 'payment', label: 'Pay professional tax', day: payDay, monthOffset: payOffset },
];

function common(
  formulaProv: FieldProvenance,
  capProv: FieldProvenance,
): Record<string, readonly [FieldValue, FieldProvenance]> {
  return {
    amount: [AMOUNT, formulaProv],
    annual_cap: [money('2500'), capProv],
  };
}

const formulaProv = prov(
  'assumed',
  ['catalogue'],
  'Formula only: nil when not levied or exempt; otherwise the women’s or general slab for the basis amount.',
);
const capArticle276 = prov(
  'assumed',
  ['catalogue'],
  'Confirm the ₹2,500 annual ceiling (Constitution Art. 276(2)) and that the slabs never exceed it.',
);
const none = (state: string, why: string): Seeded =>
  seed({
    packKey: 'professional_tax',
    scope: inState(state),
    effectiveFrom: BASELINE,
    changeNote: `No professional tax on salaries in ${state}.`,
    fields: {
      ...common(formulaProv, capArticle276),
      levied: [bool(false), prov('assumed', ['catalogue', 'modelKnowledge'], why)],
      basis_period: [text('month'), prov('assumed', ['catalogue'], 'Unused (not levied).')],
      slabs_general: [NIL, prov('assumed', ['catalogue'], 'Unused (not levied).')],
      slabs_women: [NIL, prov('assumed', ['catalogue'], 'Unused (not levied).')],
      exemptions: [text('Not levied.'), prov('assumed', ['catalogue'], 'Unused (not levied).')],
      due: [calendar([]), prov('assumed', ['catalogue'], 'No deduction or payment dates.')],
    },
  });

const ptMh = prov(
  'secondary_only',
  ['ptMaharashtra'],
  'Confirm Schedule entry 1, Maharashtra State Tax on Professions, Trades, Callings and Employments Act 1975, against mahagst.gov.in (official rates page could not be opened: certificate error).',
  'Sources agree on men: nil to ₹7,500, ₹175 to ₹10,000, ₹200 above (₹300 in February); women nil to ₹25,000 (from 2023). One site shows ₹208 in March — not seeded.',
);

export const professionalTaxVersions: Seeded[] = [
  seed({
    packKey: 'professional_tax',
    scope: inState('MH'),
    effectiveFrom: BASELINE,
    changeNote: 'Maharashtra: monthly slabs, February ₹300, women exempt up to ₹25,000.',
    fields: {
      ...common(formulaProv, capArticle276),
      levied: [bool(true), ptMh],
      basis_period: [text('month'), ptMh],
      slabs_general: [
        flatMoneySlabs([
          ['7500', '0'],
          ['10000', '175'],
          [null, '200', { 2: '300' }],
        ]),
        ptMh,
      ],
      slabs_women: [
        flatMoneySlabs([
          ['25000', '0'],
          [null, '200', { 2: '300' }],
        ]),
        ptMh,
      ],
      exemptions: [
        text(
          'Persons with disability (certificate), and other categories listed in the Act; HR sets the exempt flag.',
        ),
        prov(
          'assumed',
          ['modelKnowledge'],
          'List the exempt categories that apply to salaried staff.',
        ),
      ],
      due: [
        calendar(monthly('last', 0)),
        prov(
          'assumed',
          ['modelKnowledge'],
          'Confirm payment by the last day of the month for employers whose previous-year liability exceeded ₹50,000 (annual payment by 31 March otherwise — not modelled).',
        ),
      ],
    },
  }),
  seed({
    packKey: 'professional_tax',
    scope: inState('KA'),
    effectiveFrom: '2024-04-01',
    effectiveTo: '2025-03-31',
    changeNote:
      'Karnataka before the 2025 amendment: ₹200 every month from ₹25,000 (₹2,400 a year). Kept for arrears and re-runs; 1 Apr 2024 is the start of seeded history, not the legal commencement.',
    fields: {
      ...common(formulaProv, capArticle276),
      levied: [bool(true), prov('secondary_only', ['ptKarnataka'], 'Confirm.')],
      basis_period: [
        text('month'),
        prov('secondary_only', ['ptKarnataka'], 'Confirm monthly basis.'),
      ],
      slabs_general: [
        flatMoneySlabs([
          ['24999.99', '0'],
          [null, '200'],
        ]),
        prov(
          'secondary_only',
          ['ptKarnataka'],
          'Confirm pre-April-2025 slab: nil below ₹25,000, ₹200 at ₹25,000 and above (annual ₹2,400).',
          'One source (akriviahcm) shows ₹150 for ₹15,001–₹24,999; others show nil. Seeded nil.',
        ),
      ],
      slabs_women: [
        flatMoneySlabs([
          ['24999.99', '0'],
          [null, '200'],
        ]),
        prov('secondary_only', ['ptKarnataka'], 'Confirm no separate women’s slab.'),
      ],
      exemptions: [
        text('As listed in the Karnataka Act; HR sets the exempt flag.'),
        prov('assumed', ['modelKnowledge'], 'List exempt categories.'),
      ],
      due: [
        calendar(monthly(20, 1)),
        prov('assumed', ['modelKnowledge'], 'Confirm payment by the 20th of the following month.'),
      ],
    },
  }),
  seed({
    packKey: 'professional_tax',
    scope: inState('KA'),
    effectiveFrom: '2025-04-01',
    changeNote:
      'Karnataka Tax on Profession, Trades, Callings and Employments (Amendment) Act 2025: ₹300 in February, ₹2,500 a year, w.e.f. 1 Apr 2025.',
    fields: {
      ...common(formulaProv, capArticle276),
      levied: [bool(true), prov('secondary_only', ['ptKarnataka'], 'Confirm.')],
      basis_period: [
        text('month'),
        prov('secondary_only', ['ptKarnataka'], 'Confirm monthly basis.'),
      ],
      slabs_general: [
        flatMoneySlabs([
          ['24999.99', '0'],
          [null, '200', { 2: '300' }],
        ]),
        prov(
          'secondary_only',
          ['ptKarnataka'],
          'Confirm against the Karnataka Gazette (notification DPAL 08 SHASANA 2025, 15 Apr 2025, as cited by secondary sources): ₹200/month, ₹300 in February, from ₹25,000.',
        ),
      ],
      slabs_women: [
        flatMoneySlabs([
          ['24999.99', '0'],
          [null, '200', { 2: '300' }],
        ]),
        prov('secondary_only', ['ptKarnataka'], 'Confirm no separate women’s slab.'),
      ],
      exemptions: [
        text('As listed in the Karnataka Act; HR sets the exempt flag.'),
        prov('assumed', ['modelKnowledge'], 'List exempt categories.'),
      ],
      due: [
        calendar(monthly(20, 1)),
        prov('assumed', ['modelKnowledge'], 'Confirm payment by the 20th of the following month.'),
      ],
    },
  }),
  seed({
    packKey: 'professional_tax',
    scope: inState('GJ'),
    effectiveFrom: BASELINE,
    changeNote: 'Gujarat: nil up to ₹12,000 a month, ₹200 above (simplified slabs since 2022).',
    fields: {
      ...common(formulaProv, capArticle276),
      levied: [bool(true), prov('secondary_only', ['ptGujarat'], 'Confirm.')],
      basis_period: [
        text('month'),
        prov('secondary_only', ['ptGujarat'], 'Confirm monthly basis.'),
      ],
      slabs_general: [
        flatMoneySlabs([
          ['12000', '0'],
          [null, '200'],
        ]),
        prov(
          'secondary_only',
          ['ptGujarat'],
          'Confirm the slab and the boundary: is exactly ₹12,000 nil or ₹200? Seeded nil (“up to ₹12,000”).',
          'One source (Kredily) still shows the older graded table (₹80 / ₹150); ClearTax gives a ₹2,500 annual figure, others ₹2,400 (12 × ₹200).',
        ),
      ],
      slabs_women: [
        flatMoneySlabs([
          ['12000', '0'],
          [null, '200'],
        ]),
        prov('secondary_only', ['ptGujarat'], 'Confirm no separate women’s slab.'),
      ],
      exemptions: [
        text(
          'Persons with disability (certificate) and others listed in the Gujarat Act; HR sets the exempt flag.',
        ),
        prov('secondary_only', ['ptGujarat'], 'List exempt categories.'),
      ],
      due: [
        calendar(monthly(15, 1)),
        prov('assumed', ['modelKnowledge'], 'Confirm payment by the 15th of the following month.'),
      ],
    },
  }),
  seed({
    packKey: 'professional_tax',
    scope: inState('TN'),
    effectiveFrom: BASELINE,
    changeNote:
      'Tamil Nadu (Greater Chennai Corporation rates, revised from 1 Oct 2024): half-yearly slabs on half-yearly salary.',
    fields: {
      ...common(formulaProv, capArticle276),
      levied: [bool(true), prov('secondary_only', ['ptChennai'], 'Confirm.')],
      basis_period: [
        text('half_year'),
        prov(
          'secondary_only',
          ['ptChennai'],
          'Confirm half-years Apr–Sep and Oct–Mar on half-yearly salary.',
        ),
      ],
      slabs_general: [
        flatMoneySlabs([
          ['21000', '0'],
          ['30000', '180'],
          ['45000', '425'],
          ['60000', '930'],
          ['75000', '1025'],
          [null, '1250'],
        ]),
        prov(
          'assumed',
          ['ptChennai'],
          'Confirm every slab against the Greater Chennai Corporation notice and decide which local body’s rates apply to each office (PT in Tamil Nadu is levied by the local body).',
          '₹180 confirmed by two sources; ₹425 by one (another says ₹430); ₹930 not found in any source (35% on ₹690 ≈ ₹931.50); ₹1,025 and ₹1,250 unchanged since the earlier table. Seeded values are the most defensible reading, not confirmed.',
        ),
      ],
      slabs_women: [
        flatMoneySlabs([
          ['21000', '0'],
          ['30000', '180'],
          ['45000', '425'],
          ['60000', '930'],
          ['75000', '1025'],
          [null, '1250'],
        ]),
        prov('assumed', ['ptChennai'], 'Confirm no separate women’s slab.'),
      ],
      exemptions: [
        text('As listed by the local body; HR sets the exempt flag.'),
        prov('assumed', ['modelKnowledge'], 'List exempt categories.'),
      ],
      due: [
        calendar([
          {
            id: 'deduction',
            label: 'Deduct half-yearly professional tax',
            months: [9, 3],
            day: 'last',
            monthOffset: 0,
          },
          {
            id: 'payment',
            label: 'Pay half-yearly professional tax',
            months: [9, 3],
            day: 'last',
            monthOffset: 0,
          },
        ]),
        prov(
          'secondary_only',
          ['ptChennai'],
          'Confirm deduction in September and March and payment by 30 September / 31 March (DT Next: “must be paid before Sept 30”).',
        ),
      ],
    },
  }),
  none('RJ', 'Confirm Rajasthan levies no professional tax on salaried employees.'),
  none('DL', 'Confirm Delhi levies no professional tax on salaried employees.'),
];
