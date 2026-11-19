/**
 * `tds_calendar` (salary TDS deposit, quarterly statement, annual certificate; forms are data)
 * and `statutory_calendar` (PF, ESI, bonus). Professional tax and LWF dates live in the `due`
 * field of their own state packs, so a state change does not require repeating central dates.
 *
 * Due dates are calendar dates: the engine does not move them for holidays or weekends.
 * The period month decides the version: March 2026 TDS (1961 Act) is due 30 Apr 2026 under the
 * 1961 version even though the 2025 Act is in force by then.
 */
import type { PackDefinition } from '../model';
import { prov } from './provenance';
import { BASELINE, IN, calendar, seed, text, type Seeded } from './seed';

export const tdsCalendarPack: PackDefinition = {
  key: 'tds_calendar',
  label: 'Salary TDS calendar',
  regimeAware: false,
  fields: [
    { name: 'law', kind: 'text', options: ['it_act_1961', 'it_act_2025'] },
    { name: 'annual_certificate_form', kind: 'text' },
    { name: 'quarterly_statement_form', kind: 'text' },
    { name: 'declaration_form', kind: 'text', label: 'Employee declaration of claims (WP-35)' },
    {
      name: 'previous_employer_form',
      kind: 'text',
      label: 'Employee statement of salary from a previous employer (WP-35)',
    },
    {
      name: 'due',
      kind: 'calendar',
      label: 'Entries: deposit, quarterly_statement, annual_certificate',
    },
  ],
};

export const statutoryCalendarPack: PackDefinition = {
  key: 'statutory_calendar',
  label: 'Statutory due dates (PF, ESI, bonus)',
  regimeAware: false,
  fields: [
    {
      name: 'due',
      kind: 'calendar',
      label: 'Entries: pf_payment, pf_return, esi_payment, bonus_payment',
    },
  ],
};

const TDS_DUE = calendar([
  {
    id: 'deposit',
    label: 'Deposit salary TDS',
    day: 7,
    monthOffset: 1,
    overrides: [{ month: 3, day: 30, monthOffset: 1 }],
  },
  {
    id: 'quarterly_statement',
    label: 'Quarterly salary TDS statement',
    months: [6, 9, 12, 3],
    day: 31,
    monthOffset: 1,
    overrides: [{ month: 3, day: 31, monthOffset: 2 }],
  },
  {
    id: 'annual_certificate',
    label: 'Issue annual salary TDS certificate',
    months: [3],
    day: 15,
    monthOffset: 3,
  },
]);

export const tdsCalendarVersions: Seeded[] = [
  seed({
    packKey: 'tds_calendar',
    scope: IN,
    effectiveFrom: BASELINE,
    effectiveTo: '2026-03-31',
    changeNote: 'Income-tax Rules 1962: rr.30, 31, 31A (periods up to March 2026).',
    fields: {
      law: [text('it_act_1961'), prov('assumed', ['catalogue'], 'Confirm.')],
      annual_certificate_form: [
        text('Form 16'),
        prov(
          'secondary_only',
          ['itForms2025'],
          'Confirm Form 16 is still issued for FY 2025-26 (by 15 June 2026).',
        ),
      ],
      quarterly_statement_form: [
        text('Form 24Q'),
        prov('secondary_only', ['itForms2025'], 'Confirm Form 24Q for quarters up to March 2026.'),
      ],
      declaration_form: [
        text('Form 12BB'),
        prov(
          'assumed',
          ['modelKnowledge'],
          'Confirm Form 12BB (rule 26C) for claims declared for tax years up to 2025-26.',
        ),
      ],
      previous_employer_form: [
        text('Form 12B'),
        prov(
          'assumed',
          ['modelKnowledge'],
          'Confirm Form 12B (rule 26A) for salary from a previous employer up to 2025-26.',
        ),
      ],
      due: [
        TDS_DUE,
        prov(
          'assumed',
          ['catalogue', 'modelKnowledge'],
          'Confirm deposit by the 7th of the next month (30 April for March), statements by 31 Jul / 31 Oct / 31 Jan / 31 May, certificate by 15 June.',
        ),
      ],
    },
  }),
  seed({
    packKey: 'tds_calendar',
    scope: IN,
    effectiveFrom: '2026-04-01',
    changeNote:
      'Income-tax Act 2025 / Income-tax Rules 2026: s.392 TDS; Form 130 certificate (r.215), Form 138 statement (r.219).',
    fields: {
      law: [text('it_act_2025'), prov('secondary_only', ['itForms2025'], 'Confirm.')],
      annual_certificate_form: [
        text('Form 130'),
        prov(
          'secondary_only',
          ['itForms2025', 'catalogue'],
          'Confirm Form 130 (r.215 Income-tax Rules 2026) replaces Form 16 from tax year 2026-27.',
          'COMPLIANCE.md flagged Form 130/138 as “named in one source — verify”.',
        ),
      ],
      quarterly_statement_form: [
        text('Form 138'),
        prov(
          'secondary_only',
          ['itForms2025', 'catalogue'],
          'Confirm Form 138 (r.219) replaces Form 24Q.',
        ),
      ],
      declaration_form: [
        text(''),
        prov(
          'assumed',
          ['itBill2025Passed'],
          'Name the Income-tax Rules 2026 form for claims under s.392(5)(b) (replacing Form 12BB).',
          'Not located in any source read; left empty rather than guessed.',
        ),
      ],
      previous_employer_form: [
        text(''),
        prov(
          'assumed',
          ['itBill2025Passed'],
          'Name the Income-tax Rules 2026 form for particulars under s.392(4)(a)(i) (replacing Form 12B).',
          'Not located in any source read; left empty rather than guessed.',
        ),
      ],
      due: [
        TDS_DUE,
        prov(
          'secondary_only',
          ['itForms2025'],
          'Confirm the 2026 Rules keep the same dates (quarterly dates seen in a secondary table; the 7th-of-month deposit only in a payroll vendor flowchart).',
        ),
      ],
    },
  }),
];

export const statutoryCalendarVersions: Seeded[] = [
  seed({
    packKey: 'statutory_calendar',
    scope: IN,
    effectiveFrom: BASELINE,
    changeNote:
      'Central due dates: PF and ESI by the 15th of the next month; bonus within 8 months of a March year end.',
    fields: {
      due: [
        calendar([
          {
            id: 'pf_payment',
            label: 'Pay PF, EPS, EDLI and admin charges',
            day: 15,
            monthOffset: 1,
          },
          { id: 'pf_return', label: 'File PF ECR', day: 15, monthOffset: 1 },
          { id: 'esi_payment', label: 'Pay ESI contributions', day: 15, monthOffset: 1 },
          {
            id: 'bonus_payment',
            label: 'Pay statutory bonus (accounting year ending March)',
            months: [3],
            day: 30,
            monthOffset: 8,
          },
        ]),
        prov(
          'secondary_only',
          ['pfFaq', 'catalogue'],
          'Confirm PF/ECR and ESI by the 15th of the next month under the SS Code schemes and rules, and bonus by 30 November for a March year end.',
          'KPMG (EPFO FAQ): September 2026 ECR due 15 October 2026. ESI and bonus dates are from the catalogue only.',
        ),
      ],
    },
  }),
];
