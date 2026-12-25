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
    title: 'WAGE NOTE: {month}-{year}',
    frame: 'logo',
    headerHeading: 'Person in brief',
    header: [
      [{ source: 'titledName', label: 'Worker’s name', empty: '' }],
      [{ source: 'employer', label: 'Paying office', empty: '' }],
      two(['employeeCode', 'Worker number'], ['daysInMonth', 'Calendar days']),
      two(['designation', 'Post held'], ['presentDays', 'Days worked']),
      two(['uan', 'Fund number'], ['arrearDays', 'Back-paid days']),
      [
        { source: 'esic', label: 'Cover number', empty: 'NA' },
        { source: 'weeklyOffs', label: 'Rest days', empty: '' },
      ],
      two(['pan', 'Tax number'], ['location', 'Based at']),
    ],
    earningsHeading: 'Paid for',
    deductionsHeading: 'Held back',
    amountHeading: 'Rupees',
    earnings: [
      row('Base + index pay', ['earning.basic', 'earning.da']),
      row('Rented home top-up', ['earning.hra']),
      row('Commute top-up', ['earning.conveyance']),
      row('Schooling help (kids)', ['earning.child_education']),
      row('Home-visit fare', ['earning.lta']),
      row('Phone and data repayment', ['earning.telephone', 'earning.internet']),
      row('Flexible top-up', ['earning.special']),
      row('Yearly bonus (law)', ['earning.bonus_statutory']),
      row('Away-day payment', ['earning.business_visit'], { empty: 'blank' }),
    ],
    deductions: [
      row('Retirement saving', ['pf.employee', 'pf.voluntary']),
      row('State health cover', ['esi.employee']),
      row('Work tax (state)', ['pt.employee']),
      row('Health plan', ['deduction.mediclaim']),
      row('Tax at source', ['tds']),
      row('Anything else', [], { other: true }),
    ],
    gross: { label: 'All earnings (A)', decimals: 0 },
    totalDeductions: { label: 'All held back (B)', decimals: 0 },
    net: { label: 'Paid home (A-B)', decimals: 0 },
    symbol: false,
    words: { show: true, label: 'Spelt out', style: 'rupees_first' },
    leave: [
      { label: 'Leave at the start', types: ['EL', 'CL', 'CO'], measure: 'opening' },
      { label: 'Earned', types: ['EL'], measure: 'opening' },
      { label: 'Used', types: ['EL'], measure: 'taken' },
      { label: 'Casual', types: ['CL'], measure: 'opening' },
      { label: 'Used', types: ['CL'], measure: 'taken' },
      { label: 'Time off', types: ['CO'], measure: 'opening' },
      { label: 'Used', types: ['CO'], measure: 'taken' },
      { label: 'Leave at the end', types: ['EL', 'CL', 'CO'], measure: 'closing' },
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
    // Notes switched off: what applies still prints, only the closing line goes.
    expect(drawn(undefined)).toContain('not yet verified: Alpha rule, Beta rule.');
    expect(drawn(undefined)).not.toContain('computer-generated');
    expect(drawn(undefined, true)).toContain('not yet verified: Alpha rule, Beta rule.');
    const count = '2 rules used in this calculation are not yet verified.';
    expect(drawn({ at: 'foot', as: 'count' })).toContain(count);
    expect(drawn({ at: 'foot', as: 'count' })).not.toContain('Alpha rule');
    const under = drawn({ at: 'under_net', as: 'count' });
    // Under the net pay's words, above the leave strip.
    expect(under.indexOf('Spelt out')).toBeGreaterThanOrEqual(0);
    expect(under.indexOf('Spelt out')).toBeLessThan(under.indexOf(count));
    expect(under.indexOf(count)).toBeLessThan(under.indexOf('Leave at the start'));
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
        'WAGE NOTE: October-2026',
        'Person in brief',
        'Worker’s name: Dr. Sample Person',
        'Paying office: Sample Works Private Limited',
        'Worker number | S001 | Calendar days | 31',
        'Post held | Site Engineer | Days worked | 24.5',
        'Fund number | XXXXXXXX4321 | Back-paid days | 1',
        'Cover number | NA | Rest days | 5',
        'Tax number | XXXXXX123X | Based at | Pune',
        'Paid for | Rupees | Held back | Rupees',
        'Base + index pay | 32,000 | Retirement saving | 1,800',
        'Rented home top-up | 12,000 | State health cover | 0',
        'Commute top-up | 1,600 | Work tax (state) | 200',
        'Schooling help (kids) | 0 | Health plan | 0',
        'Home-visit fare | 0 | Tax at source | 2,500',
        'Phone and data repayment | 0 | Anything else | 1,000',
        'Flexible top-up | 8,400',
        'Yearly bonus (law) | 0',
        'Away-day payment',
        'All earnings (A) | 54,000 | All held back (B) | 5,500',
        'Paid home (A-B) | 48,500',
        'Spelt out Rupees Forty-Eight Thousand Five Hundred Only',
        'Leave at the start | Earned | Used | Casual | Used | Time off | Used | Leave at the end',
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
    expect(shown).toContain('All earnings (A) | 54,700');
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
      'Base + index pay | 32,500',
    );
  });

  it('masks identifiers unless the full values are given', () => {
    expect(payslipBody(slip, layout)).toContain('XXXXXX123X');
    const shown = text(payslipBody(slip, layout, { pan: 'ABCPE1234F', uan: '100200300400' }));
    expect(shown).toContain('Tax number | ABCPE1234F');
    expect(shown).toContain('Fund number | 100200300400');
    expect(shown).not.toContain('XXXXXX123X');
  });

  it('says when a slip is not the month’s own', () => {
    expect(slipTitle(slip, layout)).toBe('WAGE NOTE: October-2026');
    expect(slipTitle({ ...slip, kind: 'off_cycle' }, layout)).toBe(
      'WAGE NOTE: October-2026 (Off-cycle payslip)',
    );
    expect(slipTitle({ ...slip, releasedFrom: '2026-10-01' }, layout)).toBe(
      'WAGE NOTE: October-2026 (held pay released)',
    );
  });
});

describe('what a slip must say', () => {
  it('cannot be switched off: held pay released, paid after leaving, rules not verified', () => {
    const released = assemblePayslip({
      ...sampleSource(),
      kind: 'supplementary',
      releasedFrom: '2026-10-01',
    });
    const left = assemblePayslip({ ...sampleSource(), afterExit: { exitDate: '2026-09-30' } });
    const off = targetLayout();
    expect(text(payslipBody(released, off))).toContain('releases pay that was held from');
    expect(text(payslipBody(left, off))).toMatch(/You left on 30 Sept? 2026\./);
    // Nothing applies to an ordinary slip, so nothing is printed.
    expect(payslipBody(sampleSlip(), off)).not.toContain('class="notes"');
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
    const gross = roundingGaps(layout, layout).find((g) => g.total === 'All earnings (A)')!;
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
