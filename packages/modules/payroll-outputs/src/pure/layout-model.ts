import { z } from 'zod';
import { inr } from './money';
import { amountInWords, numberInWords } from './words';

/*
 * A company's own layout for the payslip, the salary register and the settlement statement, as
 * data: which header fields, which rows and which pay lines add into each, the totals' labels, the
 * words, the leave strip, the register's columns. Nothing about one company's paper is in code; the
 * defaults below are the product's own papers, unchanged. Pure: no database, no browser.
 */

export const LAYOUT_DOCUMENTS = ['payslip', 'register', 'settlement'] as const;
export type LayoutDocument = (typeof LAYOUT_DOCUMENTS)[number];

/** Identifiers a layout may print in full (never Aadhaar). Off unless a second person approves. */
export const FULL_IDENTIFIERS = ['pan', 'uan', 'esic', 'bank'] as const;
export type FullIdentifier = (typeof FULL_IDENTIFIERS)[number];

export const PAYSLIP_FIELDS = [
  'name',
  'titledName',
  'employer',
  'employeeCode',
  'designation',
  'department',
  'grade',
  'location',
  'joiningDate',
  'exitDate',
  'payDate',
  'period',
  'pan',
  'uan',
  'esic',
  'bankAccount',
  'daysInMonth',
  'employedDays',
  'paidDays',
  'paidOfEmployed',
  'lopDays',
  'presentDays',
  'arrearDays',
  'weeklyOffs',
  'holidays',
] as const;
export type PayslipField = (typeof PAYSLIP_FIELDS)[number];

export const SETTLEMENT_FIELDS = [
  'name',
  'titledName',
  'employer',
  'address',
  'employeeCode',
  'designation',
  'department',
  'location',
  'joiningDate',
  'leavingDate',
  'reason',
  'service',
  'notice',
  'noticeRecovery',
  // The settlement's own figures for the final pay period, the ones its money was worked on.
  'finalPeriodDays',
  'paidDays',
  'leaveBalance',
  'reference',
  'paidOn',
  'pan',
  'uan',
  'esic',
  'bankAccount',
] as const;
export type SettlementField = (typeof SETTLEMENT_FIELDS)[number];

export const LEAVE_MEASURES = [
  'opening',
  'credited',
  'taken',
  'lapsed',
  'encashed',
  'adjusted',
  'closing',
] as const;
export type LeaveMeasure = (typeof LEAVE_MEASURES)[number];

/**
 * The leave types a strip shows at the start and at the end but not what was credited between, so
 * its row will not add up across in a month that credits them.
 */
export function unaddedLeave(
  strip: readonly { measure: LeaveMeasure; types: readonly string[] }[],
  credited: readonly string[],
): string[] {
  const shows = (measure: LeaveMeasure, code: string) =>
    strip.some((column) => column.measure === measure && column.types.includes(code));
  return credited.filter(
    (code) => shows('opening', code) && shows('closing', code) && !shows('credited', code),
  );
}

export const WORD_STYLES = ['rupees_first', 'rupees_last', 'bare'] as const;
export type WordStyle = (typeof WORD_STYLES)[number];

/** Figures the product does not hold per person yet: a module registers a source later. */
export const REGISTER_FIGURES = ['gratuityProvision', 'insuranceCost', 'costToCompany'] as const;
export type RegisterFigure = (typeof REGISTER_FIGURES)[number];

export const REGISTER_FIELDS = [
  'serial',
  'employeeCode',
  'name',
  'designation',
  'department',
  'location',
  'daysInMonth',
  'presentDays',
  'paidDays',
  'lopDays',
  'weeklyOffs',
  'arrearDays',
  'holidays',
] as const;
export type RegisterField = (typeof REGISTER_FIELDS)[number];

const label = z.string().trim().min(1).max(60);
const heading = z.string().trim().max(60);

/** Core's default margins, said here too because this file also runs in the browser. */
export const DEFAULT_MARGINS_MM = { top: 16, right: 18, bottom: 24, left: 18 } as const;
export const MAX_MARGIN_MM = 60;
const marginMm = z.number().min(0).max(MAX_MARGIN_MM);
/** The page itself, the same for every document. */
const pageFields = {
  /** Margins in millimetres; left out, the product's. */
  marginMm: z
    .strictObject({ top: marginMm, right: marginMm, bottom: marginMm, left: marginMm })
    .optional(),
  /** Lines at the top right of every page (a document number, a revision); "Page n of m" follows. */
  pageLines: z.array(label).max(3).optional(),
};
export interface PageFields {
  marginMm?: { top: number; right: number; bottom: number; left: number } | undefined;
  pageLines?: string[] | undefined;
}
export const marginsOf = (layout: PageFields) => layout.marginMm ?? DEFAULT_MARGINS_MM;
/** A layout's page as core's `page` option takes it; nothing where it keeps the product's. */
export const pageOf = (layout: PageFields) =>
  layout.marginMm ? { page: { marginMm: layout.marginMm } } : {};
/** A layout's running lines as the renderer's `header` option takes them. */
export const headerOf = (layout: PageFields) =>
  layout.pageLines?.length ? { header: { right: layout.pageLines } } : {};
const decimals = z.union([z.literal(0), z.literal(2)]);
/** A pay line code, or a prefix ending in `*`. An arrears line is matched without its month. */
const pattern = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_.-]{1,80}\*?$|^\*$/);
const leaveCode = z.string().trim().min(1).max(12);

const lineRow = z.strictObject({
  label,
  lines: z.array(pattern).max(40),
  /** The row that also takes every line no other row names. */
  other: z.boolean().default(false),
  /** Printed every time, with zero or blank when there is no amount. */
  always: z.boolean().default(true),
  empty: z.enum(['zero', 'blank']).default('zero'),
  decimals: decimals.default(2),
});
export type LineRow = z.infer<typeof lineRow>;

const total = z.strictObject({ label, decimals: decimals.default(2) });
const words = z.strictObject({
  show: z.boolean(),
  label: heading,
  style: z.enum(WORD_STYLES),
});
const headerRows = <const F extends readonly [string, ...string[]]>(fields: F) =>
  z
    .array(
      z
        .array(
          z.strictObject({
            source: z.enum(fields),
            label,
            /** What prints when there is nothing, for example "NA". */
            empty: z.string().trim().max(20).default(''),
          }),
        )
        .min(1)
        .max(2),
    )
    .max(20);

const fullIdentifiers = z.array(z.enum(FULL_IDENTIFIERS)).max(FULL_IDENTIFIERS.length).default([]);

const oneOtherRow = (rows: readonly LineRow[]) => rows.filter((r) => r.other).length <= 1;

export const payslipLayoutSchema = z
  .strictObject({
    document: z.literal('payslip'),
    design: z.enum(['standard', 'boxed']),
    /** Tokens: {month} {mon} {year} {yy}. */
    title: label,
    adviceTitle: label,
    /** `letterhead`: the company's letterhead or name block. `logo`: the logo and a rule. */
    frame: z.enum(['letterhead', 'logo']),
    headerHeading: heading,
    header: headerRows(PAYSLIP_FIELDS),
    earningsHeading: heading,
    deductionsHeading: heading,
    amountHeading: heading,
    /** No rows: every pay line prints as its own row, in the product's order. */
    earnings: z.array(lineRow).max(40),
    deductions: z.array(lineRow).max(40),
    otherEarningsLabel: label,
    otherDeductionsLabel: label,
    gross: total,
    totalDeductions: total,
    net: total,
    symbol: z.boolean(),
    words,
    leave: z
      .array(
        z.strictObject({
          label,
          types: z.array(leaveCode).min(1).max(10),
          measure: z.enum(LEAVE_MEASURES),
        }),
      )
      .max(10),
    sections: z.strictObject({
      ytd: z.boolean(),
      employer: z.boolean(),
      tax: z.boolean(),
      notes: z.boolean(),
      bank: z.boolean(),
    }),
    /**
     * Where the note about rules not yet verified goes, and whether it lists them or counts them.
     * Left out, they are listed with the other notes.
     */
    rulesNote: z
      .strictObject({ at: z.enum(['foot', 'under_net']), as: z.enum(['list', 'count']) })
      .optional(),
    /** Prints the product's own design this much smaller, so that more fits a page. */
    scale: z.number().min(0.8).max(1).optional(),
    ...pageFields,
    fullIdentifiers,
  })
  .refine((v) => oneOtherRow(v.earnings) && oneOtherRow(v.deductions), {
    message: 'errors.payrollOutputs.layoutOtherRow',
  });
export type PayslipLayout = z.infer<typeof payslipLayoutSchema>;

const columnSource = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('field'), field: z.enum(REGISTER_FIELDS) }),
  z.strictObject({
    type: z.literal('leave'),
    types: z.array(leaveCode).min(1).max(10),
    measure: z.enum(LEAVE_MEASURES),
  }),
  /** One column for each earning row of the payslip layout in force, in its order. */
  z.strictObject({ type: z.literal('earningRows') }),
  z.strictObject({
    type: z.literal('lines'),
    lines: z.array(pattern).min(1).max(40),
    /** Split into its parts, dates in the heading, when a rule changed inside the month. */
    splitByRuleChange: z.boolean().default(false),
  }),
  z.strictObject({
    type: z.literal('total'),
    /** `released`: held pay this run releases; `paid`: what this run pays, the bank file's figure. */
    total: z.enum(['gross', 'deductions', 'net', 'employer', 'released', 'paid']),
  }),
  z.strictObject({
    type: z.literal('figure'),
    figure: z.enum(REGISTER_FIGURES),
    /** For cost to company: the employer lines added to gross before the two figures. */
    lines: z.array(pattern).max(40).default([]),
  }),
]);
export type ColumnSource = z.infer<typeof columnSource>;

const registerColumn = z.strictObject({
  key: z.string().regex(/^[a-z0-9_]{1,30}$/),
  label: z.string().trim().max(60),
  source: columnSource,
  shade: z.boolean().default(false),
  total: z.boolean().default(false),
  decimals: decimals.default(2),
});
export type LayoutColumn = z.infer<typeof registerColumn>;

/** The smallest type a register is ever printed in, points. */
export const MIN_TYPE_PT = 6;
export const REGISTER_PAGES = ['A4', 'A3'] as const;
export const REGISTER_FITS = ['split', 'one_sheet'] as const;

export const registerLayoutSchema = z
  .strictObject({
    document: z.literal('register'),
    design: z.enum(['standard', 'columns']),
    title: label,
    ...pageFields,
    daysLabel: heading,
    /**
     * The top of the page. `logo`: the logo and the legal name over a rule. `letterhead`: the
     * company's letterhead image (the name block where it has none).
     */
    frame: z.enum(['logo', 'letterhead']).default('logo'),
    /** The paper a company's own register is printed on, always on its side. */
    page: z.enum(REGISTER_PAGES).default('A4'),
    /** Type size in points; on one sheet it shrinks to fit, never under the smallest. */
    typeSize: z.number().min(MIN_TYPE_PT).max(9).default(7),
    /** Carried onto further sheets with whose row it is repeated, or all on one. */
    fit: z.enum(REGISTER_FITS).default('split'),
    columns: z.array(registerColumn).max(60),
    totalsLabel: label,
    otherEarningsLabel: label,
    otherDeductionsLabel: label,
    otherEmployerLabel: label,
    summaryHeading: heading,
    summary: z
      .array(
        z.strictObject({
          label,
          value: z.discriminatedUnion('type', [
            z.strictObject({ type: z.literal('people') }),
            z.strictObject({ type: z.literal('column'), key: z.string().max(30) }),
          ]),
        }),
      )
      .max(20),
  })
  .refine((v) => new Set(v.columns.map((c) => c.key)).size === v.columns.length, {
    message: 'errors.payrollOutputs.layoutColumnKeys',
  })
  .refine((v) => v.design === 'standard' || v.columns.length > 0, {
    message: 'errors.payrollOutputs.layoutNoColumns',
  })
  .refine(
    (v) =>
      v.summary.every(
        (s) =>
          s.value.type !== 'column' ||
          v.columns.some((c) => c.key === (s.value as { key: string }).key),
      ),
    { message: 'errors.payrollOutputs.layoutSummaryColumn' },
  );
export type RegisterLayout = z.infer<typeof registerLayoutSchema>;

/** Whether a register shows what its run pays, so that it can be tied to the bank file. */
export const tiesToPayments = (layout: RegisterLayout) =>
  layout.design === 'standard' ||
  layout.columns.some((c) => c.source.type === 'total' && c.source.total === 'paid');

export const settlementLayoutSchema = z
  .strictObject({
    document: z.literal('settlement'),
    design: z.enum(['standard', 'sheet']),
    title: label,
    ...pageFields,
    frame: z.enum(['letterhead', 'logo']),
    header: headerRows(SETTLEMENT_FIELDS),
    /** The leave types the "leave balance" field adds up. */
    leaveTypes: z.array(leaveCode).max(10),
    earningsHeading: heading,
    deductionsHeading: heading,
    amountHeading: heading,
    earnings: z.array(lineRow).max(40),
    deductions: z.array(lineRow).max(40),
    otherEarningsLabel: label,
    otherDeductionsLabel: label,
    heldLabel: label,
    /** What payroll pays now: printed whenever the table's net is not that amount. */
    paidLabel: label.default('Paid to you by payroll'),
    recoverableLabel: label,
    gross: total,
    totalDeductions: total,
    net: total,
    symbol: z.boolean(),
    words,
    signatures: z.array(label).max(4),
    notes: z.boolean(),
    fullIdentifiers,
  })
  .refine((v) => oneOtherRow(v.earnings) && oneOtherRow(v.deductions), {
    message: 'errors.payrollOutputs.layoutOtherRow',
  });
export type SettlementLayout = z.infer<typeof settlementLayoutSchema>;

export type DocumentLayout = PayslipLayout | RegisterLayout | SettlementLayout;
export type LayoutOf<D extends LayoutDocument> = Extract<DocumentLayout, { document: D }>;

const schemas = {
  payslip: payslipLayoutSchema,
  register: registerLayoutSchema,
  settlement: settlementLayoutSchema,
} as const;

/** Reads a stored or proposed layout; throws a `ZodError` when it is not one. */
export function parseDocumentLayout<D extends LayoutDocument>(
  document: D,
  value: unknown,
): LayoutOf<D> {
  return schemas[document].parse(value) as LayoutOf<D>;
}

// ---------------------------------------------------------------------------------------------
// The defaults: the product's own papers, exactly as they were before a company could set one.

const field = <S extends string>(source: S, text: string) => [{ source, label: text, empty: '' }];

export const DEFAULT_PAYSLIP_LAYOUT: PayslipLayout = {
  document: 'payslip',
  design: 'standard',
  title: 'Payslip {month} {year}',
  adviceTitle: 'Payment advice {month} {year}',
  frame: 'letterhead',
  headerHeading: '',
  header: [
    field('name', 'Employee'),
    field('employeeCode', 'Employee code'),
    field('designation', 'Designation'),
    field('department', 'Department'),
    field('grade', 'Grade'),
    field('location', 'Location'),
    field('joiningDate', 'Date of joining'),
    field('exitDate', 'Left on'),
    field('pan', 'PAN'),
    field('uan', 'UAN'),
    field('esic', 'ESI number'),
    field('paidOfEmployed', 'Days paid'),
    field('lopDays', 'Loss of pay days'),
  ],
  earningsHeading: 'Earnings',
  deductionsHeading: 'Deductions',
  amountHeading: 'This period',
  earnings: [],
  deductions: [],
  otherEarningsLabel: 'Other earnings',
  otherDeductionsLabel: 'Other deductions',
  gross: { label: 'Gross pay', decimals: 2 },
  totalDeductions: { label: 'Total deductions', decimals: 2 },
  net: { label: 'Net pay', decimals: 2 },
  symbol: true,
  words: { show: true, label: '', style: 'rupees_first' },
  leave: [],
  sections: { ytd: true, employer: true, tax: true, notes: true, bank: true },
  // Counted, so the payslip is one page; the screen still lists them.
  rulesNote: { at: 'foot', as: 'count' },
  // One page: a little smaller, and less blank above and below. A company states its own.
  scale: 0.88,
  marginMm: { top: 12, right: 18, bottom: 18, left: 18 },
  fullIdentifiers: [],
};

export const DEFAULT_REGISTER_LAYOUT: RegisterLayout = {
  document: 'register',
  design: 'standard',
  title: 'Salary register {month} {year}',
  daysLabel: 'Days in month',
  frame: 'logo',
  page: 'A4',
  typeSize: 7,
  fit: 'split',
  columns: [],
  totalsLabel: 'Total',
  otherEarningsLabel: 'Other earnings',
  otherDeductionsLabel: 'Other deductions',
  otherEmployerLabel: 'Other employer contributions',
  summaryHeading: 'Summary',
  summary: [],
};

export const DEFAULT_SETTLEMENT_LAYOUT: SettlementLayout = {
  document: 'settlement',
  design: 'standard',
  title: 'Full and final settlement',
  frame: 'letterhead',
  header: [],
  leaveTypes: [],
  earningsHeading: 'Earnings',
  deductionsHeading: 'Deductions and recoveries',
  amountHeading: 'Amount',
  earnings: [],
  deductions: [],
  otherEarningsLabel: 'Other earnings',
  otherDeductionsLabel: 'Other deductions',
  heldLabel: 'Pay held earlier, paid now',
  paidLabel: 'Paid to you by payroll',
  recoverableLabel: 'Due from you separately (not deducted)',
  gross: { label: 'Gross', decimals: 2 },
  totalDeductions: { label: 'Total deductions', decimals: 2 },
  net: { label: 'Net position', decimals: 2 },
  symbol: true,
  words: { show: false, label: 'In words', style: 'rupees_first' },
  signatures: [],
  notes: true,
  fullIdentifiers: [],
};

export function defaultLayout<D extends LayoutDocument>(document: D): LayoutOf<D> {
  const all = {
    payslip: DEFAULT_PAYSLIP_LAYOUT,
    register: DEFAULT_REGISTER_LAYOUT,
    settlement: DEFAULT_SETTLEMENT_LAYOUT,
  };
  return structuredClone(all[document]) as unknown as LayoutOf<D>;
}

// ---------------------------------------------------------------------------------------------
// Matching pay lines to rows

/** The code a row pattern is compared with: an arrears line without its month. */
export const matchCode = (code: string) =>
  code.replace(/^arrears\.\d{4}-\d{2}-\d{2}\./, 'arrears.');

/** How well a pattern names a code: exact beats the longest prefix; -1 when it does not. */
export function patternScore(rule: string, code: string): number {
  if (rule.endsWith('*')) {
    const prefix = rule.slice(0, -1);
    return code.startsWith(prefix) ? prefix.length : -1;
  }
  return rule === code ? Number.MAX_SAFE_INTEGER : -1;
}

/** The index of the row that names the code best, or null when none does. */
export function rowFor(rows: readonly { lines: readonly string[] }[], code: string): number | null {
  const key = matchCode(code);
  let best: number | null = null;
  let bestScore = -1;
  rows.forEach((row, index) => {
    for (const rule of row.lines) {
      const score = patternScore(rule, key);
      if (score > bestScore) {
        best = index;
        bestScore = score;
      }
    }
  });
  return best;
}

export interface GroupedRow<T> {
  label: string;
  items: T[];
  empty: 'zero' | 'blank';
  decimals: 0 | 2;
  /** The row the unnamed lines went to (the company's, or one added for them). */
  other: boolean;
}

/**
 * The company's rows with their lines. A line no row names goes to the row marked "other", or to
 * a row added at the end: it is never left out. A row with nothing is dropped unless it always
 * prints.
 */
export function groupLines<T>(
  rows: readonly LineRow[],
  items: readonly T[],
  codeOf: (item: T) => string,
  otherLabel: string,
): GroupedRow<T>[] {
  const out: (GroupedRow<T> & { always: boolean })[] = rows.map((r) => ({
    label: r.label,
    items: [],
    empty: r.empty,
    decimals: r.decimals,
    other: r.other,
    always: r.always,
  }));
  for (const item of items) {
    const at = rowFor(rows, codeOf(item));
    let target = at === null ? out.find((r) => r.other) : out[at];
    if (!target) {
      target = {
        label: otherLabel,
        items: [],
        empty: 'zero',
        decimals: 2,
        other: true,
        always: false,
      };
      out.push(target);
    }
    target.items.push(item);
  }
  return out.filter((r) => r.always || r.items.length > 0).map(({ always: _a, ...r }) => r);
}

/** The codes no row names (the layout screen warns about each). */
export function unmappedCodes(
  rows: readonly { lines: readonly string[] }[],
  codes: readonly string[],
): string[] {
  return [...new Set(codes.filter((c) => rowFor(rows, c) === null).map(matchCode))].sort();
}

// ---------------------------------------------------------------------------------------------
// Printing

/** An amount as printed to a precision: whole rupees round half up, away from zero. */
export function rounded(paise: bigint, places: 0 | 2): bigint {
  if (places === 2) return paise;
  const abs = paise < 0n ? -paise : paise;
  const whole = ((abs + 50n) / 100n) * 100n;
  return paise < 0n ? -whole : whole;
}

/** Whole rupees (half up, away from zero) or two decimals, with or without the sign. */
export function money(paise: bigint, places: 0 | 2, symbol: boolean): string {
  const shown = inr(rounded(paise, places));
  return `${symbol ? '₹' : ''}${places === 0 ? shown.slice(0, -3) : shown}`;
}

/** The amount in words, to the same precision as the figure beside it. Negative: "Minus …". */
export function inWords(paise: bigint, style: WordStyle, places: 0 | 2): string {
  const sign = paise < 0n ? 'Minus ' : '';
  let abs = paise < 0n ? -paise : paise;
  if (places === 0) abs = ((abs + 50n) / 100n) * 100n;
  if (style === 'rupees_first' && !sign) return amountInWords(abs);
  const core =
    abs % 100n === 0n
      ? numberInWords(abs / 100n)
      : `${numberInWords(abs / 100n)} and ${numberInWords(abs % 100n)} Paise`;
  if (style === 'rupees_first') return `Rupees ${sign}${core} Only`;
  if (style === 'rupees_last') return `${sign}${core} Rupees Only`;
  return `${sign}${core} Only`;
}

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** Fills {month} {mon} {year} {yy} from a date in the month. */
export function fillTitle(template: string, iso: string): string {
  const [y, m] = iso.split('-') as [string, string];
  const month = MONTH_NAMES[Number(m) - 1]!;
  return template
    .replaceAll('{month}', month)
    .replaceAll('{mon}', month.slice(0, 3))
    .replaceAll('{year}', y)
    .replaceAll('{yy}', y.slice(2));
}

export function daysInMonth(iso: string): number {
  const [y, m] = iso.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Thousandths of a day as text: "2", "1.5", "0.125". */
export function daysText(milli: number): string {
  const sign = milli < 0 ? '-' : '';
  const abs = Math.abs(milli);
  const rest = String(abs % 1000)
    .padStart(3, '0')
    .replace(/0+$/, '');
  return `${sign}${Math.floor(abs / 1000)}${rest ? `.${rest}` : ''}`;
}

/** One leave type's figures for a period, as stored with a document. Thousandths of a day. */
export interface LeaveFigures {
  code: string;
  opening: number;
  credited: number;
  /** Taken, lapsed and encashed are positive; adjusted is signed. */
  taken: number;
  lapsed: number;
  encashed: number;
  adjusted: number;
  closing: number;
}

export function leaveValue(
  figures: readonly LeaveFigures[],
  types: readonly string[],
  measure: LeaveMeasure,
): number {
  return figures.filter((f) => types.includes(f.code)).reduce((sum, f) => sum + f[measure], 0);
}

/** A name with the person's title before it, where one is held. */
export const titledName = (name: string, title: string | null | undefined) =>
  title ? `${title} ${name}` : name;

export const escapeText = (v: string) =>
  v
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
