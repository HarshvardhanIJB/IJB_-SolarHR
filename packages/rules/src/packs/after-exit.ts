/**
 * `after_exit_payments` — an amount paid through payroll after the person's employment ended
 * (WP-39): a statutory bonus or ex-gratia of a year they worked in, later arrears, an incentive, a
 * refund. Whether each contribution and levy is worked out on such a payment, and how tax is
 * deducted when the payee has no PAN on record.
 *
 * The payroll engine reads these only in its explicit after-exit mode: a regular member never
 * reads them. Where a setting says a levy applies, the engine works it out exactly as for a month
 * of employment, on the wage bases `wages_definition` gives for the payment's own categories (a
 * statutory bonus counts in the categories the definition names, the 50 % add-back included).
 *
 * Its own pack and not new fields of `pf`, `esi`, `professional_tax`, `lwf` and `income_tax`:
 * a stored version must carry every field of its pack, and the rules seed never changes a stored
 * version, so adding a field to those packs would leave every database seeded before this one with
 * versions its own pack refuses ("a changed shape needs a new pack key", rules-admin seed).
 *
 * Every value is a demo value, assumed and unverified: the consultant decides each (SIGNOFF.md).
 */
import type { PackDefinition } from '../model';
import { prov } from './provenance';
import { BASELINE, IN, bool, formula, rate, seed, text, type Seeded } from './seed';

export const afterExitPaymentsPack: PackDefinition = {
  key: 'after_exit_payments',
  label: 'Payments made after leaving',
  description:
    'Which contributions and levies apply to an amount paid through payroll after the person has left (a bonus, arrears, an incentive), and the tax deducted when the payee has no PAN on record.',
  regimeAware: false,
  fields: [
    {
      name: 'pf_applies',
      kind: 'boolean',
      label: 'Provident fund is worked out on a payment made after the person left',
    },
    {
      name: 'esi_applies',
      kind: 'boolean',
      label: 'ESI is worked out on a payment made after the person left',
    },
    {
      name: 'professional_tax_applies',
      kind: 'boolean',
      label: 'Professional tax is deducted from a payment made after the person left',
    },
    {
      name: 'lwf_applies',
      kind: 'boolean',
      label: 'Labour welfare fund is deducted from a payment made after the person left',
    },
    {
      name: 'missing_pan_section',
      kind: 'text',
      label: 'Law reference for deducting tax from a payee with no PAN',
    },
    {
      name: 'missing_pan_rate',
      kind: 'rate',
      label: 'Lowest rate of tax deducted when the payee has no PAN',
    },
    {
      name: 'missing_pan_tds',
      kind: 'formula',
      result: 'money',
      variables: [
        { name: 'computed_tds', type: 'money' },
        { name: 'taxable_payment', type: 'money' },
        { name: 'annual_tax', type: 'money' },
      ],
    },
  ],
};

const NOT_APPLIED =
  'Demo value (assumed): not applied, because the payment falls in a month after the last day of employment, for which no contribution or deduction month exists.';

const shared = {
  pf_applies: [
    bool(false),
    prov(
      'assumed',
      ['modelKnowledge'],
      'Decide whether PF contributions are due on an amount paid after the member left (for the months it relates to, as arrears usually are), and on which wages: under the Code a statutory bonus paid on its own exceeds the 50 % exclusion cap, so the add-back would make half of it PF wages.',
      NOT_APPLIED,
    ),
  ],
  esi_applies: [
    bool(false),
    prov(
      'assumed',
      ['modelKnowledge'],
      'Decide whether ESI contributions are due on an amount paid after the employee left, and for which contribution period.',
      NOT_APPLIED,
    ),
  ],
  professional_tax_applies: [
    bool(false),
    prov(
      'assumed',
      ['modelKnowledge'],
      'Decide, per state, whether professional tax is deducted from an amount paid to a former employee in a month they were not employed.',
      NOT_APPLIED,
    ),
  ],
  lwf_applies: [
    bool(false),
    prov(
      'assumed',
      ['modelKnowledge'],
      'Decide, per state, whether the labour welfare fund is deducted from an amount paid to a former employee (states deduct from employees on the register on the deduction date).',
      NOT_APPLIED,
    ),
  ],
  missing_pan_rate: [
    rate('20'),
    prov(
      'assumed',
      ['modelKnowledge'],
      'Confirm the lowest rate when the payee has no PAN (20 % under s.206AA of the 1961 Act) and its 2025-Act counterpart.',
    ),
  ],
  missing_pan_tds: [
    formula(
      'if(annual_tax <= ₹0, computed_tds, max(computed_tds, round_rupee(taxable_payment * after_exit_payments.missing_pan_rate)))',
    ),
    prov(
      'assumed',
      ['modelKnowledge'],
      'Confirm: with no PAN, tax is deducted at the higher of the worked-out tax and the rate on the taxable payment, but nothing when the year’s income is below the taxable limit (no tax for the year); rounded to the rupee. ASSUMPTION to decide: the rate applies even when the year’s tax was already deducted in full, so it can take more than the tax due, and payroll has no refund path for the excess.',
      'For salary the instruction speaks of the average rate of tax for the year or 20 %, whichever is higher; on a single payment after exit the worked-out tax is that payment’s tax. No source was reached in the WP-39 session.',
    ),
  ],
} as const;

export const afterExitPaymentsVersions: Seeded[] = [
  seed({
    packKey: 'after_exit_payments',
    scope: IN,
    effectiveFrom: BASELINE,
    effectiveTo: '2026-03-31',
    changeNote:
      'Payments after leaving (WP-39): demo settings, unverified; Income-tax Act 1961 s.206AA for a payee with no PAN.',
    fields: {
      missing_pan_section: [
        text('206AA'),
        prov('assumed', ['modelKnowledge'], 'Confirm the section reference.'),
      ],
      ...shared,
    },
  }),
  seed({
    packKey: 'after_exit_payments',
    scope: IN,
    effectiveFrom: '2026-04-01',
    changeNote:
      'Payments after leaving (WP-39): demo settings, unverified; Income-tax Act 2025 reference for a payee with no PAN to confirm.',
    fields: {
      missing_pan_section: [
        text(''),
        prov(
          'assumed',
          ['modelKnowledge'],
          'Enter the 2025-Act reference for deducting tax from a payee with no PAN (not found in the WP-39 session).',
        ),
      ],
      ...shared,
    },
  }),
];
