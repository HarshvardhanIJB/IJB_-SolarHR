import { z } from 'zod';

/*
 * Bank file layouts are data. A layout names the columns (or the fixed positions), the field each
 * takes, how dates and amounts are written, the header and trailer rows and, for the bank's answer,
 * how its response file is read. Adding a bank is adding a layout; nothing here knows a bank.
 */

/** What a detail row (one payment) can carry. */
export const DETAIL_FIELDS = [
  'beneficiaryName',
  'accountNumber',
  'ifsc',
  'bankName',
  'accountType',
  'amount',
  'narration',
  'reference',
  'sequence',
  'debitAccount',
  'valueDate',
  'literal',
] as const;
/** What a header or trailer row can carry. */
export const FRAME_FIELDS = [
  'debitAccount',
  'debitIfsc',
  'debitName',
  'valueDate',
  'fileDate',
  'count',
  'total',
  'batch',
  'literal',
] as const;
export type DetailField = (typeof DETAIL_FIELDS)[number];
export type FrameField = (typeof FRAME_FIELDS)[number];

export const DATE_FORMATS = [
  'dd/MM/yyyy',
  'ddMMyyyy',
  'yyyyMMdd',
  'yyyy-MM-dd',
  'dd-MMM-yyyy',
] as const;
export type BankDateFormat = (typeof DATE_FORMATS)[number];

const columnBase = {
  /** The heading of the column in a delimited file that has a column header row. */
  heading: z.string().max(40).optional(),
  /** Fixed text, for a column whose field is `literal`. */
  literal: z.string().max(60).optional(),
  /** Text with `{month}`, `{payDate}` and `{sequence}` filled in (narration, reference). */
  template: z.string().max(80).optional(),
  /** Most characters the value may have; longer is refused, never cut. */
  maxLength: z.number().int().min(1).max(200).optional(),
  /** Fixed width layouts: width in characters, alignment and the padding character. */
  width: z.number().int().min(1).max(200).optional(),
  align: z.enum(['left', 'right']).optional(),
  pad: z.string().length(1).optional(),
  required: z.boolean().optional(),
};

export const detailColumnSchema = z.object({ field: z.enum(DETAIL_FIELDS), ...columnBase });
export const frameColumnSchema = z.object({ field: z.enum(FRAME_FIELDS), ...columnBase });
export type DetailColumn = z.infer<typeof detailColumnSchema>;
export type FrameColumn = z.infer<typeof frameColumnSchema>;

export const PAYMENT_STATUSES = ['paid', 'failed', 'returned', 'sent'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const responseSchema = z.object({
  kind: z.enum(['delimited', 'fixed']),
  delimiter: z.enum([',', '|', ';', '\t']).optional(),
  /** Lines at the top that are not payments (a column header, a banner). */
  skipLines: z.number().int().min(0).max(10).default(0),
  /** Lines at the bottom that are not payments (a trailer). */
  skipTrailing: z.number().int().min(0).max(10).default(0),
  columns: z
    .array(
      z.object({
        field: z.enum(['reference', 'status', 'reason', 'date', 'amount', 'bankReference']),
        /** Delimited: 0-based column. */
        index: z.number().int().min(0).max(60).optional(),
        /** Fixed: 0-based start and width. */
        start: z.number().int().min(0).max(400).optional(),
        width: z.number().int().min(1).max(200).optional(),
      }),
    )
    .min(2)
    .max(10),
  dateFormat: z.enum(DATE_FORMATS),
  amountFormat: z.enum(['rupees_2dp', 'paise']),
  /** The bank's own status codes, upper case, and what each means here. */
  statusMap: z.record(z.string().min(1).max(40), z.enum(PAYMENT_STATUSES)),
});
export type ResponseDefinition = z.infer<typeof responseSchema>;

export const layoutSchema = z.object({
  version: z.literal(1),
  kind: z.enum(['delimited', 'fixed']),
  delimiter: z.enum([',', '|', ';', '\t']).optional(),
  lineEnding: z.enum(['lf', 'crlf']),
  charset: z.enum(['ascii', 'utf8']),
  dateFormat: z.enum(DATE_FORMATS),
  amountFormat: z.enum(['rupees_2dp', 'paise']),
  uppercase: z.boolean().default(false),
  /** Delimited only: a first row with the column headings. */
  columnHeaders: z.boolean().default(false),
  header: z.array(frameColumnSchema).max(20).nullable(),
  detail: z.array(detailColumnSchema).min(1).max(40),
  trailer: z.array(frameColumnSchema).max(20).nullable(),
  /** Writes one file for the debit bank's own customers and one for everyone else. */
  splitSameBank: z.boolean().default(false),
  fileExtension: z.enum(['csv', 'txt']),
  response: responseSchema.nullable().default(null),
});
export type LayoutDefinition = z.infer<typeof layoutSchema>;

export interface LayoutProblem {
  code: string;
  field?: string;
  index?: number;
}

/** Checks that a layout can be used: the fields a payment needs, widths for fixed layouts. */
export function validateLayout(def: LayoutDefinition): LayoutProblem[] {
  const out: LayoutProblem[] = [];
  const fields = new Set(def.detail.map((c) => c.field));
  for (const need of ['beneficiaryName', 'accountNumber', 'ifsc', 'amount', 'reference'] as const)
    if (!fields.has(need)) out.push({ code: 'LAYOUT_MISSING_FIELD', field: need });
  if (def.kind === 'delimited' && !def.delimiter) out.push({ code: 'LAYOUT_NO_DELIMITER' });
  if (def.kind === 'fixed') {
    const all: [string, (DetailColumn | FrameColumn)[]][] = [
      ['detail', def.detail],
      ['header', def.header ?? []],
      ['trailer', def.trailer ?? []],
    ];
    for (const [part, columns] of all)
      columns.forEach((c, index) => {
        if (!c.width) out.push({ code: 'LAYOUT_NO_WIDTH', field: `${part}.${c.field}`, index });
      });
  }
  for (const [part, columns] of [
    ['detail', def.detail],
    ['header', def.header ?? []],
    ['trailer', def.trailer ?? []],
  ] as [string, (DetailColumn | FrameColumn)[]][])
    columns.forEach((c, index) => {
      if (c.field === 'literal' && c.literal === undefined)
        out.push({ code: 'LAYOUT_NO_LITERAL', field: `${part}.literal`, index });
    });
  if (def.response) {
    const r = def.response;
    const has = new Set(r.columns.map((c) => c.field));
    for (const need of ['reference', 'status'] as const)
      if (!has.has(need)) out.push({ code: 'RESPONSE_MISSING_FIELD', field: need });
    if (r.kind === 'delimited' && !r.delimiter) out.push({ code: 'LAYOUT_NO_DELIMITER' });
    for (const c of r.columns) {
      if (r.kind === 'delimited' && c.index === undefined)
        out.push({ code: 'RESPONSE_NO_POSITION', field: c.field });
      if (r.kind === 'fixed' && (c.start === undefined || c.width === undefined))
        out.push({ code: 'RESPONSE_NO_POSITION', field: c.field });
    }
  }
  return out;
}

/** Parses stored layout JSON; throws a zod error on a shape that is not a layout. */
export function parseLayout(value: unknown): LayoutDefinition {
  return layoutSchema.parse(value);
}
