import { z } from 'zod';
import { ValidationError } from '../errors';

/*
 * Merge fields of a template: declared with a type, validated and formatted by the platform.
 * Money is integer paise (bigint) and prints as Indian rupees; dates print in an explicit format;
 * sensitive fields print masked unless the caller may reveal them.
 */

export const fieldTypes = [
  'text',
  'multiline',
  'integer',
  'money',
  'date',
  'boolean',
  'choice',
] as const;
export type FieldType = (typeof fieldTypes)[number];

export const dateFormats = ['dd MMM yyyy', 'd MMMM yyyy', 'dd/MM/yyyy', 'yyyy-MM-dd'] as const;
export type DateFormat = (typeof dateFormats)[number];

export const FIELD_KEY = /^[a-z][A-Za-z0-9_]{0,39}$/;

export const mergeFieldSchema = z
  .object({
    key: z.string().regex(FIELD_KEY),
    label: z.string().min(1).max(80),
    type: z.enum(fieldTypes),
    required: z.boolean().default(true),
    /** Rendered masked unless the caller holds the reveal permission. */
    sensitive: z.boolean().default(false),
    /** Required for `date` fields: how the date is written. */
    format: z.enum(dateFormats).optional(),
    options: z.array(z.string().min(1).max(80)).min(1).max(50).optional(),
    maxLength: z.number().int().min(1).max(4000).optional(),
  })
  .superRefine((field, ctx) => {
    if (field.type === 'date' && !field.format) {
      ctx.addIssue({
        code: 'custom',
        message: 'date fields need an explicit format',
        path: ['format'],
      });
    }
    if (field.type === 'choice' && !field.options) {
      ctx.addIssue({ code: 'custom', message: 'choice fields need options', path: ['options'] });
    }
  });

export type MergeField = z.infer<typeof mergeFieldSchema>;

/** Fields the renderer supplies itself, written `{{@name}}`. They cannot be passed as data. */
export const systemFieldKeys = [
  'letterNumber',
  'issueDate',
  'entityName',
  'entityAddress',
  'entityCin',
] as const;
export type SystemFieldKey = (typeof systemFieldKeys)[number];

export type MergeValue = string | number | bigint | boolean | null | undefined;
export type MergeData = Record<string, MergeValue>;

export class TemplateError extends ValidationError {
  constructor(
    code: string,
    readonly fields: string[] = [],
  ) {
    super(code, `${code}${fields.length ? `: ${fields.join(', ')}` : ''}`);
  }
}

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sept',
  'Oct',
  'Nov',
  'Dec',
];
const MONTHS_LONG = [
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

export function isRealDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

export function formatDate(value: string, format: DateFormat): string {
  const [y, m, d] = value.split('-') as [string, string, string];
  const month = Number(m) - 1;
  switch (format) {
    case 'dd MMM yyyy':
      return `${d} ${MONTHS[month]} ${y}`;
    case 'd MMMM yyyy':
      return `${Number(d)} ${MONTHS_LONG[month]} ${y}`;
    case 'dd/MM/yyyy':
      return `${d}/${m}/${y}`;
    case 'yyyy-MM-dd':
      return value;
  }
}

/** Indian digit grouping (12,34,567) of a non-negative integer string. */
function groupIndian(digits: string): string {
  if (digits.length <= 3) return digits;
  const last3 = digits.slice(-3);
  const rest = digits.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${rest},${last3}`;
}

/** ₹ amount from integer paise, e.g. 123456789n → "₹12,34,567.89". No floating point involved. */
export function formatRupees(paise: bigint): string {
  const negative = paise < 0n;
  const absolute = negative ? -paise : paise;
  const rupees = absolute / 100n;
  const fraction = (absolute % 100n).toString().padStart(2, '0');
  return `${negative ? '-' : ''}₹${groupIndian(rupees.toString())}.${fraction}`;
}

/** Accepts bigint or a digit string of paise; refuses numbers (no floats near money). */
export function toPaise(value: MergeValue): bigint | null {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'string' && /^-?\d{1,18}$/.test(value)) return BigInt(value);
  return null;
}

export function maskText(value: string): string {
  const keep = value.length > 6 ? 4 : 0;
  return `${'X'.repeat(Math.max(value.length - keep, 4))}${keep ? value.slice(-keep) : ''}`;
}

/** The printed form of one validated value. */
export function formatValue(field: MergeField, value: MergeValue, reveal: boolean): string {
  if (field.sensitive && !reveal) {
    return field.type === 'money' ? '₹XXXXXX' : maskText(String(value ?? ''));
  }
  switch (field.type) {
    case 'money':
      return formatRupees(toPaise(value)!);
    case 'date':
      return formatDate(String(value), field.format!);
    case 'boolean':
      return value ? 'Yes' : 'No';
    default:
      return String(value);
  }
}

/** Throws a TemplateError naming the field when the value does not suit its declaration. */
export function validateValue(field: MergeField, value: MergeValue): void {
  const bad = () => new TemplateError('errors.templates.invalidField', [field.key]);
  switch (field.type) {
    case 'text':
    case 'multiline': {
      const limit = field.maxLength ?? (field.type === 'multiline' ? 4000 : 500);
      if (typeof value !== 'string' || value.length > limit) throw bad();
      return;
    }
    case 'integer':
      if (
        !(typeof value === 'number' && Number.isSafeInteger(value)) &&
        !(typeof value === 'string' && /^-?\d{1,15}$/.test(value))
      ) {
        throw bad();
      }
      return;
    case 'money':
      if (toPaise(value) === null) throw bad();
      return;
    case 'date':
      if (typeof value !== 'string' || !isRealDate(value)) throw bad();
      return;
    case 'boolean':
      if (typeof value !== 'boolean') throw bad();
      return;
    case 'choice':
      if (typeof value !== 'string' || !field.options!.includes(value)) throw bad();
      return;
  }
}
