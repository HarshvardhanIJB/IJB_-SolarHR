/**
 * `lwf` — Labour Welfare Fund (state scope only; unseeded states fail with NO_RULE).
 * WP-32 deducts in months where `dueDate(due, 'deduction', month)` is not null and evaluates
 * `contribution` with the employee's applicability (HR flag: state exclusions for managerial /
 * supervisory staff differ, see `coverage`).
 */
import type { PackDefinition } from '../model';
import { prov } from './provenance';
import {
  BASELINE,
  bool,
  calendar,
  components,
  inState,
  money,
  seed,
  text,
  type Seeded,
} from './seed';

export const lwfPack: PackDefinition = {
  key: 'lwf',
  label: 'Labour welfare fund',
  regimeAware: false,
  fields: [
    { name: 'applies', kind: 'boolean', label: 'The state has a labour welfare fund levy' },
    { name: 'frequency', kind: 'text', options: ['half_yearly', 'yearly', 'none'] },
    { name: 'employee_amount', kind: 'money', label: 'Employee contribution per deduction' },
    { name: 'employer_amount', kind: 'money', label: 'Employer contribution per deduction' },
    { name: 'coverage', kind: 'text', label: 'Who is covered (HR sets the applicable flag)' },
    { name: 'due', kind: 'calendar', label: 'Entries: deduction (months deducted), payment' },
    {
      name: 'contribution',
      kind: 'components',
      variables: [{ name: 'applicable', type: 'boolean' }],
    },
  ],
};

const CONTRIBUTION = components([
  {
    name: 'employee',
    label: 'Employee LWF',
    eligibility: 'lwf.applies and applicable',
    formula: 'lwf.employee_amount',
  },
  {
    name: 'employer',
    label: 'Employer LWF',
    eligibility: 'lwf.applies and applicable',
    formula: 'lwf.employer_amount',
  },
]);
const contributionProv = prov(
  'assumed',
  ['catalogue'],
  'Formula only: flat amounts when the state levies LWF and the employee is covered.',
);

const halfYearly = (payDay: number) =>
  calendar([
    { id: 'deduction', label: 'Deduct LWF', months: [6, 12], day: 'last', monthOffset: 0 },
    { id: 'payment', label: 'Pay LWF', months: [6, 12], day: payDay, monthOffset: 1 },
  ]);
const yearly = (deductMonth: number, payDay: number, payOffset: number) =>
  calendar([
    { id: 'deduction', label: 'Deduct LWF', months: [deductMonth], day: 'last', monthOffset: 0 },
    { id: 'payment', label: 'Pay LWF', months: [deductMonth], day: payDay, monthOffset: payOffset },
  ]);

export const lwfVersions: Seeded[] = [
  seed({
    packKey: 'lwf',
    scope: inState('MH'),
    effectiveFrom: BASELINE,
    changeNote:
      'Maharashtra LWF Act 1953 s.6BB as substituted by Maharashtra Act 25 of 2024: flat ₹25 / ₹75 per half-year (wage slabs removed).',
    fields: {
      applies: [bool(true), prov('secondary_only', ['lwfMaharashtra'], 'Confirm.')],
      frequency: [
        text('half_yearly'),
        prov(
          'secondary_only',
          ['lwfMaharashtra'],
          'Confirm half-years ending 30 June and 31 December.',
        ),
      ],
      employee_amount: [
        money('25'),
        prov(
          'secondary_only',
          ['lwfMaharashtra', 'lwfStates'],
          'Confirm ₹25 per half-year under s.6BB(2)(a) as amended by Act 25 of 2024, and its first applicable half-year.',
          'Other sources still show ₹12 / ₹36 (or ₹6 / ₹18 up to ₹3,000 wages); the Board’s Form A-1 still prints the old slabs.',
        ),
      ],
      employer_amount: [
        money('75'),
        prov(
          'secondary_only',
          ['lwfMaharashtra', 'lwfStates'],
          'Confirm ₹75 per half-year (three times the employee amount).',
        ),
      ],
      coverage: [
        text(
          'Employees under the Act; persons in managerial capacity and certain supervisory staff excluded (check definition).',
        ),
        prov(
          'assumed',
          ['modelKnowledge'],
          'Define which salaried staff are excluded from MH LWF.',
        ),
      ],
      due: [
        halfYearly(15),
        prov(
          'secondary_only',
          ['lwfMaharashtra'],
          'Confirm deduction from June and December wages; payment before 15 July / 15 January.',
        ),
      ],
      contribution: [CONTRIBUTION, contributionProv],
    },
  }),
  seed({
    packKey: 'lwf',
    scope: inState('GJ'),
    effectiveFrom: BASELINE,
    changeNote: 'Gujarat LWF Act 1953: ₹6 / ₹12 per half-year.',
    fields: {
      applies: [bool(true), prov('secondary_only', ['lwfStates'], 'Confirm.')],
      frequency: [text('half_yearly'), prov('secondary_only', ['lwfStates'], 'Confirm.')],
      employee_amount: [
        money('6'),
        prov('secondary_only', ['lwfStates'], 'Confirm ₹6 per half-year.'),
      ],
      employer_amount: [
        money('12'),
        prov(
          'secondary_only',
          ['lwfStates'],
          'Confirm ₹12 per half-year.',
          'One source gives ₹3 for the employer; most give ₹12.',
        ),
      ],
      coverage: [
        text('Employees under the Gujarat LWF Act.'),
        prov('assumed', ['modelKnowledge'], 'Define exclusions.'),
      ],
      due: [
        halfYearly(15),
        prov(
          'secondary_only',
          ['lwfStates'],
          'Confirm deduction months (June, December) and payment by 15 July / 15 January.',
          'Deduction months not stated by the source; assumed June and December.',
        ),
      ],
      contribution: [CONTRIBUTION, contributionProv],
    },
  }),
  seed({
    packKey: 'lwf',
    scope: inState('KA'),
    effectiveFrom: BASELINE,
    changeNote: 'Karnataka LWF Act 1965: yearly ₹50 / ₹100 (revised amounts).',
    fields: {
      applies: [bool(true), prov('secondary_only', ['lwfStates'], 'Confirm.')],
      frequency: [text('yearly'), prov('secondary_only', ['lwfStates'], 'Confirm.')],
      employee_amount: [
        money('50'),
        prov(
          'secondary_only',
          ['lwfStates'],
          'Confirm ₹50 a year and the date it replaced ₹20.',
          'Sources disagree: ₹20 / ₹40 (older) vs ₹50 / ₹100 (revision reported for 2024–25). Seeded the revised amounts from the baseline; the change date is unknown.',
        ),
      ],
      employer_amount: [
        money('100'),
        prov('secondary_only', ['lwfStates'], 'Confirm ₹100 a year.'),
      ],
      coverage: [
        text('All employees (no managerial/supervisory exclusion reported).'),
        prov('secondary_only', ['lwfStates'], 'Confirm coverage.'),
      ],
      due: [
        yearly(12, 15, 1),
        prov(
          'secondary_only',
          ['lwfStates'],
          'Confirm deduction from December wages and payment by 15 January.',
          'Other sources give 31 December or 31 January.',
        ),
      ],
      contribution: [CONTRIBUTION, contributionProv],
    },
  }),
  seed({
    packKey: 'lwf',
    scope: inState('TN'),
    effectiveFrom: BASELINE,
    changeNote: 'Tamil Nadu LWF Act 1972: yearly ₹20 / ₹40.',
    fields: {
      applies: [bool(true), prov('secondary_only', ['lwfStates'], 'Confirm.')],
      frequency: [text('yearly'), prov('secondary_only', ['lwfStates'], 'Confirm.')],
      employee_amount: [
        money('20'),
        prov(
          'assumed',
          ['lwfStates'],
          'Confirm ₹20 a year.',
          'Sources disagree: ₹20/₹40 yearly, ₹14/₹28 half-yearly, ₹10/₹20 monthly. Lowest confidence.',
        ),
      ],
      employer_amount: [money('40'), prov('assumed', ['lwfStates'], 'Confirm ₹40 a year.')],
      coverage: [
        text('Employees under the TN LWF Act; supervisory wage threshold per TN Act 8 of 2018.'),
        prov('assumed', ['lwfStates'], 'Confirm the supervisory threshold.'),
      ],
      due: [
        yearly(12, 31, 1),
        prov(
          'assumed',
          ['lwfStates', 'modelKnowledge'],
          'Confirm deduction from December wages and the due date.',
          'CalcGuru lists 31 July; others 31 January. Seeded 31 January.',
        ),
      ],
      contribution: [CONTRIBUTION, contributionProv],
    },
  }),
  seed({
    packKey: 'lwf',
    scope: inState('DL'),
    effectiveFrom: BASELINE,
    changeNote: 'Delhi LWF Act 1997: ₹0.75 / ₹2.25 per half-year.',
    fields: {
      applies: [
        bool(true),
        prov(
          'assumed',
          ['lwfStates'],
          'Confirm Delhi levies LWF on salaried staff.',
          'One source lists Delhi among states without an LWF levy; CalcGuru lists ₹0.75 / ₹2.25.',
        ),
      ],
      frequency: [text('half_yearly'), prov('assumed', ['lwfStates'], 'Confirm.')],
      employee_amount: [
        money('0.75'),
        prov('assumed', ['lwfStates'], 'Confirm ₹0.75 per half-year.'),
      ],
      employer_amount: [
        money('2.25'),
        prov('assumed', ['lwfStates'], 'Confirm ₹2.25 per half-year.'),
      ],
      coverage: [
        text(
          'Employees below the supervisory wage threshold (Act ₹1,600; Board reportedly ₹2,500).',
        ),
        prov(
          'assumed',
          ['lwfStates'],
          'Confirm the threshold; most salaried staff may be excluded.',
        ),
      ],
      due: [
        halfYearly(15),
        prov(
          'assumed',
          ['lwfStates'],
          'Confirm June / December deduction and 15 July / 15 January payment.',
          'Another source gives March and September.',
        ),
      ],
      contribution: [CONTRIBUTION, contributionProv],
    },
  }),
  seed({
    packKey: 'lwf',
    scope: inState('RJ'),
    effectiveFrom: BASELINE,
    changeNote: 'Rajasthan: no labour welfare fund levy.',
    fields: {
      applies: [
        bool(false),
        prov('secondary_only', ['lwfStates'], 'Confirm Rajasthan has no LWF Act / levy.'),
      ],
      frequency: [text('none'), prov('secondary_only', ['lwfStates'], 'Unused.')],
      employee_amount: [money('0'), prov('secondary_only', ['lwfStates'], 'Unused.')],
      employer_amount: [money('0'), prov('secondary_only', ['lwfStates'], 'Unused.')],
      coverage: [text('Not levied.'), prov('secondary_only', ['lwfStates'], 'Unused.')],
      due: [calendar([]), prov('secondary_only', ['lwfStates'], 'No dates.')],
      contribution: [CONTRIBUTION, contributionProv],
    },
  }),
];
