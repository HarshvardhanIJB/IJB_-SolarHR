import { createHash } from 'node:crypto';
import { paiseDigits, plainRupees, parseRupees, sum } from './money';
import type {
  BankDateFormat,
  DetailColumn,
  FrameColumn,
  LayoutDefinition,
  PaymentStatus,
  ResponseDefinition,
} from './layout';

/*
 * Writes a bank file from a layout and reads the bank's answer through the same kind of layout.
 * Nothing is cut to fit: a value longer than its column, a character the file cannot hold, a missing
 * required value are problems, and a file with any problem is not produced. Amounts are integer
 * paise written as text; there is no floating point.
 */

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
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

export function formatBankDate(iso: string, format: BankDateFormat): string {
  const [y, m, d] = iso.split('-') as [string, string, string];
  switch (format) {
    case 'dd/MM/yyyy':
      return `${d}/${m}/${y}`;
    case 'ddMMyyyy':
      return `${d}${m}${y}`;
    case 'yyyyMMdd':
      return `${y}${m}${d}`;
    case 'yyyy-MM-dd':
      return iso;
    case 'dd-MMM-yyyy':
      return `${d}-${MONTHS[Number(m) - 1]}-${y}`;
  }
}

/** Reads a date written in the layout's format back to YYYY-MM-DD, or null when it does not fit. */
export function parseBankDate(text: string, format: BankDateFormat): string | null {
  const t = text.trim();
  let y: string, m: string, d: string;
  switch (format) {
    case 'dd/MM/yyyy': {
      const x = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(t);
      if (!x) return null;
      [, d, m, y] = x as unknown as [string, string, string, string];
      break;
    }
    case 'ddMMyyyy': {
      const x = /^(\d{2})(\d{2})(\d{4})$/.exec(t);
      if (!x) return null;
      [, d, m, y] = x as unknown as [string, string, string, string];
      break;
    }
    case 'yyyyMMdd': {
      const x = /^(\d{4})(\d{2})(\d{2})$/.exec(t);
      if (!x) return null;
      [, y, m, d] = x as unknown as [string, string, string, string];
      break;
    }
    case 'yyyy-MM-dd': {
      const x = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
      if (!x) return null;
      [, y, m, d] = x as unknown as [string, string, string, string];
      break;
    }
    case 'dd-MMM-yyyy': {
      const x = /^(\d{2})-([A-Za-z]{3})-(\d{4})$/.exec(t);
      if (!x) return null;
      const index = MONTHS.indexOf(x[2]!.toUpperCase());
      if (index < 0) return null;
      d = x[1]!;
      y = x[3]!;
      m = String(index + 1).padStart(2, '0');
      break;
    }
  }
  const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  const iso = `${y}-${m}-${d}`;
  return date.toISOString().slice(0, 10) === iso ? iso : null;
}

export interface PayoutRow {
  reference: string;
  beneficiaryName: string;
  accountNumber: string;
  ifsc: string;
  bankName: string;
  accountType: string;
  /** Paise, positive. */
  amount: bigint;
}

export interface DebitAccountFacts {
  number: string;
  ifsc: string;
  name: string;
}

export interface BankFileContext {
  debit: DebitAccountFacts;
  /** The day the money moves (YYYY-MM-DD). */
  valueDate: string;
  /** The day the file is made (YYYY-MM-DD). */
  fileDate: string;
  /** A batch number shown in headers (text). */
  batch: string;
  /** First day of the pay period, for `{month}`. */
  periodFrom: string;
  payDate: string;
}

export interface FileProblem {
  code:
    | 'TOO_LONG'
    | 'MISSING_VALUE'
    | 'BAD_CHARACTER'
    | 'NOT_ASCII'
    | 'BAD_AMOUNT'
    | 'EMPTY_FILE'
    | 'DUPLICATE_REFERENCE';
  /** The payment reference of the row, or null for header/trailer. */
  reference: string | null;
  field: string;
}

export interface BuiltBankFile {
  ok: true;
  text: string;
  bytes: Buffer;
  count: number;
  total: bigint;
  /** First 16 hex characters of the SHA-256 of the file, in groups of four. */
  controlHash: string;
  sha256: string;
}
export interface RefusedBankFile {
  ok: false;
  problems: FileProblem[];
}

const EOL = { lf: '\n', crlf: '\r\n' } as const;

function fill(template: string, ctx: BankFileContext, sequence: number): string {
  const [y, m] = ctx.periodFrom.split('-') as [string, string];
  return template
    .replace(/\{month\}/g, `${MONTH_NAMES[Number(m) - 1]} ${y}`)
    .replace(/\{payDate\}/g, ctx.payDate)
    .replace(/\{sequence\}/g, String(sequence));
}

type AnyColumn = DetailColumn | FrameColumn;

function valueOf(
  column: AnyColumn,
  layout: LayoutDefinition,
  ctx: BankFileContext,
  row: PayoutRow | null,
  frame: { count: number; total: bigint },
  sequence: number,
): string {
  const money = (v: bigint) => (layout.amountFormat === 'paise' ? paiseDigits(v) : plainRupees(v));
  const date = (iso: string) => formatBankDate(iso, layout.dateFormat);
  switch (column.field) {
    case 'literal':
      return column.literal ?? '';
    case 'debitAccount':
      return ctx.debit.number;
    case 'debitIfsc':
      return ctx.debit.ifsc;
    case 'debitName':
      return ctx.debit.name;
    case 'valueDate':
      return date(ctx.valueDate);
    case 'fileDate':
      return date(ctx.fileDate);
    case 'count':
      return String(frame.count);
    case 'total':
      return money(frame.total);
    case 'batch':
      return ctx.batch;
    case 'sequence':
      return String(sequence);
    case 'amount':
      return row ? money(row.amount) : '';
    case 'beneficiaryName':
      return row?.beneficiaryName ?? '';
    case 'accountNumber':
      return row?.accountNumber ?? '';
    case 'ifsc':
      return row?.ifsc ?? '';
    case 'bankName':
      return row?.bankName ?? '';
    case 'accountType':
      return row?.accountType ?? '';
    case 'reference':
      return row ? (column.template ? fill(column.template, ctx, sequence) : row.reference) : '';
    case 'narration':
      return column.template ? fill(column.template, ctx, sequence) : '';
  }
}

function quoteIfNeeded(value: string, delimiter: string): string {
  if (
    value.includes(delimiter) ||
    value.includes('"') ||
    value.startsWith(' ') ||
    value.endsWith(' ')
  )
    return `"${value.replace(/"/g, '""')}"`;
  return value;
}

function cleanText(
  value: string,
  layout: LayoutDefinition,
  reference: string | null,
  field: string,
  problems: FileProblem[],
): string {
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(value)) {
    problems.push({ code: 'BAD_CHARACTER', reference, field });
    return value;
  }
  // eslint-disable-next-line no-control-regex
  if (layout.charset === 'ascii' && /[^\u0000-\u007f]/.test(value)) {
    problems.push({ code: 'NOT_ASCII', reference, field });
    return value;
  }
  return layout.uppercase ? value.toUpperCase() : value;
}

function lineOf(
  columns: readonly AnyColumn[],
  layout: LayoutDefinition,
  ctx: BankFileContext,
  row: PayoutRow | null,
  frame: { count: number; total: bigint },
  sequence: number,
  problems: FileProblem[],
): string {
  const reference = row ? row.reference : null;
  const parts: string[] = [];
  for (const column of columns) {
    const raw = valueOf(column, layout, ctx, row, frame, sequence);
    const field = column.field;
    if (column.required && raw === '') problems.push({ code: 'MISSING_VALUE', reference, field });
    const text = cleanText(raw, layout, reference, field, problems);
    if (layout.kind === 'fixed') {
      const width = column.width ?? 0;
      if (text.length > width) {
        problems.push({ code: 'TOO_LONG', reference, field });
        parts.push(text);
        continue;
      }
      const pad = column.pad ?? ' ';
      const right = (column.align ?? (isNumeric(field) ? 'right' : 'left')) === 'right';
      parts.push(right ? text.padStart(width, pad) : text.padEnd(width, pad));
    } else {
      if (column.maxLength && text.length > column.maxLength)
        problems.push({ code: 'TOO_LONG', reference, field });
      parts.push(quoteIfNeeded(text, layout.delimiter ?? ','));
    }
  }
  return layout.kind === 'fixed' ? parts.join('') : parts.join(layout.delimiter ?? ',');
}

const isNumeric = (field: string) => ['amount', 'total', 'count', 'sequence'].includes(field);

/** Writes the file for these payments, or lists what is wrong with them. */
export function renderBankFile(
  layout: LayoutDefinition,
  ctx: BankFileContext,
  rows: readonly PayoutRow[],
): BuiltBankFile | RefusedBankFile {
  const problems: FileProblem[] = [];
  if (rows.length === 0)
    return { ok: false, problems: [{ code: 'EMPTY_FILE', reference: null, field: '' }] };
  const seen = new Set<string>();
  for (const r of rows) {
    if (seen.has(r.reference))
      problems.push({ code: 'DUPLICATE_REFERENCE', reference: r.reference, field: 'reference' });
    seen.add(r.reference);
    if (r.amount <= 0n)
      problems.push({ code: 'BAD_AMOUNT', reference: r.reference, field: 'amount' });
  }
  const frame = { count: rows.length, total: sum(rows.map((r) => r.amount)) };
  const lines: string[] = [];
  const eol = EOL[layout.lineEnding];
  if (layout.kind === 'delimited' && layout.columnHeaders) {
    lines.push(
      layout.detail
        .map((c) => quoteIfNeeded(c.heading ?? c.field, layout.delimiter ?? ','))
        .join(layout.delimiter ?? ','),
    );
  }
  if (layout.header) lines.push(lineOf(layout.header, layout, ctx, null, frame, 0, problems));
  rows.forEach((row, index) =>
    lines.push(lineOf(layout.detail, layout, ctx, row, frame, index + 1, problems)),
  );
  if (layout.trailer) lines.push(lineOf(layout.trailer, layout, ctx, null, frame, 0, problems));
  if (problems.length > 0) return { ok: false, problems };
  const text = lines.join(eol) + eol;
  const bytes = Buffer.from(text, 'utf8');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  return {
    ok: true,
    text,
    bytes,
    count: frame.count,
    total: frame.total,
    controlHash: sha256.slice(0, 16).replace(/(.{4})(?=.)/g, '$1 '),
    sha256,
  };
}

// ---------------------------------------------------------------------------------------------
// The bank's answer

export interface ResponseRow {
  line: number;
  reference: string;
  status: PaymentStatus;
  reason: string | null;
  date: string | null;
  amount: bigint | null;
  bankReference: string | null;
}
export interface ResponseProblem {
  line: number;
  code: 'BAD_LINE' | 'UNKNOWN_STATUS' | 'BAD_DATE' | 'BAD_AMOUNT' | 'MISSING_REFERENCE';
}

/** Splits delimited text into rows of cells, honouring quotes (a doubled quote is one quote). */
export function splitDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell);
      cell = '';
      rows.push(row);
      row = [];
    } else cell += ch;
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => !(r.length === 1 && r[0] === ''));
}

/** Reads the bank's response file through a layout's response definition. */
export function parseResponse(
  def: ResponseDefinition,
  text: string,
): { rows: ResponseRow[]; problems: ResponseProblem[] } {
  const rows: ResponseRow[] = [];
  const problems: ResponseProblem[] = [];
  let lines: string[][];
  if (def.kind === 'delimited') {
    lines = splitDelimited(text, def.delimiter ?? ',');
  } else {
    lines = text
      .split(/\r?\n/)
      .filter((l) => l.length > 0)
      .map((l) => [l]);
  }
  const body = lines.slice(def.skipLines, lines.length - def.skipTrailing);
  body.forEach((cells, offset) => {
    const line = def.skipLines + offset + 1;
    const get = (field: ResponseDefinition['columns'][number]['field']): string | null => {
      const c = def.columns.find((x) => x.field === field);
      if (!c) return null;
      if (def.kind === 'delimited') return (cells[c.index ?? -1] ?? '').trim();
      return (cells[0] ?? '').slice(c.start ?? 0, (c.start ?? 0) + (c.width ?? 0)).trim();
    };
    const reference = get('reference');
    if (!reference) return void problems.push({ line, code: 'MISSING_REFERENCE' });
    const code = (get('status') ?? '').toUpperCase();
    const status = def.statusMap[code];
    if (!status) return void problems.push({ line, code: 'UNKNOWN_STATUS' });
    const dateText = get('date');
    let date: string | null = null;
    if (dateText) {
      date = parseBankDate(dateText, def.dateFormat);
      if (!date) return void problems.push({ line, code: 'BAD_DATE' });
    }
    const amountText = get('amount');
    let amount: bigint | null = null;
    if (amountText) {
      try {
        amount = def.amountFormat === 'paise' ? BigInt(amountText) : parseRupees(amountText);
      } catch {
        return void problems.push({ line, code: 'BAD_AMOUNT' });
      }
    }
    rows.push({
      line,
      reference,
      status,
      reason: get('reason') || null,
      date,
      amount,
      bankReference: get('bankReference') || null,
    });
  });
  return { rows, problems };
}
