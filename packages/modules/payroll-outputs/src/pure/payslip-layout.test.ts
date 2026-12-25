import { describe, expect, it } from 'vitest';
// main's payslip renderer, verbatim, which the default layout must print exactly. When main changes
// the payslip, refresh it in one step and never edit it by hand:
//   git show origin/main:packages/modules/payroll-outputs/src/pure/payslip-html.ts \
//     > packages/modules/payroll-outputs/src/pure/payslip-html.frozen.ts
import { payslipBody as before } from './payslip-html.frozen';
import { SAMPLE_LINES, sampleSlip, sampleSource } from './layout-fixtures';
import {
  DEFAULT_PAYSLIP_LAYOUT,
  inWords,
  money,
  parseDocumentLayout,
  unaddedLeave,
  unmappedCodes,
  type LineRow,
  type PayslipLayout,
} from './layout-model';
import { roundingGaps } from './rounding';
import { assemblePayslip, type PayslipData } from './payslip';
import { payslipBody, slipTitle } from './payslip-html';

const row = (label: string, lines: string[], more: Partial<LineRow> = {}): LineRow => ({
  label,
  lines,
  other: false,
  always: true,
  empty: 'zero',
  decimals: 0,
  ...more,
});

/** The layout the company described: every label and row of it is set as data. */
function targetLayout(): PayslipLayout {
  const two = (a: [PayslipLayout['header'][0][0]['source'], string], b: typeof a, empty = '') => [
    { source: a[0], label: a[1], empty: '' },
    { source: b[0], label: b[1], empty },
  ];
  return {
    ...DEFAULT_PAYSLIP_LAYOUT,
    rulesNote: undefined,
    design: 'boxed',
    title: 'PAYSLIP: {month}-{year}',
    frame: 'logo',
    headerHeading: 'Employee Details',
    header: [
      [{ source: 'titledName', label: 'Employee Name', empty: '' }],
      [{ source: 'employer', label: 'Employer Name', empty: '' }],
      two(['employeeCode', 'Employee Code'], ['daysInMonth', 'Days in Month']),
      two(['designation', 'Designation'], ['presentDays', 'Present Days']),
      two(['uan', 'UAN Number'], ['arrearDays', 'Arrear days']),
      [
        { source: 'esic', label: 'ESIC Number', empty: 'NA' },
        { source: 'weeklyOffs', label: 'Weekly Off', empty: '' },
      ],
      two(['pan', 'PAN Number'], ['location', 'Location']),
    ],
    amountHeading: 'Amount',
    earnings: [
      row('Basic + DA', ['earning.basic', 'earning.da']),
      row('House Rent Allowance', ['earning.hra']),
      row('Conveyance Allowance', ['earning.conveyance']),
      row('Child Edu. Allowance', ['earning.child_education']),
      row('LTA Allowance', ['earning.lta']),
      row('Telephone/Internet Allow.', ['earning.telephone', 'earning.internet']),
      row('Special Allowance', ['earning.special']),
      row('Bonus (Statutory)', ['earning.bonus_statutory']),
      row('Business Visit Allowance', ['earning.business_visit'], { empty: 'blank' }),
    ],
    deductions: [
      row('PF Contribution', ['pf.employee', 'pf.voluntary']),
      row('ESIC Contribution', ['esi.employee']),
      row('Professional Tax', ['pt.employee']),
      row('Mediclaim', ['deduction.mediclaim']),
      row('Income Tax', ['tds']),
      row('Others', [], { other: true }),
    ],
    gross: { label: 'Gross Salary (A)', decimals: 0 },
    totalDeductions: { label: 'Total Deductions (B)', decimals: 0 },
    net: { label: 'Net Salary (A-B)', decimals: 0 },
    symbol: false,
    words: { show: true, label: 'In words', style: 'rupees_first' },
    leave: [
      { label: 'Opening leave Balance', types: ['EL', 'CL', 'CO'], measure: 'opening' },
      { label: 'EL', types: ['EL'], measure: 'opening' },
      { label: 'Consumed', types: ['EL'], measure: 'taken' },
      { label: 'CL', types: ['CL'], measure: 'opening' },
      { label: 'Consumed', types: ['CL'], measure: 'taken' },
      { label: 'Comp off', types: ['CO'], measure: 'opening' },
      { label: 'Consumed', types: ['CO'], measure: 'taken' },
      { label: 'Closing leave Balance', types: ['EL', 'CL', 'CO'], measure: 'closing' },
    ],
    sections: { ytd: false, employer: false, tax: false, notes: false, bank: false },
  };
}

/** The text a reader sees, cell by cell. */
const text = (html: string) =>
  html
    .replace(/<style>[\s\S]*?<\/style>/g, '')
    .replace(/<\/(td|th|tr|div|p|h2)>/g, ' | ')
    .replace(/<[^>]+>/g, '')
    .replace(/(\s*\|\s*)+/g, ' | ')
    .replace(/\s+/g, ' ')
    .trim();

const variants = (): Record<string, PayslipData> => {
  const tax = {
    regime: 'new',
    taxYear: '2026-27',
    taxableIncome: 90_000_000n,
    taxForYear: 3_000_000n,
    deductedSoFar: 1_500_000n,
    thisPeriod: 250_000n,
  };
  const full = assemblePayslip({
    ...sampleSource(),
    tax,
    unverifiedRules: ['Provident fund'],
    carried: [{ label: 'Laptop instalment', taken: 100n, carried: 200n, reason: 'DEDUCTION_CAP' }],
  });
  return {
    plain: sampleSlip(),
    full,
    released: assemblePayslip({
      ...sampleSource(),
      kind: 'supplementary',
      releasedFrom: '2026-10-01',
    }),
    afterExit: assemblePayslip({ ...sampleSource(), afterExit: { exitDate: '2026-09-30' } }),
    noBank: assemblePayslip({ ...sampleSource(), bank: null, days: null }),
  };
};

describe('the default payslip layout', () => {
  // The differences from before are the two that fit it on a page: the rules not yet verified are
  // counted, and the whole slip prints a little smaller with its rows closer.
  const counted = (html: string) =>
    html.replace(
      /<p>A rule used in this calculation is not yet verified: [^<]*?\. Payroll/,
      '<p>1 rule used in this calculation is not yet verified. Payroll',
    );
  const smaller = (html: string) =>
    html.replace('</style>\n<div class="slip">', '</style><style>FIT</style>\n<div class="slip">');
  const fitted = (html: string) =>
    html.replace(/<style>\.slip\{zoom:0\.88\}[^<]*<\/style>/, '<style>FIT</style>');
  it.each(Object.entries(variants()))('prints %s exactly as before', (_name, slip) => {
    const asBefore = { ...DEFAULT_PAYSLIP_LAYOUT, rulesNote: undefined, scale: undefined };
    expect(payslipBody(slip, asBefore)).toBe(before(slip));
    expect(fitted(payslipBody(slip, DEFAULT_PAYSLIP_LAYOUT))).toBe(smaller(counted(before(slip))));
    expect(fitted(payslipBody(slip))).toBe(smaller(counted(before(slip))));
  });
  it('places the note about unverified rules, and counts or lists them', () => {
    const slip = assemblePayslip({
      ...sampleSource(),
      unverifiedRules: ['Alpha rule', 'Beta rule'],
    });
    const drawn = (rulesNote: PayslipLayout['rulesNote'], notes = false) =>
      text(
        payslipBody(slip, {
          ...targetLayout(),
          sections: { ...targetLayout().sections, notes },
          rulesNote,
        }),
      );
    expect(drawn(undefined)).not.toContain('not yet verified');
    expect(drawn(undefined, true)).toContain('not yet verified: Alpha rule, Beta rule.');
    const count = '2 rules used in this calculation are not yet verified.';
    expect(drawn({ at: 'foot', as: 'count' })).toContain(count);
    expect(drawn({ at: 'foot', as: 'count' })).not.toContain('Alpha rule');
    const under = drawn({ at: 'under_net', as: 'count' });
    // Under the net pay's words, above the leave strip.
    expect(under.indexOf('In words')).toBeLessThan(under.indexOf(count));
    expect(under.indexOf(count)).toBeLessThan(under.indexOf('Opening leave Balance'));
  });
  it('is a valid layout', () => {
    expect(parseDocumentLayout('payslip', DEFAULT_PAYSLIP_LAYOUT)).toEqual(DEFAULT_PAYSLIP_LAYOUT);
  });
});

describe('a company’s boxed payslip', () => {
  const layout = parseDocumentLayout('payslip', targetLayout());
  const slip = sampleSlip();

  it('prints the company’s fields, rows, totals, words and leave strip, in order', () => {
    expect(text(payslipBody(slip, layout))).toBe(
      [
        'PAYSLIP: October-2026',
        'Employee Details',
        'Employee Name: Dr. Sample Person',
        'Employer Name: Sample Works Private Limited',
        'Employee Code | S001 | Days in Month | 31',
        'Designation | Site Engineer | Present Days | 24.5',
        'UAN Number | XXXXXXXX4321 | Arrear days | 1',
        'ESIC Number | NA | Weekly Off | 5',
        'PAN Number | XXXXXX123X | Location | Pune',
        'Earnings | Amount | Deductions | Amount',
        'Basic + DA | 32,000 | PF Contribution | 1,800',
        'House Rent Allowance | 12,000 | ESIC Contribution | 0',
        'Conveyance Allowance | 1,600 | Professional Tax | 200',
        'Child Edu. Allowance | 0 | Mediclaim | 0',
        'LTA Allowance | 0 | Income Tax | 2,500',
        'Telephone/Internet Allow. | 0 | Others | 1,000',
        'Special Allowance | 8,400',
        'Bonus (Statutory) | 0',
        'Business Visit Allowance',
        'Gross Salary (A) | 54,000 | Total Deductions (B) | 5,500',
        'Net Salary (A-B) | 48,500',
        'In words Rupees Forty-Eight Thousand Five Hundred Only',
        'Opening leave Balance | EL | Consumed | CL | Consumed | Comp off | Consumed | Closing leave Balance',
        '17 | 12 | 1 | 4 | 0.5 | 1 | 0 | 17',
      ].join(' | ') + ' |',
    );
  });

  it('has none of the sections it switched off', () => {
    const shown = text(payslipBody(slip, layout));
    for (const word of ['Year to date', 'Paid by the employer', 'Income tax summary', 'Paid on'])
      expect(shown).not.toContain(word);
    expect(shown).not.toContain('computer-generated');
  });

  it('never loses a line no row names: it prints in the other row', () => {
    const lines = [
      ...SAMPLE_LINES,
      {
        code: 'earning.night_shift',
        section: 'earnings',
        effect: 'earning' as const,
        label: 'Night shift',
        amount: 70_000n,
        forPeriod: null,
      },
    ];
    const shown = text(payslipBody(sampleSlip(lines), layout));
    // The earnings side has no "other" row of the company's: one is added.
    expect(shown).toContain('Other earnings | 700');
    expect(shown).toContain('Gross Salary (A) | 54,700');
    expect(
      unmappedCodes(
        layout.earnings,
        lines.filter((l) => l.effect === 'earning').map((l) => l.code),
      ),
    ).toEqual(['earning.night_shift']);
  });

  it('takes an arrears line into the row that names it, whatever month it is for', () => {
    const arrears = {
      code: 'arrears.2026-08-01.earning.basic',
      section: 'arrears',
      effect: 'earning' as const,
      label: 'Arrears: Basic',
      amount: 50_000n,
      forPeriod: '2026-08-01',
    };
    const withRow = {
      ...layout,
      earnings: layout.earnings.map((r, i) =>
        i === 0 ? { ...r, lines: [...r.lines, 'arrears.earning.basic'] } : r,
      ),
    };
    expect(text(payslipBody(sampleSlip([...SAMPLE_LINES, arrears]), withRow))).toContain(
      'Basic + DA | 32,500',
    );
  });

  it('masks identifiers unless the full values are given', () => {
    expect(payslipBody(slip, layout)).toContain('XXXXXX123X');
    const shown = text(payslipBody(slip, layout, { pan: 'ABCPE1234F', uan: '100200300400' }));
    expect(shown).toContain('PAN Number | ABCPE1234F');
    expect(shown).toContain('UAN Number | 100200300400');
    expect(shown).not.toContain('XXXXXX123X');
  });

  it('says when a slip is not the month’s own', () => {
    expect(slipTitle(slip, layout)).toBe('PAYSLIP: October-2026');
    expect(slipTitle({ ...slip, kind: 'off_cycle' }, layout)).toBe(
      'PAYSLIP: October-2026 (Off-cycle payslip)',
    );
    expect(slipTitle({ ...slip, releasedFrom: '2026-10-01' }, layout)).toBe(
      'PAYSLIP: October-2026 (held pay released)',
    );
  });
});

describe('a strip with a column for what was credited', () => {
  const column = (label: string, measure: 'opening' | 'credited' | 'taken' | 'closing') => ({
    label,
    types: ['EL'],
    measure,
  });
  const strip = [column('Start', 'opening'), column('Used', 'taken'), column('End', 'closing')];
  const added = [strip[0]!, column('Added', 'credited'), strip[1]!, strip[2]!];

  it('adds up across: start, added, used, end', () => {
    const layout = parseDocumentLayout('payslip', { ...targetLayout(), leave: added });
    expect(text(payslipBody(sampleSlip(), layout))).toContain(
      'Start | Added | Used | End | 12 | 1.5 | 1 | 12.5',
    );
  });

  it('is named where it is left out and the type is credited, and not otherwise', () => {
    expect(unaddedLeave(strip, ['EL', 'CL'])).toEqual(['EL']);
    expect(unaddedLeave(added, ['EL'])).toEqual([]);
    // A type that is never credited adds up without the column.
    expect(unaddedLeave(strip, [])).toEqual([]);
    // With no start to add from, there is nothing to add up.
    expect(unaddedLeave(strip.slice(1), ['EL'])).toEqual([]);
    // The company's own strip has no such column, and stays as it is.
    expect(unaddedLeave(targetLayout().leave, ['EL'])).toEqual(['EL']);
  });
});

describe('rounding', () => {
  const layout = parseDocumentLayout('payslip', targetLayout());
  it('warns, with the difference, when whole-rupee rows need not add to the printed total', () => {
    const exact = {
      ...layout,
      earnings: layout.earnings.map((r) => ({ ...r, decimals: 2 as const })),
      deductions: layout.deductions.map((r) => ({ ...r, decimals: 2 as const })),
      gross: { ...layout.gross, decimals: 2 as const },
      totalDeductions: { ...layout.totalDeductions, decimals: 2 as const },
      net: { ...layout.net, decimals: 2 as const },
    };
    expect(roundingGaps(exact, exact)).toEqual([]);
    const gross = roundingGaps(layout, layout).find((g) => g.total === 'Gross Salary (A)')!;
    // Rows of .40 lose what the total keeps.
    expect(gross.printed - gross.rows).toBeGreaterThan(0n);
    expect(gross.printed % 100n).toBe(0n);
  });
});

describe('printed money', () => {
  it('rounds half a rupee away from zero and keeps paise when asked', () => {
    expect(money(150n, 0, false)).toBe('2');
    expect(money(-150n, 0, false)).toBe('-2');
    expect(money(149n, 0, false)).toBe('1');
    expect(money(12_345_678n, 2, true)).toBe('₹1,23,456.78');
  });
  it('writes the words to the precision of the figure, in each style', () => {
    expect(inWords(12_350n, 'rupees_first', 0)).toBe('Rupees One Hundred Twenty-Four Only');
    expect(inWords(12_350n, 'rupees_last', 2)).toBe(
      'One Hundred Twenty-Three and Fifty Paise Rupees Only',
    );
    expect(inWords(-500n, 'bare', 2)).toBe('Minus Five Only');
  });
});
