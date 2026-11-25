import { z } from 'zod';

/*
 * A statutory file layout is data: which columns a return file has, their types and limits, the
 * separators, and which columns the validator adds up. Layouts are versioned, effective-dated and
 * marked unverified until a consultant has confirmed them against the current portal specification.
 * The field names a renderer can fill are fixed per kind of file (the data model); everything about
 * how they appear in the file is the layout's.
 */

export const LAYOUT_FORMAT = 'solarhr.statutory-layout/1' as const;
export const LAYOUT_KINDS = ['pf_ecr', 'esi_sheet', 'pt_statement', 'lwf_statement'] as const;
export type LayoutKind = (typeof LAYOUT_KINDS)[number];

/** The filing kind each layout kind belongs to. */
export const FILING_OF_LAYOUT: Record<LayoutKind, 'pf' | 'esi' | 'pt' | 'lwf'> = {
  pf_ecr: 'pf',
  esi_sheet: 'esi',
  pt_statement: 'pt',
  lwf_statement: 'lwf',
};

/** Fields a renderer can fill, per kind of file, and what they hold. */
export const FIELD_CATALOGUE: Record<
  LayoutKind,
  Record<string, 'text' | 'amount' | 'days' | 'date'>
> = {
  pf_ecr: {
    uan: 'text',
    member_name: 'text',
    gross_wages: 'amount',
    epf_wages: 'amount',
    eps_wages: 'amount',
    edli_wages: 'amount',
    epf_contribution: 'amount',
    eps_contribution: 'amount',
    epf_eps_diff: 'amount',
    ncp_days: 'days',
    refund_advances: 'amount',
  },
  esi_sheet: {
    ip_number: 'text',
    ip_name: 'text',
    days_worked: 'days',
    total_wages: 'amount',
    reason_code: 'text',
    last_working_day: 'date',
  },
  pt_statement: {
    employee_code: 'text',
    employee_name: 'text',
    gross_wages: 'amount',
    pt_amount: 'amount',
  },
  lwf_statement: {
    employee_code: 'text',
    employee_name: 'text',
    employee_contribution: 'amount',
    employer_contribution: 'amount',
    total_contribution: 'amount',
  },
};

/** Fields every layout of a kind must carry (a file without them cannot be a return). */
export const REQUIRED_FIELDS: Record<LayoutKind, readonly string[]> = {
  pf_ecr: [
    'uan',
    'member_name',
    'gross_wages',
    'epf_wages',
    'eps_wages',
    'edli_wages',
    'epf_contribution',
    'eps_contribution',
    'epf_eps_diff',
    'ncp_days',
    'refund_advances',
  ],
  esi_sheet: [
    'ip_number',
    'ip_name',
    'days_worked',
    'total_wages',
    'reason_code',
    'last_working_day',
  ],
  pt_statement: ['employee_code', 'employee_name', 'gross_wages', 'pt_amount'],
  lwf_statement: [
    'employee_code',
    'employee_name',
    'employee_contribution',
    'employer_contribution',
  ],
};

export const SUMMARY_KEYS = [
  'members',
  'total_wages',
  'employee_contribution',
  'employer_contribution',
  'total_contribution',
] as const;
export type SummaryKey = (typeof SUMMARY_KEYS)[number];

const field = z.string().regex(/^[a-z][a-z0-9_]{0,40}$/);
const rounding = z.enum(['refuse', 'nearest', 'down', 'up']);

export const columnSchema = z.strictObject({
  field,
  heading: z.string().min(1).max(80),
  type: z.enum(['text', 'digits', 'integer', 'amount', 'date']),
  required: z.boolean().default(true),
  minLength: z.number().int().min(0).max(200).optional(),
  maxLength: z.number().int().min(1).max(200).optional(),
  exactLength: z.number().int().min(1).max(200).optional(),
  /** Regular expression source a text cell must match (checked in full). */
  pattern: z.string().max(200).optional(),
  /** Amounts: whole rupees, or paise written with `decimals` places. */
  unit: z.enum(['rupees', 'paise']).optional(),
  rounding: rounding.optional(),
  decimals: z.number().int().min(0).max(2).optional(),
  dateFormat: z.enum(['DD/MM/YYYY', 'DD-MM-YYYY', 'YYYY-MM-DD']).optional(),
  /** The validator adds this column up and compares it with the file's own totals. */
  total: z.boolean().default(false),
});
export type LayoutColumn = z.infer<typeof columnSchema>;

export const layoutSchema = z.strictObject({
  format: z.literal(LAYOUT_FORMAT),
  kind: z.enum(LAYOUT_KINDS),
  medium: z.enum(['text', 'xlsx']),
  extension: z.string().regex(/^[a-z0-9]{2,5}$/),
  delimiter: z.string().min(1).max(5).optional(),
  lineEnding: z.enum(['LF', 'CRLF']).default('LF'),
  header: z.boolean().default(false),
  sheetName: z.string().min(1).max(31).optional(),
  /** A control sheet (Excel) listing the file's own counts and totals. */
  summary: z
    .array(z.strictObject({ key: z.enum(SUMMARY_KEYS), heading: z.string().min(1).max(80) }))
    .max(10)
    .optional(),
  columns: z.array(columnSchema).min(1).max(40),
  /** Where the structure comes from, in words (never a claim that it is verified). */
  source: z.string().max(400),
});
export type LayoutDefinition = z.infer<typeof layoutSchema>;

export interface LayoutIssue {
  code:
    | 'DUPLICATE_FIELD'
    | 'UNKNOWN_FIELD'
    | 'MISSING_FIELD'
    | 'NO_DELIMITER'
    | 'BAD_TYPE'
    | 'BAD_PATTERN'
    | 'BAD_LENGTH'
    | 'AMOUNT_RULE';
  field: string | null;
}

/** Everything the schema cannot say: fields exist for the kind, every required field is present, amount columns say their unit. */
export function validateLayout(layout: LayoutDefinition): LayoutIssue[] {
  const issues: LayoutIssue[] = [];
  const catalogue = FIELD_CATALOGUE[layout.kind];
  const seen = new Set<string>();
  for (const c of layout.columns) {
    if (seen.has(c.field)) issues.push({ code: 'DUPLICATE_FIELD', field: c.field });
    seen.add(c.field);
    const kind = catalogue[c.field];
    if (!kind) {
      issues.push({ code: 'UNKNOWN_FIELD', field: c.field });
      continue;
    }
    const typeOk =
      (kind === 'amount' && c.type === 'amount') ||
      (kind === 'days' && (c.type === 'integer' || c.type === 'digits')) ||
      (kind === 'date' && c.type === 'date') ||
      (kind === 'text' && (c.type === 'text' || c.type === 'digits'));
    if (!typeOk) issues.push({ code: 'BAD_TYPE', field: c.field });
    if (c.type === 'amount' && (!c.unit || !c.rounding))
      issues.push({ code: 'AMOUNT_RULE', field: c.field });
    if (c.type === 'amount' && c.unit === 'paise' && c.decimals === undefined)
      issues.push({ code: 'AMOUNT_RULE', field: c.field });
    if ((c.type === 'integer' || c.type === 'digits') && kind === 'days' && !c.rounding)
      issues.push({ code: 'AMOUNT_RULE', field: c.field });
    if (c.type === 'date' && !c.dateFormat) issues.push({ code: 'BAD_TYPE', field: c.field });
    if (c.pattern) {
      try {
        new RegExp(`^(?:${c.pattern})$`);
      } catch {
        issues.push({ code: 'BAD_PATTERN', field: c.field });
      }
    }
    if (c.minLength && c.maxLength && c.minLength > c.maxLength)
      issues.push({ code: 'BAD_LENGTH', field: c.field });
    if (c.total && c.type !== 'amount' && c.type !== 'integer')
      issues.push({ code: 'BAD_TYPE', field: c.field });
  }
  for (const f of REQUIRED_FIELDS[layout.kind])
    if (!seen.has(f)) issues.push({ code: 'MISSING_FIELD', field: f });
  if (layout.medium === 'text' && !layout.delimiter)
    issues.push({ code: 'NO_DELIMITER', field: null });
  return issues;
}
