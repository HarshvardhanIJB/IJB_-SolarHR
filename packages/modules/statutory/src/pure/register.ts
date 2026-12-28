/*
 * Statutory registers are templates stored as data: a title, the columns and where each column's
 * value comes from. A state's own format is a new template (a data change), not code. The sources are
 * a closed list per kind; what a source means is fixed here, how it is laid out is the template's.
 */
import { z } from 'zod';

export const REGISTER_FORMAT = 'solarhr.register-template/1' as const;
export const REGISTER_KINDS = ['wage', 'attendance', 'deductions', 'leave', 'overtime'] as const;
export type RegisterKind = (typeof REGISTER_KINDS)[number];

export const REGISTER_SOURCES: Record<RegisterKind, readonly string[]> = {
  wage: [
    'serial',
    'employee_code',
    'name',
    'days_payable',
    'lop_days',
    'gross',
    'pf_employee',
    'esi_employee',
    'pt',
    'lwf',
    'tds',
    'other_deductions',
    'deductions',
    'net',
    'employer_contributions',
  ],
  attendance: [
    'serial',
    'employee_code',
    'name',
    'days',
    'present',
    'absent',
    'leave',
    'holiday',
    'weekly_off',
    'payable',
  ],
  deductions: ['serial', 'employee_code', 'name', 'nature', 'description', 'amount'],
  leave: [
    'serial',
    'employee_code',
    'name',
    'leave_type',
    'opening',
    'accrued_year',
    'taken_year',
    'closing',
  ],
  overtime: [
    'serial',
    'employee_code',
    'name',
    'date',
    'normal_hours',
    'overtime_hours',
    'statutory_hours',
    'basis',
    'paid_as',
    'rate',
    'amount',
    'holiday_amount',
    'statutory_amount',
    'difference',
    'approved_by',
    'consent',
    'rest_day',
    'verified_by',
  ],
};

export const registerTemplateSchema = z.strictObject({
  format: z.literal(REGISTER_FORMAT),
  kind: z.enum(REGISTER_KINDS),
  title: z.string().min(1).max(120),
  subtitle: z.string().max(200).optional(),
  orientation: z.enum(['landscape', 'portrait']).default('landscape'),
  /**
   * Print the legal entity's logo and letterhead. Off unless chosen: a prescribed register has its
   * own heading.
   */
  letterhead: z.boolean().optional(),
  columns: z
    .array(
      z.strictObject({
        source: z.string().min(1).max(40),
        heading: z.string().min(1).max(60),
        align: z.enum(['left', 'right', 'center']).optional(),
      }),
    )
    .min(1)
    .max(60),
  /** Sources that get a total row at the foot (amounts and counts only). */
  totals: z.array(z.string().max(40)).max(30).default([]),
  source: z.string().max(400),
});
export type RegisterTemplate = z.infer<typeof registerTemplateSchema>;

export function validateTemplate(t: RegisterTemplate): string[] {
  const problems: string[] = [];
  const allowed = new Set(REGISTER_SOURCES[t.kind]);
  for (const c of t.columns)
    if (!allowed.has(c.source)) problems.push(`unknown source ${c.source}`);
  const seen = new Set<string>();
  for (const c of t.columns) {
    if (seen.has(c.source)) problems.push(`source ${c.source} used twice`);
    seen.add(c.source);
  }
  for (const s of t.totals) if (!seen.has(s)) problems.push(`total ${s} is not a column`);
  return problems;
}

export type Cell = string | number | bigint | null;

export interface RegisterTable {
  title: string;
  subtitle: string;
  headings: string[];
  aligns: ('left' | 'right' | 'center')[];
  /** Per column, whether its cells are money in paise (shown with two decimals). */
  money: boolean[];
  rows: Cell[][];
  totals: (Cell | null)[] | null;
}

const MONEY_SOURCES = new Set([
  'gross',
  'pf_employee',
  'esi_employee',
  'pt',
  'lwf',
  'tds',
  'other_deductions',
  'deductions',
  'net',
  'employer_contributions',
  'amount',
  'rate',
  'holiday_amount',
  'statutory_amount',
  'difference',
]);
const COUNT_SOURCES = new Set([
  'present',
  'absent',
  'leave',
  'holiday',
  'weekly_off',
  'payable',
  'normal_hours',
  'overtime_hours',
  'statutory_hours',
]);

/** Lays rows keyed by source out in a template's columns, with the total row the template asks for. */
export function layoutTable(
  template: RegisterTemplate,
  subtitle: string,
  rows: readonly Record<string, Cell>[],
  dayColumns: readonly string[] = [],
): RegisterTable {
  const headings: string[] = [];
  const aligns: RegisterTable['aligns'] = [];
  const money: boolean[] = [];
  const keys: string[] = [];
  for (const c of template.columns) {
    if (c.source === 'days') {
      dayColumns.forEach((label, i) => {
        headings.push(label);
        aligns.push('center');
        money.push(false);
        keys.push(`day_${i + 1}`);
      });
      continue;
    }
    headings.push(c.heading);
    money.push(MONEY_SOURCES.has(c.source));
    aligns.push(
      c.align ?? (MONEY_SOURCES.has(c.source) || COUNT_SOURCES.has(c.source) ? 'right' : 'left'),
    );
    keys.push(c.source);
  }
  const body = rows.map((r, i) => keys.map((k) => (k === 'serial' ? i + 1 : (r[k] ?? null))));
  let totals: RegisterTable['totals'] = null;
  if (template.totals.length > 0) {
    totals = keys.map((k, j) => {
      if (j === 0) return 'Total';
      if (!template.totals.includes(k)) return null;
      let sum = 0n;
      let any = false;
      for (const row of body) {
        const v = row[j];
        if (typeof v === 'bigint') {
          sum += v;
          any = true;
        } else if (typeof v === 'number') {
          sum += BigInt(Math.round(v * 1000));
          any = true;
        }
      }
      if (!any) return null;
      return money[j] ? sum : Number(sum) / 1000;
    });
  }
  return { title: template.title, subtitle, headings, aligns, money, rows: body, totals };
}
