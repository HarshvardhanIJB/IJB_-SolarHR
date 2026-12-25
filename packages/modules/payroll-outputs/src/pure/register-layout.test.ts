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
    row('Basic + DA', ['earning.basic', 'earning.da']),
    row('House Rent Allowance', ['earning.hra']),
    row('Conveyance Allowance', ['earning.conveyance']),
    row('Child Edu. Allowance', ['earning.child_education']),
    row('LTA Allowance', ['earning.lta']),
    row('Telephone/Internet Allow.', ['earning.telephone']),
    row('Special Allowance', ['earning.special']),
    row('Bonus (Statutory)', ['earning.bonus_statutory']),
    row('Business Visit Allowance', ['earning.business_visit']),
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
  title: 'Salary Register for the Month of {mon}-{yy}',
  daysLabel: 'Days in Month',
  columns: [
    col('serial', 'Sr. No.', { type: 'field', field: 'serial' }),
    col('code', 'EMP ID', { type: 'field', field: 'employeeCode' }),
    col('name', 'Employee Name', { type: 'field', field: 'name' }),
    col('designation', 'Designation', { type: 'field', field: 'designation' }),
    leave('opening', 'Opening Leave Balance', ['EL', 'CL', 'CO'], 'opening'),
    leave('cl_open', 'CL Opn Bal', ['CL'], 'opening'),
    leave('cl_used', 'CL Consumed', ['CL'], 'taken'),
    leave('co', 'Comp Off', ['CO'], 'opening'),
    leave('co_used', 'Comp Off Consumed', ['CO'], 'taken'),
    leave('el_open', 'EL Opn Bal', ['EL'], 'opening'),
    leave('el_used', 'EL Consumed', ['EL'], 'taken'),
    leave('closing', 'Closing Leave Balance', ['EL', 'CL', 'CO'], 'closing'),
    col('present', "Present Day's", { type: 'field', field: 'presentDays' }),
    col('earnings', '', { type: 'earningRows' }, sum),
    col('gross', 'Gross', { type: 'total', total: 'gross' }, sum),
    lines('pf', 'PF Employee', ['pf.employee'], true),
    lines('total_pf', 'Total PF', ['pf.employee', 'pf.voluntary']),
    lines('pt', 'Professional TAX', ['pt.employee']),
    lines('tds', 'Income Tax', ['tds']),
    col('deductions', 'Total Deductions', { type: 'total', total: 'deductions' }, sum),
    col('net', 'Net Salary', { type: 'total', total: 'net' }, sum),
    lines('employer_pf', 'Employer PF', employerPf),
    col('gratuity', 'GRATUITY', { type: 'figure', figure: 'gratuityProvision', lines: [] }, sum),
    col('insurance', 'Insurance', { type: 'figure', figure: 'insuranceCost', lines: [] }, sum),
    col('ctc', 'Monthly CTC', { type: 'figure', figure: 'costToCompany', lines: employerPf }, sum),
  ],
  totalsLabel: 'Total',
  summaryHeading: '',
  summary: [
    { label: 'Total Employees', value: { type: 'people' } },
    { label: 'Total Gross', value: { type: 'column', key: 'gross' } },
    { label: 'Net Pay', value: { type: 'column', key: 'net' } },
    { label: 'PF Employee', value: { type: 'column', key: 'total_pf' } },
    { label: 'PF Employer', value: { type: 'column', key: 'employer_pf' } },
    { label: 'Insurance', value: { type: 'column', key: 'insurance' } },
    { label: 'Profession Tax', value: { type: 'column', key: 'pt' } },
    { label: 'Income Tax Employee', value: { type: 'column', key: 'tds' } },
  ],
});

const COLUMNS = [
  'Sr. No.',
  'EMP ID',
  'Employee Name',
  'Designation',
  'Opening Leave Balance',
  'CL Opn Bal',
  'CL Consumed',
  'Comp Off',
  'Comp Off Consumed',
  'EL Opn Bal',
  'EL Consumed',
  'Closing Leave Balance',
  "Present Day's",
  'Basic + DA',
  'House Rent Allowance',
  'Conveyance Allowance',
  'Child Edu. Allowance',
  'LTA Allowance',
  'Telephone/Internet Allow.',
  'Special Allowance',
  'Bonus (Statutory)',
  'Business Visit Allowance',
  'Gross',
  'PF Employee',
  'Total PF',
  'Professional TAX',
  'Income Tax',
  'Total Deductions',
  'Net Salary',
  'Employer PF',
  'GRATUITY',
  'Insurance',
  'Monthly CTC',
];

const plain = SAMPLE_LINES.filter((l) => l.code !== 'recovery.laptop');
const table = (people = samplePeople(plain), layout = target) =>
  registerTable(layout, payslip, people, '2026-10-01');
const texts = (t: ReturnType<typeof table>, cells: (typeof t.rows)[number]) =>
  cells.map((c, i) => cellText(c, t.columns[i]!.decimals));

describe('a company’s salary register', () => {
  it('has the company’s title, days, columns in order, a row per person and totals', () => {
    const t = table();
    expect(t.title).toBe('Salary Register for the Month of Oct-26');
    expect(t.days).toBe('Days in Month: 31');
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
    expect(totals[0]).toBe('Total');
    expect(totals[COLUMNS.indexOf('Gross')]).toBe('1,62,000');
    expect(totals[COLUMNS.indexOf('Net Salary')]).toBe('1,48,500');
    expect(totals[COLUMNS.indexOf('Employer PF')]).toBe('5,850');
    expect(t.summary.map((s) => [s.label, cellText(s.value, s.decimals)])).toEqual([
      ['Total Employees', '3'],
      ['Total Gross', '1,62,000'],
      ['Net Pay', '1,48,500'],
      ['PF Employee', '5,400'],
      ['PF Employer', '5,850'],
      ['Insurance', ''],
      ['Profession Tax', '600'],
      ['Income Tax Employee', '7,500'],
    ]);
    expect(t.notes.join(' ')).toContain('GRATUITY, Insurance, Monthly CTC');
    expect(registerTableHtml(t)).toContain('Salary Register for the Month of Oct-26');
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
    expect(labels[at + 1]).toBe('Total Deductions');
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
    const at = labels.indexOf('PF Employee upto 17 Sep');
    expect(labels.slice(at, at + 3)).toEqual([
      'PF Employee upto 17 Sep',
      'PF Employee from 18 Sep',
      'Total PF',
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
      expect(labels.slice(0, 3)).toEqual(['Sr. No.', 'EMP ID', 'Employee Name']);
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

  it('refuses a summary line that points at no column', () => {
    expect(() =>
      parseDocumentLayout('register', {
        ...target,
        summary: [{ label: 'X', value: { type: 'column', key: 'gone' } }],
      }),
    ).toThrow();
  });
});
