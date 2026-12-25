/*
 * Engine keys in words. The engine names its statutory lines with keys such as
 * `payroll.line.pf.employee`, its issues with stable codes, its explain blocks with short titles. A
 * line of a salary structure carries the structure's own label. Words are resolved here, in one place,
 * when something is shown; a stored result keeps what the engine produced. The names of the statutory
 * lines are the ones compensation's breakdown and the offer letter use. Anything unknown reads as a
 * neutral text, never as a key.
 */

import type { ArrearsCause } from './arrears';

export const LINE_WORDS: Record<string, string> = {
  pf_employee: 'PF (employee)',
  pf_employer_total: 'PF (employer)',
  pf_eps: 'Pension (EPS)',
  pf_employer_epf: 'PF (employer EPF)',
  pf_edli: 'EDLI',
  pf_admin_share: 'PF admin charges',
  pf_voluntary: 'Voluntary PF',
  pf_admin: 'PF admin charges',
  esi_employee: 'ESI (employee)',
  esi_employer: 'ESI (employer)',
  pt_employee: 'Professional tax',
  tds: 'Income tax (TDS)',
  lwf_employee: 'Labour welfare fund (employee)',
  lwf_employer: 'Labour welfare fund (employer)',
  carried: 'Recovered from an earlier month',
  adjustment_negative_net: 'Adjustment so net pay is not negative',
};

export const NEUTRAL_LINE_WORDS = 'Other item';

/** The section headings of a calculation sheet. */
export const SECTION_WORDS: Record<string, string> = {
  earnings: 'Earnings',
  arrears: 'Arrears',
  late_loss_of_pay: 'Late loss of pay',
  loss_of_pay_taken_back: 'Loss of pay taken back',
  adjustments: 'Adjustments',
  employer: 'Paid by the employer',
  statutory: 'Statutory deductions',
  deductions: 'Deductions',
  recoveries: 'Recoveries',
};

export const ISSUE_WORDS: Record<string, string> = {
  INVALID_INPUT: 'Something in this person’s details is not valid.',
  INTERNAL_ERROR: 'The calculation failed for this person.',
  NOT_EMPLOYED_IN_PERIOD: 'Not employed during this period.',
  OPENING_PAY_MISSING:
    'Pay and tax of earlier months of this tax year are missing, so no pay was worked. Lock an earlier run that is still open, or add those months under Opening pay, then compute again.',
  OPENING_PAY_WITHHELD:
    'Pay brought in for earlier months could not be read by whoever calculated this run, so no pay was worked.',
  DECLARATION_WITHHELD:
    'Their tax declaration could not be read by whoever calculated this run, so no pay was worked.',
  NO_SALARY_FOR_PERIOD: 'There is no salary on record for the whole period.',
  STRUCTURE_INVALID: 'The salary structure is not valid.',
  STRUCTURE_EVALUATION_FAILED: 'The salary structure could not be worked out.',
  POLICY_FORMULA_INVALID: 'A payroll policy formula is not valid.',
  UNKNOWN_WAGE_CATEGORY: 'A pay component has a wage category the rules do not know.',
  MISSING_INPUT: 'Something the calculation needs is missing.',
  NO_RULE: 'No statutory rule is in force for this date.',
  NO_REGIME: 'The rules do not say which regime applies.',
  AMBIGUOUS_RULE: 'More than one rule applies; the rules must be corrected.',
  PIN_VERSION_MISSING: 'A rule version used before is no longer available.',
  RULE_EVALUATION_FAILED: 'A statutory rule could not be worked out.',
  RULE_UNVERIFIED: 'A rule used here is not yet verified.',
  LOP_EXCEEDS_PAYABLE_DAYS: 'Loss of pay is more than the days payable; pay is nil.',
  BELOW_MINIMUM_WAGE: 'Pay is below the minimum wage.',
  PT_ANNUAL_CAP_REACHED: 'Professional tax has reached its annual limit.',
  UNMAPPED_PACK_OUTPUT: 'A statutory charge has no line name yet.',
  STATUTORY_DEDUCTIONS_EXCEED_CAP: 'Statutory deductions exceed the allowed share of pay.',
  CARRIED_FORWARD: 'Part of a deduction is carried to the next month.',
  NEGATIVE_NET: 'Deductions are more than pay; the shortfall is carried forward.',
  TDS_NEGATIVE_CLAMPED: 'Tax already deducted is more than due; no tax this month.',
  TDS_SHORTFALL:
    'Pay this month cannot cover all the tax due; the rest stays due and is spread over any months left.',
  TDS_CARRY_IGNORED:
    'Tax carried from an earlier month is not deducted again; the year’s tax already includes it.',
  TAX_NIL_PAY_MONTH:
    'No pay in the locked run of a month shown; counted for tax as a month with no pay.',
  TAX_NO_PAY_GROUP:
    'The person was in no pay group for a month they were employed and rent is declared for it: nobody decided that month’s pay.',
  MISSING_HISTORY: 'Pay of an earlier month this change refers to is not on record.',
  HISTORY_IGNORED: 'An earlier month on record was not used.',
  HISTORY_BLOCKED: 'An earlier month on record could not be recalculated.',
  TAX_YEAR_MISMATCH: 'The year-to-date figures belong to another tax year.',
  TAX_REGIME_CHANGED: 'The tax regime changed during the year.',
  TAX_REGIME_CHANGE_NOT_ALLOWED: 'The tax regime cannot be changed after the year began.',
  TAX_UNKNOWN_HEAD: 'A declared tax saving is not one the rules know.',
  TAX_HISTORY_INCOMPLETE: 'Some earlier months of the tax year are not on record.',
  TAX_PROOFS_PENDING: 'Proofs of tax savings are still pending.',
  TAX_EXCESS_DEDUCTED: 'More tax was deducted earlier than is due.',
  // WP-39: payments after exit.
  EMPLOYED_IN_PERIOD: 'Employed during this period: pay them as a member, not after exit.',
  AFTER_EXIT_NOTHING_TO_PAY: 'Nothing is left to pay after deductions: leave this person out.',
  AFTER_EXIT_TAX_TAKES_ALL:
    'Tax still due for the year takes the whole payment: check the earlier pay and tax of the year before paying.',
  TAX_NO_PAN: 'No PAN on record: tax is deducted at the higher rate the rules set.',
};

export function issueWords(code: string): string {
  return ISSUE_WORDS[code] ?? 'Something needs a look.';
}

/**
 * The key an engine label stands for (`payroll.line.pf.employee` → `pf_employee`), or null for a
 * structure's own label, which is already words.
 */
export function engineKeyOf(label: string): string | null {
  if (!/^payroll\./.test(label)) return null;
  return label.replace(/^payroll\.line\./, '').replace(/\./g, '_');
}

export interface LineLike {
  code: string;
  labelKey: string;
  labelParams?: Readonly<Record<string, string>>;
}

/** What a line is called: its own label, or the engine line's name, or a neutral text. Arrears name the line they correct. */
export function lineWords(
  line: LineLike,
  formatMonth: (isoDate: string) => string,
  cause: ArrearsCause = 'revision',
): string {
  if (line.code.startsWith('arrears.') && line.labelKey === 'payroll.line.arrears') {
    const inner = line.labelParams?.line ?? '';
    const period = line.labelParams?.period ?? '';
    const innerWords = lineWords({ code: '', labelKey: inner }, formatMonth);
    const month = period ? formatMonth(period) : 'an earlier month';
    // Late loss of pay is not arrears to a reader; a pay revision keeps the word.
    if (cause === 'late_lop') return `Late loss of pay for ${month}: ${innerWords}`;
    if (cause === 'reversal') return `Loss of pay taken back for ${month}: ${innerWords}`;
    return `Arrears for ${month}: ${innerWords}`;
  }
  const key = engineKeyOf(line.labelKey);
  if (key === null)
    return line.labelKey.startsWith('payroll.') ? NEUTRAL_LINE_WORDS : line.labelKey;
  return LINE_WORDS[key] ?? NEUTRAL_LINE_WORDS;
}

/** Titles of the engine's explain blocks. */
export const BLOCK_WORDS: Record<string, string> = {
  prorate: 'Pay for the days payable',
  apportion_wage: 'Wages split by the days each rule applied',
  apportion_contribution: 'Contribution split by the days each rule applied',
  tds_instalment: 'Income tax for this month',
  voluntary_pf: 'Voluntary PF',
  arrears: 'Arrears: what it should have been less what was paid',
};

export function blockWords(title: string): string {
  if (BLOCK_WORDS[title]) return BLOCK_WORDS[title]!;
  if (title.startsWith('formula:')) return 'How the rule works it out';
  if (title.startsWith('component:')) return 'How this component is worked out';
  return 'How it was worked out';
}

/** The income-tax law a tax sheet was worked under, in words. */
export const LAW_WORDS: Record<string, string> = {
  it_act_1961: 'Income-tax Act, 1961',
  it_act_2025: 'Income-tax Act, 2025',
};

export function lawWords(law: string): string {
  return LAW_WORDS[law] ?? 'the income-tax law in force';
}

/** The deduction heads of the income tax pack (`claim_<head>`), in words. */
export const DEDUCTION_HEAD_WORDS: Record<string, string> = {
  investments: 'Tax-saving investments',
  pension_fund: 'Pension fund',
  nps_employee: 'NPS (own contribution)',
  nps_additional: 'NPS (additional)',
  nps_employer: 'NPS (employer’s contribution)',
  health_self: 'Health insurance (self and family)',
  health_parents: 'Health insurance (parents)',
  education_loan_interest: 'Education loan interest',
  donations: 'Donations',
  deposit_interest: 'Interest on savings deposits',
};

/**
 * Words for the lines of a tax sheet, by the calculator's label key without its `tax.sheet.` prefix.
 * A key with no words reads as a neutral text (never a humanised key) and fails the test that lists
 * every key the calculator can emit, so a new line gets its words before it ships.
 */
export const TAX_SHEET_WORDS: Record<string, string> = {
  'salary.current.ytd': 'Salary paid earlier this year',
  'salary.current.this_period': 'Salary this month',
  'salary.current.projected': 'Salary for the months still to come',
  'salary.current.one_off': 'One-off pay this month',
  perquisite: 'Perquisite',
  'perquisite.motor_car': 'Car provided by the employer',
  'salary.previous_employer': 'Salary from earlier employers',
  'salary.gross': 'Gross salary',
  'exempt.hra': 'House rent allowance exempt from tax',
  'exempt.allowances': 'Allowances exempt from tax',
  'deduction.professional_tax': 'Professional tax',
  'salary.net': 'Net salary',
  'deduction.standard': 'Standard deduction',
  'income.house_property': 'Income from house property',
  'income.other_sources': 'Income from other sources',
  'deduction.pre_limited': 'Deductions already limited',
  'deduction.total': 'Total deductions claimed',
  'income.taxable': 'Taxable income',
  'tax.slab': 'Tax on the slabs',
  'tax.rebate': 'Rebate',
  'tax.surcharge': 'Surcharge',
  'tax.cess': 'Health and education cess',
  'tax.total': 'Total tax',
  'tax.relief': 'Relief on arrears',
  'tax.annual': 'Tax for the year',
  'tds.annual_tax': 'Tax for the year',
  'tds.deducted_here': 'Tax already deducted this year',
  'tds.deducted_previous': 'Tax deducted by earlier employers',
  'tds.remaining': 'Tax still to be deducted',
  'tds.instalment': 'This month’s share of it',
  'tds.one_off': 'Extra tax on one-off pay this month',
  'tds.this_period': 'Tax to deduct this month',
  // WP-39: a payment after exit with no PAN on record.
  'tds.no_pan': 'Tax deducted: no PAN on record',
  ...Object.fromEntries(
    Object.entries(DEDUCTION_HEAD_WORDS).map(([head, words]) => [`deduction.${head}`, words]),
  ),
};

export function taxLineWords(key: string, labelKey: string): string {
  const fromLabel = labelKey.startsWith('tax.sheet.') ? labelKey.slice('tax.sheet.'.length) : null;
  return (
    (fromLabel !== null ? TAX_SHEET_WORDS[fromLabel] : undefined) ??
    TAX_SHEET_WORDS[key] ??
    NEUTRAL_LINE_WORDS
  );
}

export interface StepLike {
  readonly depth: number;
  readonly text: string;
  readonly value: string;
}

export function formatExplainSteps(
  steps: readonly StepLike[],
): { depth: number; text: string; value: string }[] {
  return steps.map((s) => ({ depth: s.depth, text: s.text, value: s.value }));
}
