import {
  DEFAULT_PAYSLIP_LAYOUT,
  DEFAULT_REGISTER_LAYOUT,
  DEFAULT_SETTLEMENT_LAYOUT,
  type ColumnSource,
  type LayoutColumn,
  type LineRow,
  type PayslipLayout,
  type RegisterLayout,
  type SettlementLayout,
} from './layout-model';
import { assemblePayslip, ytdBefore, type PayslipData, type PayslipSource } from './payslip';
import type { RegisterPerson, StoredLine } from './register';

/*
 * Invented people and amounts for the layout tests and the layout screen's preview. Nothing here is
 * a real company's figure.
 */

const line = (
  code: string,
  effect: StoredLine['effect'],
  label: string,
  rupees: number,
  section: string = effect === 'earning'
    ? 'earnings'
    : effect === 'employer'
      ? 'employer'
      : 'statutory',
): StoredLine => ({
  code,
  section,
  effect,
  label,
  amount: BigInt(Math.round(rupees * 100)),
  forPeriod: null,
});

export const SAMPLE_LINES: StoredLine[] = [
  line('earning.basic', 'earning', 'Basic', 30_000),
  line('earning.da', 'earning', 'Dearness allowance', 2_000),
  line('earning.hra', 'earning', 'House rent allowance', 12_000),
  line('earning.conveyance', 'earning', 'Conveyance allowance', 1_600),
  line('earning.special', 'earning', 'Special allowance', 8_400),
  line('pf.employee', 'deduction', 'PF (employee)', 1_800),
  line('pt.employee', 'deduction', 'Professional tax', 200),
  line('tds', 'deduction', 'Income tax', 2_500),
  line('recovery.laptop', 'deduction', 'Laptop instalment', 1_000, 'recoveries'),
  line('pf.employer_epf', 'employer', 'PF (employer EPF)', 550),
  line('pf.eps', 'employer', 'Pension (EPS)', 1_250),
  line('pf.edli', 'employer', 'EDLI', 75),
  line('pf.admin', 'employer', 'PF admin charges', 75),
];

const total = (effect: StoredLine['effect'], lines: readonly StoredLine[]) =>
  lines.filter((l) => l.effect === effect).reduce((sum, l) => sum + l.amount, 0n);

export function sampleSource(lines: readonly StoredLine[] = SAMPLE_LINES): PayslipSource {
  const gross = total('earning', lines);
  const deductions = total('deduction', lines);
  return {
    kind: 'regular',
    period: { from: '2026-10-01', to: '2026-10-31' },
    payDate: '2026-10-31',
    employer: {
      name: 'Sample Works',
      legalName: 'Sample Works Private Limited',
      addressLines: ['1 Sample Road', 'Pune 411001'],
    },
    employee: {
      name: 'Sample Person',
      employeeCode: 'S001',
      title: 'Site Engineer',
      department: 'Projects',
      grade: 'L5',
      location: 'Pune',
      joined: '2024-04-01',
      pan: 'XXXXXX123X',
      uan: 'XXXXXXXX4321',
      esic: null,
    },
    bank: 'Sample Bank ••••0101',
    days: { employed: '31', payable: '30', lossOfPay: '1' },
    lines,
    totals: {
      gross,
      deductions,
      net: gross - deductions,
      employerContributions: total('employer', lines),
      employerCost: gross + total('employer', lines),
    },
    tax: null,
    before: ytdBefore([]),
    unverifiedRules: [],
    releasedFrom: null,
    facts: {
      title: 'Dr.',
      presentMilli: 24_500,
      arrearMilli: 1_000,
      weeklyOffs: 5,
      holidays: 2,
    },
    leave: [
      {
        code: 'EL',
        opening: 12_000,
        credited: 1_500,
        taken: 1_000,
        lapsed: 0,
        encashed: 0,
        adjusted: 0,
        closing: 12_500,
      },
      {
        code: 'CL',
        opening: 4_000,
        credited: 0,
        taken: 500,
        lapsed: 0,
        encashed: 0,
        adjusted: 0,
        closing: 3_500,
      },
      {
        code: 'CO',
        opening: 1_000,
        credited: 0,
        taken: 0,
        lapsed: 0,
        encashed: 0,
        adjusted: 0,
        closing: 1_000,
      },
    ],
  };
}

export const sampleSlip = (lines?: readonly StoredLine[]): PayslipData =>
  assemblePayslip(sampleSource(lines));

const row = (label: string, lines: string[], more: Partial<LineRow> = {}): LineRow => ({
  label,
  lines,
  other: false,
  always: true,
  empty: 'zero',
  decimals: 0,
  ...more,
});

/**
 * A boxed layout that uses every part of the model, in invented words: the layout screen's starting
 * point and the demo company's own payslip.
 */
export function boxedExample(): PayslipLayout {
  const two = (a: [PayslipLayout['header'][0][0]['source'], string], b: typeof a, empty = '') => [
    { source: a[0], label: a[1], empty: '' },
    { source: b[0], label: b[1], empty },
  ];
  return {
    ...DEFAULT_PAYSLIP_LAYOUT,
    design: 'boxed',
    title: 'SALARY SLIP, {month} {year}',
    frame: 'logo',
    headerHeading: 'Staff details',
    header: [
      [{ source: 'titledName', label: 'Name', empty: '' }],
      [{ source: 'employer', label: 'Company', empty: '' }],
      two(['employeeCode', 'Staff code'], ['daysInMonth', 'Calendar days']),
      two(['designation', 'Role'], ['presentDays', 'Days attended']),
      two(['location', 'Work site'], ['weeklyOffs', 'Rest days']),
      two(['uan', 'PF number (UAN)'], ['arrearDays', 'Back-dated days']),
      two(['pan', 'Tax number (PAN)'], ['esic', 'State insurance no.'], 'Not covered'),
    ],
    amountHeading: 'Rupees',
    earnings: [
      row('Basic pay', ['earning.basic', 'earning.da']),
      row('Housing', ['earning.hra']),
      row('Travel', ['earning.conveyance']),
      row('Phone', ['earning.mobile', 'earning.internet']),
      row('Special pay', ['earning.special']),
      row('Everything else earned', [], { other: true, empty: 'blank' }),
    ],
    deductions: [
      row('Provident fund', ['pf.employee', 'pf.voluntary']),
      row('State insurance', ['esi.employee']),
      row('Tax on profession', ['pt.employee']),
      row('Tax deducted at source', ['tds']),
      row('Everything else taken', [], { other: true }),
    ],
    gross: { label: 'Earned (A)', decimals: 0 },
    totalDeductions: { label: 'Taken (B)', decimals: 0 },
    net: { label: 'In hand (A less B)', decimals: 0 },
    symbol: false,
    words: { show: true, label: 'Amount in words:', style: 'rupees_last' },
    leave: [
      { label: 'Leave brought in', types: ['EL', 'CL', 'CO'], measure: 'opening' },
      { label: 'Earned leave', types: ['EL'], measure: 'opening' },
      { label: 'Used', types: ['EL'], measure: 'taken' },
      { label: 'Casual leave', types: ['CL'], measure: 'opening' },
      { label: 'Used', types: ['CL'], measure: 'taken' },
      { label: 'Days off owed', types: ['CO'], measure: 'opening' },
      { label: 'Used', types: ['CO'], measure: 'taken' },
      { label: 'Leave carried out', types: ['EL', 'CL', 'CO'], measure: 'closing' },
    ],
    sections: { ytd: false, employer: false, tax: false, notes: false, bank: false },
    // No footer note of its own, but what is not yet verified is still said, in one line.
    rulesNote: { at: 'foot', as: 'count' },
  };
}

/**
 * Invented lines that fill a layout's own rows, for its preview: each row gets one of the codes it
 * names (a prefix row a made-up one under it); a layout with no rows gets the sample lines.
 */
export function previewLines(layout: Pick<PayslipLayout, 'earnings' | 'deductions'>): StoredLine[] {
  const made = (rows: readonly LineRow[], effect: StoredLine['effect'], rupees: number) =>
    rows.flatMap((r, i) => {
      const rule = r.lines[0];
      if (!rule) return [];
      const code = rule.endsWith('*') ? `${rule.slice(0, -1)}sample` : rule;
      // Paise, so that the preview shows what rounding does.
      return [line(code, effect, r.label, rupees + i * 100 + 0.4)];
    });
  const fill = (effect: StoredLine['effect'], rows: readonly LineRow[], rupees: number) =>
    rows.length ? made(rows, effect, rupees) : SAMPLE_LINES.filter((l) => l.effect === effect);
  return [
    ...fill('earning', layout.earnings, 4_000),
    ...fill('deduction', layout.deductions, 300),
    ...SAMPLE_LINES.filter((l) => l.effect === 'employer'),
  ];
}

/** Three invented people for the register's preview. */
export function samplePeople(lines: readonly StoredLine[] = SAMPLE_LINES): RegisterPerson[] {
  const { totals, leave } = sampleSource(lines);
  return ['Sample Person', 'Second Sample', 'Third Sample'].map((name, i) => ({
    personId: `sample-${i}`,
    employmentId: `sample-${i}`,
    employeeCode: `S00${i + 1}`,
    name,
    state: 'included',
    mode: 'full',
    dims: {
      departmentId: null,
      costCentreId: null,
      gradeId: null,
      legalEntityId: null,
      locationId: null,
    },
    time: { employedDays: '31', basisDays: '31', payableDays: '30', lopDays: '1' },
    lines: [...lines],
    totals,
    payNet: totals.net,
    ownNet: totals.net,
    heldNet: 0n,
    releasedNet: 0n,
    releasedFromPeriod: null,
    facts: {
      title: 'Site Engineer',
      department: 'Projects',
      location: 'Pune',
      presentMilli: 24_500,
      weeklyOffs: 5,
      holidays: 2,
      arrearMilli: 0,
      honorific: null,
      leave: [...(leave ?? [])],
      figures: {},
    },
  }));
}

const column = (
  key: string,
  label: string,
  source: ColumnSource,
  more: Partial<LayoutColumn> = {},
): LayoutColumn => ({ key, label, source, shade: false, total: false, decimals: 0, ...more });

/**
 * A wide register that uses every kind of column, in invented words: the layout screen's starting
 * point and the demo company's own register.
 */
export function columnsExample(): RegisterLayout {
  type Name = 'serial' | 'employeeCode' | 'name' | 'designation' | 'presentDays';
  const field = (key: string, label: string, name: Name) =>
    column(key, label, { type: 'field', field: name });
  const leave = (
    key: string,
    label: string,
    types: string[],
    measure: 'opening' | 'taken' | 'closing',
    shade = false,
  ) => column(key, label, { type: 'leave', types, measure }, { shade });
  const lines = (key: string, label: string, codes: string[], split = false, shade = false) =>
    column(
      key,
      label,
      { type: 'lines', lines: codes, splitByRuleChange: split },
      { total: true, shade },
    );
  const total = (
    key: string,
    label: string,
    of: 'gross' | 'deductions' | 'net' | 'released' | 'paid',
  ) => column(key, label, { type: 'total', total: of }, { total: true });
  const figure = (
    key: string,
    label: string,
    name: 'gratuityProvision' | 'insuranceCost' | 'costToCompany',
    codes: string[] = [],
  ) => column(key, label, { type: 'figure', figure: name, lines: codes }, { total: true });
  const employerPf = ['pf.employer_epf', 'pf.eps', 'pf.edli', 'pf.admin'];
  return {
    ...DEFAULT_REGISTER_LAYOUT,
    design: 'columns',
    title: 'Pay sheet for {month} {year}',
    daysLabel: 'Calendar days',
    page: 'A3',
    typeSize: 7,
    fit: 'one_sheet',
    columns: [
      field('serial', '#', 'serial'),
      field('code', 'Code', 'employeeCode'),
      field('name', 'Name', 'name'),
      field('role', 'Role', 'designation'),
      leave('leave_in', 'Leave brought in', ['EL', 'CL', 'CO'], 'opening', true),
      leave('cl_in', 'Casual', ['CL'], 'opening'),
      leave('cl_used', 'Casual used', ['CL'], 'taken'),
      leave('co_in', 'Days off owed', ['CO'], 'opening'),
      leave('co_used', 'Days off taken', ['CO'], 'taken'),
      leave('el_in', 'Earned', ['EL'], 'opening'),
      leave('el_used', 'Earned used', ['EL'], 'taken'),
      leave('leave_out', 'Leave carried out', ['EL', 'CL', 'CO'], 'closing', true),
      field('present', 'Attended', 'presentDays'),
      column('earnings', '', { type: 'earningRows' }, { total: true }),
      total('gross', 'Earned', 'gross'),
      lines('pf', 'PF own', ['pf.employee'], true),
      lines('pf_all', 'PF own, all', ['pf.employee', 'pf.voluntary']),
      lines('pt', 'Profession tax', ['pt.employee']),
      lines('tds', 'Tax at source', ['tds']),
      total('deductions', 'Taken', 'deductions'),
      total('net', 'In hand', 'net'),
      total('released', 'Held pay released', 'released'),
      total('paid', 'Paid by this run', 'paid'),
      lines('pf_company', 'PF by company', employerPf, false, true),
      figure('gratuity', 'Gratuity set aside', 'gratuityProvision'),
      figure('insurance', 'Insurance', 'insuranceCost'),
      figure('cost', 'Cost per month', 'costToCompany', employerPf),
    ],
    totalsLabel: 'All staff',
    summaryHeading: 'In short',
    summary: [
      { label: 'People paid', value: { type: 'people' } },
      ...(
        [
          ['Earned', 'gross'],
          ['In hand', 'net'],
          ['PF own', 'pf_all'],
          ['PF by company', 'pf_company'],
          ['Insurance', 'insurance'],
          ['Profession tax', 'pt'],
          ['Tax at source', 'tds'],
        ] as const
      ).map(([label, key]) => ({ label, value: { type: 'column' as const, key } })),
    ],
  };
}

/** A simple settlement sheet with signatures, in invented words: the starting point and the demo's. */
export function sheetExample(): SettlementLayout {
  type Source = SettlementLayout['header'][0][0]['source'];
  const two = (a: [Source, string], b: [Source, string]) => [
    { source: a[0], label: a[1], empty: '' },
    { source: b[0], label: b[1], empty: '' },
  ];
  return {
    ...DEFAULT_SETTLEMENT_LAYOUT,
    design: 'sheet',
    title: 'SETTLEMENT ON LEAVING',
    frame: 'logo',
    header: [
      [{ source: 'name', label: 'Name', empty: '' }],
      [{ source: 'address', label: 'Home address', empty: 'Not recorded' }],
      two(['joiningDate', 'Joined'], ['designation', 'Role']),
      two(['leavingDate', 'Left'], ['employeeCode', 'Staff code']),
      two(['reason', 'Why'], ['paidDays', 'Days paid in the last month']),
      two(['noticeRecovery', 'Notice recovered'], ['leaveBalance', 'Earned leave left']),
    ],
    leaveTypes: ['EL'],
    earningsHeading: 'Owed to you',
    deductionsHeading: 'Owed by you',
    amountHeading: 'Rupees',
    earnings: [
      row('Basic pay', ['earning.basic', 'earning.da']),
      row('Leave paid out', ['oneoff.src.settlement.encash*']),
      row('Gratuity', ['oneoff.src.settlement.gratuity*']),
      row('Bonus', ['oneoff.src.settlement.bonus*', 'oneoff.src.settlement.ex_gratia*']),
      row('Everything else earned', [], { other: true }),
    ],
    deductions: [
      row('Provident fund', ['pf.employee', 'pf.voluntary']),
      row('Tax on profession', ['pt.employee']),
      row('Tax deducted at source', ['tds']),
      row('Notice not served', ['recovery.src.settlement.notice_recovery']),
      row('Everything else taken', [], { other: true }),
    ],
    gross: { label: 'Earned (A)', decimals: 0 },
    totalDeductions: { label: 'Taken (B)', decimals: 0 },
    net: { label: 'To be paid (A less B)', decimals: 0 },
    symbol: false,
    words: { show: true, label: 'Amount in words:', style: 'rupees_last' },
    signatures: ['Made by', 'Checked by', 'Received by'],
  };
}
