import { describe, expect, it } from 'vitest';
import { SAMPLE_LINES, samplePeople } from './layout-fixtures';
import {
  DEFAULT_PAYSLIP_LAYOUT,
  DEFAULT_REGISTER_LAYOUT,
  MIN_TYPE_PT,
  parseDocumentLayout,
  type ColumnSource,
  type LayoutColumn,
  type LineRow,
  type PayslipLayout,
  type RegisterLayout,
} from './layout-model';
import { cellText, paperOf, printPlan, registerTable, registerTableHtml } from './register-layout';
import { money, tiesToPayments } from './layout-model';
import { oneSheetType } from './sheet-fit';
import type { StoredLine } from './register';

const row = (label: string, lines: string[]): LineRow => ({
  label,
  lines,
  other: false,
  always: true,
  empty: 'zero',
  decimals: 0,
});

/** The earnings in the company's order: the register takes them from its payslip. */
const payslip: PayslipLayout = {
  ...DEFAULT_PAYSLIP_LAYOUT,
  earnings: [
    row('Base + index pay', ['earning.basic', 'earning.da']),
    row('Rented home top-up', ['earning.hra']),
    row('Commute top-up', ['earning.conveyance']),
    row('Schooling help (kids)', ['earning.child_education']),
    row('Home-visit fare', ['earning.lta']),
    row('Phone and data repayment', ['earning.telephone']),
    row('Flexible top-up', ['earning.special']),
    row('Yearly bonus (law)', ['earning.bonus_statutory']),
    row('Away-day payment', ['earning.business_visit']),
  ],
};

const col = (
  key: string,
  label: string,
  source: ColumnSource,
  more: Partial<LayoutColumn> = {},
): LayoutColumn => ({ key, label, source, shade: false, total: false, decimals: 0, ...more });
const sum = { total: true };
const leave = (
  key: string,
  label: string,
  types: string[],
  measure: 'opening' | 'taken' | 'closing',
) => col(key, label, { type: 'leave', types, measure });
const lines = (key: string, label: string, codes: string[], split = false) =>
  col(key, label, { type: 'lines', lines: codes, splitByRuleChange: split }, sum);
const employerPf = ['pf.employer_epf', 'pf.eps', 'pf.edli', 'pf.admin'];

/** The layout the company described, set entirely as data. */
const target: RegisterLayout = parseDocumentLayout('register', {
  ...DEFAULT_REGISTER_LAYOUT,
  design: 'columns',
  title: 'Wage Sheet covering the month {mon}-{yy}',
  daysLabel: 'Month length',
  columns: [
    col('serial', 'Row no.', { type: 'field', field: 'serial' }),
    col('code', 'Staff no.', { type: 'field', field: 'employeeCode' }),
    col('name', 'Worker’s name', { type: 'field', field: 'name' }),
    col('designation', 'Post held', { type: 'field', field: 'designation' }),
    leave('opening', 'Leave held at start', ['EL', 'CL', 'CO'], 'opening'),
    leave('cl_open', 'Casual start', ['CL'], 'opening'),
    leave('cl_used', 'Casual used', ['CL'], 'taken'),
    leave('co', 'Time off', ['CO'], 'opening'),
    leave('co_used', 'Time off used', ['CO'], 'taken'),
    leave('el_open', 'Earned start', ['EL'], 'opening'),
    leave('el_used', 'Earned used', ['EL'], 'taken'),
    leave('closing', 'Leave held at end', ['EL', 'CL', 'CO'], 'closing'),
    col('present', 'Days at work', { type: 'field', field: 'presentDays' }),
    col('earnings', '', { type: 'earningRows' }, sum),
    col('gross', 'All pay', { type: 'total', total: 'gross' }, sum),
    lines('pf', 'Saved by worker', ['pf.employee'], true),
    lines('total_pf', 'Saved in all', ['pf.employee', 'pf.voluntary']),
    lines('pt', 'Work tax', ['pt.employee']),
    lines('tds', 'Tax at source', ['tds']),
    col('deductions', 'All held back', { type: 'total', total: 'deductions' }, sum),
    col('net', 'Paid home', { type: 'total', total: 'net' }, sum),
    lines('employer_pf', 'Saved by firm', employerPf),
    col('gratuity', 'LOYALTY SUM', { type: 'figure', figure: 'gratuityProvision', lines: [] }, sum),
    col('insurance', 'Cover cost', { type: 'figure', figure: 'insuranceCost', lines: [] }, sum),
    col('ctc', 'Cost a month', { type: 'figure', figure: 'costToCompany', lines: employerPf }, sum),
  ],
  totalsLabel: 'All',
  summaryHeading: '',
  summary: [
    { label: 'People listed', value: { type: 'people' } },
    { label: 'All pay, total', value: { type: 'column', key: 'gross' } },
    { label: 'Paid home, total', value: { type: 'column', key: 'net' } },
    { label: 'Saved by workers', value: { type: 'column', key: 'total_pf' } },
    { label: 'Saved by the firm', value: { type: 'column', key: 'employer_pf' } },
    { label: 'Cover cost, total', value: { type: 'column', key: 'insurance' } },
    { label: 'Work tax, total', value: { type: 'column', key: 'pt' } },
    { label: 'Tax at source, total', value: { type: 'column', key: 'tds' } },
  ],
});

const COLUMNS = [
  'Row no.',
  'Staff no.',
  'Worker’s name',
  'Post held',
  'Leave held at start',
  'Casual start',
  'Casual used',
  'Time off',
  'Time off used',
  'Earned start',
  'Earned used',
  'Leave held at end',
  'Days at work',
  'Base + index pay',
  'Rented home top-up',
  'Commute top-up',
  'Schooling help (kids)',
  'Home-visit fare',
  'Phone and data repayment',
  'Flexible top-up',
  'Yearly bonus (law)',
  'Away-day payment',
  'All pay',
  'Saved by worker',
  'Saved in all',
  'Work tax',
  'Tax at source',
  'All held back',
  'Paid home',
  'Saved by firm',
  'LOYALTY SUM',
  'Cover cost',
  'Cost a month',
];

const plain = SAMPLE_LINES.filter((l) => l.code !== 'recovery.laptop');
const table = (people = samplePeople(plain), layout = target) =>
  registerTable(layout, payslip, people, '2026-10-01');
const texts = (t: ReturnType<typeof table>, cells: (typeof t.rows)[number]) =>
  cells.map((c, i) => cellText(c, t.columns[i]!.decimals));

describe('a company’s salary register', () => {
  it('has the company’s title, days, columns in order, a row per person and totals', () => {
    const t = table();
    expect(t.title).toBe('Wage Sheet covering the month Oct-26');
    expect(t.days).toBe('Month length: 31');
    expect(t.columns.map((c) => c.label)).toEqual(COLUMNS);
    expect(texts(t, t.rows[0]!)).toEqual([
      ...['1', 'S001', 'Sample Person', 'Site Engineer'],
      ...['17', '4', '0.5', '1', '0', '12', '1', '17', '24.5'],
      ...['32,000', '12,000', '1,600', '0', '0', '0', '8,400', '0', '0'],
      ...['54,000', '1,800', '1,800', '200', '2,500', '4,500', '49,500', '1,950'],
      // No source holds gratuity or insurance yet, so these and the cost to company are blank.
      ...['', '', ''],
    ]);
    const totals = texts(t, t.totals);
    expect(totals[0]).toBe('All');
    expect(totals[COLUMNS.indexOf('All pay')]).toBe('1,62,000');
    expect(totals[COLUMNS.indexOf('Paid home')]).toBe('1,48,500');
    expect(totals[COLUMNS.indexOf('Saved by firm')]).toBe('5,850');
    expect(t.summary.map((s) => [s.label, cellText(s.value, s.decimals)])).toEqual([
      ['People listed', '3'],
      ['All pay, total', '1,62,000'],
      ['Paid home, total', '1,48,500'],
      ['Saved by workers', '5,400'],
      ['Saved by the firm', '5,850'],
      ['Cover cost, total', ''],
      ['Work tax, total', '600'],
      ['Tax at source, total', '7,500'],
    ]);
    expect(t.notes.join(' ')).toContain('LOYALTY SUM, Cover cost, Cost a month');
    expect(registerTableHtml(t)).toContain('Wage Sheet covering the month Oct-26');
  });

  it('works out the cost to company once both figures have a source', () => {
    const people = samplePeople(plain).map((p) => ({
      ...p,
      facts: { ...p.facts!, figures: { gratuityProvision: 144_300n, insuranceCost: 50_000n } },
    }));
    const t = table(people);
    expect(texts(t, t.rows[0]!).slice(-3)).toEqual(['1,443', '500', '57,893']);
    expect(t.notes).toEqual([]);
  });

  it('gives a deduction no column names a column of its own, before the total', () => {
    const t = table(samplePeople(SAMPLE_LINES));
    const labels = t.columns.map((c) => c.label);
    const at = labels.indexOf('Other deductions');
    expect(labels[at + 1]).toBe('All held back');
    expect(texts(t, t.rows[0]!)[at]).toBe('1,000.00');
  });

  it('splits a column where a rule changed inside the month, dates in the heading', () => {
    const split: StoredLine[] = plain.map((l) =>
      l.code === 'pf.employee'
        ? {
            ...l,
            parts: [
              { from: '2026-09-01', to: '2026-09-17', amount: 100_000n },
              { from: '2026-09-18', to: '2026-09-30', amount: 80_000n },
            ],
          }
        : l,
    );
    const t = registerTable(target, payslip, samplePeople(split), '2026-09-01');
    const labels = t.columns.map((c) => c.label);
    const at = labels.indexOf('Saved by worker upto 17 Sep');
    expect(labels.slice(at, at + 3)).toEqual([
      'Saved by worker upto 17 Sep',
      'Saved by worker from 18 Sep',
      'Saved in all',
    ]);
    expect(texts(t, t.rows[0]!).slice(at, at + 3)).toEqual(['1,000', '800', '1,800']);
  });

  const total = (widths: number[]) => widths.reduce((sum, mm) => sum + mm, 0);

  it('splits a wide register into sheets, whose row it is on each, and breaks no word', () => {
    const t = table();
    const { sheets, tooSmall, typeSize } = printPlan(t);
    expect(sheets.length).toBeGreaterThan(1);
    expect([typeSize, tooSmall]).toEqual([7, null]);
    const named = sheets.map((s) => s.columns.map((i) => t.columns[i]!.label));
    for (const labels of named)
      expect(labels.slice(0, 3)).toEqual(['Row no.', 'Staff no.', 'Worker’s name']);
    // Every column is printed once, in order, across the sheets.
    expect(named.flatMap((labels) => labels.slice(3))).toEqual(COLUMNS.slice(3));
    // Each sheet fits across a landscape A4 page inside its margins (297 less 36 millimetres).
    for (const sheet of sheets) expect(total(sheet.widths)).toBeLessThanOrEqual(261);
    const html = registerTableHtml(t);
    expect(paperOf(t)).toEqual({ size: 'A4', orientation: 'landscape' });
    expect(html.match(/<table class="sheet"/g)).toHaveLength(sheets.length);
    expect(html).not.toContain('anywhere');
    expect(html).not.toContain('break-all');
  });

  it('keeps the whole register on one A3 sheet, in type no smaller than the smallest', () => {
    const layout: RegisterLayout = { ...target, page: 'A3', fit: 'one_sheet' };
    expect(oneSheetType(layout, payslip)).toBeGreaterThanOrEqual(MIN_TYPE_PT);
    const t = table(samplePeople(plain), layout);
    const plan = printPlan(t);
    expect(plan.sheets).toHaveLength(1);
    expect(plan.tooSmall).toBeNull();
    expect(plan.typeSize).toBeGreaterThanOrEqual(MIN_TYPE_PT);
    expect(plan.typeSize).toBeLessThanOrEqual(7);
    // The table takes the usable width (the sheet less its side margins, with a little to spare)...
    expect(total(plan.sheets[0]!.widths)).toBeCloseTo(420 - 36 - 2, 5);
    // ...each column grown by the same factor over what its text needs.
    const needed = printPlan(
      table(samplePeople(plain), { ...layout, fit: 'split', typeSize: plan.typeSize }),
    ).sheets[0]!;
    const factor = (at: number) => plan.sheets[0]!.widths[at]! / needed.widths[at]!;
    expect(factor(0)).toBeGreaterThanOrEqual(1);
    expect(factor(1)).toBeCloseTo(factor(0), 5);
    expect(factor(2)).toBeCloseTo(factor(0), 5);
    expect(paperOf(t)).toEqual({ size: 'A3', orientation: 'landscape' });
  });

  it('will not shrink the type under the smallest: it carries on and says why', () => {
    const layout: RegisterLayout = { ...target, fit: 'one_sheet' };
    expect(oneSheetType(layout, payslip)).toBeLessThan(MIN_TYPE_PT);
    const t = table(samplePeople(plain), layout);
    const plan = printPlan(t);
    expect(plan.sheets.length).toBeGreaterThan(1);
    expect(plan.typeSize).toBe(7);
    expect(plan.tooSmall).toBeLessThan(MIN_TYPE_PT);
    expect(registerTableHtml(t)).toContain('on one A4 sheet the type would be');
  });

  it('ties to the bank file once it shows what the run pays', () => {
    expect(tiesToPayments(target)).toBe(false);
    const tied = parseDocumentLayout('register', {
      ...target,
      columns: [
        ...target.columns,
        col('released', 'Held pay freed', { type: 'total', total: 'released' }, sum),
        col('paid', 'Sent to bank', { type: 'total', total: 'paid' }, sum),
      ],
    });
    expect(tiesToPayments(tied)).toBe(true);
    // One person's held pay is released by this run, and one person's own pay is held.
    const people = samplePeople(plain).map((p, i) => ({
      ...p,
      releasedNet: i === 0 ? 100_000n : 0n,
      payNet: i === 1 ? 0n : p.payNet + (i === 0 ? 100_000n : 0n),
    }));
    const t = table(people, tied);
    const last = (row: (typeof t.rows)[number]) => texts(t, row).slice(-2);
    expect(t.rows.map(last)).toEqual([
      ['1,000', expect.any(String)],
      ['0', '0'],
      ['0', expect.any(String)],
    ]);
    const paid = people.reduce((sum, p) => sum + p.payNet, 0n);
    expect(last(t.totals)).toEqual(['1,000', cellText({ kind: 'money', value: paid }, 0)]);
  });

  it('never stays silent about pay held or released, whatever the layout shows', () => {
    const people = samplePeople(plain).map((p, i) => ({
      ...p,
      releasedNet: i === 0 ? 100_000n : 0n,
      heldNet: i === 1 ? p.totals.net : 0n,
      payNet: i === 1 ? 0n : p.totals.net + (i === 0 ? 100_000n : 0n),
    }));
    const said = table(people).closing!;
    const paid = people.reduce((sum, p) => sum + p.payNet, 0n);
    for (const words of [
      `Held this month ${money(people[1]!.heldNet, 2, true)}`,
      'Released this month ₹1,000.00 (Rupees One Thousand Only)',
      `Paid by this run ${money(paid, 2, true)}`,
    ])
      expect(said).toContain(words);
    // Nobody is to read the figure as the bank file's.
    expect(said).toContain('includes cash and cheque');
    expect(registerTableHtml(table(people))).toContain('<p class="closing">');
    // With columns for both, the columns say it.
    const tied = parseDocumentLayout('register', {
      ...target,
      columns: [
        ...target.columns,
        col('released', 'Held pay freed', { type: 'total', total: 'released' }, sum),
        col('paid', 'Sent to bank', { type: 'total', total: 'paid' }, sum),
      ],
    });
    expect(table(people, tied).closing).toBeNull();
    // A column with its total switched off prints no total, so the line still does.
    const silent = parseDocumentLayout('register', {
      ...tied,
      columns: tied.columns.map((c) => (c.key === 'paid' ? { ...c, total: false } : c)),
    });
    expect(table(people, silent).closing).toContain(`Paid by this run ${money(paid, 2, true)}`);
    // Nothing held or released, and the net is what is paid: nothing more to say.
    const ordinary = samplePeople(plain).map((p) => ({
      ...p,
      releasedNet: 0n,
      heldNet: 0n,
      payNet: p.totals.net,
    }));
    expect(table(ordinary).closing).toBeNull();
    // Unless no column totals the net or the pay: some total of the run is always printed.
    const untotalled = parseDocumentLayout('register', {
      ...target,
      columns: target.columns.map((c) => (c.source.type === 'total' ? { ...c, total: false } : c)),
    });
    const only = table(ordinary, untotalled).closing!;
    expect(only).toContain('Paid by this run ₹');
    expect(only).not.toContain('Held this month');
  });

  it('refuses a summary line that points at no column', () => {
    expect(() =>
      parseDocumentLayout('register', {
        ...target,
        summary: [{ label: 'X', value: { type: 'column', key: 'gone' } }],
      }),
    ).toThrow();
  });
});
