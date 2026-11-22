/*
 * Engine keys in words. The engine names its statutory lines with keys such as
 * `payroll.line.pf.employee`, its issues with stable codes, its explain blocks with short titles. A
 * line of a salary structure carries the structure's own label. Words are resolved here, in one place,
 * when something is shown; a stored result keeps what the engine produced. The names of the statutory
 * lines are the ones compensation's breakdown and the offer letter use. Anything unknown reads as a
 * neutral text, never as a key.
 */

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
export function lineWords(line: LineLike, formatMonth: (isoDate: string) => string): string {
  if (line.code.startsWith('arrears.') && line.labelKey === 'payroll.line.arrears') {
    const inner = line.labelParams?.line ?? '';
    const period = line.labelParams?.period ?? '';
    const innerWords = lineWords({ code: '', labelKey: inner }, formatMonth);
    return `Arrears for ${period ? formatMonth(period) : 'an earlier month'}: ${innerWords}`;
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

/** Words for the lines of a tax sheet. Unknown keys read as their last parts in plain letters, never as a key. */
export const TAX_LINE_WORDS: Record<string, string> = {
  'salary.current.projected': 'Salary for the year, this month and the months to come',
  'salary.previous': 'Salary earlier this year',
  'salary.previous_employers': 'Salary from earlier employers',
  standard_deduction: 'Standard deduction',
  taxable_income: 'Taxable income',
  slab_tax: 'Tax on the slabs',
  rebate: 'Rebate',
  surcharge: 'Surcharge',
  cess: 'Health and education cess',
  'tax.annual': 'Tax for the year',
  'tds.annual_tax': 'Tax for the year',
  'tds.deducted_previous': 'Tax already deducted this year',
  'tds.deducted_here': 'Tax deducted so far with this employer',
  'tds.remaining': 'Tax still to be deducted',
  'tds.instalment': 'This month’s share of it',
  'tds.one_off': 'Extra tax on one-off payments this month',
  'tds.this_period': 'Tax deducted this month',
  'exempt.hra': 'House rent allowance exemption',
  perquisite: 'Perquisite',
};

export function taxLineWords(key: string, labelKey: string): string {
  const exact = TAX_LINE_WORDS[key] ?? TAX_LINE_WORDS[labelKey.replace(/^tax\.sheet\./, '')];
  if (exact) return exact;
  const tail = key.split('.').slice(-2).join(' ').replace(/[_]+/g, ' ').trim();
  if (!tail) return 'Other item';
  return tail.charAt(0).toUpperCase() + tail.slice(1);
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
