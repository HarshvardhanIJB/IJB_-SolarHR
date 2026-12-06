import { formatDate, parseDate, toDays, toRupees } from './money';
import type { LayoutColumn, LayoutDefinition, SummaryKey } from './layout';
import type { FilingKind, FilingTotals, Member } from './members';

/*
 * Rendering a return file from a layout, and checking a rendered file against the same layout. Both are
 * pure: the identifiers arrive in a map and are written to the file and nowhere else.
 */

export interface FileIds {
  uan: string | null;
  esic: string | null;
}

export type FileProblemCode =
  | 'FIELD_COUNT'
  | 'EMPTY_REQUIRED'
  | 'TOO_LONG'
  | 'TOO_SHORT'
  | 'WRONG_LENGTH'
  | 'NOT_DIGITS'
  | 'NOT_INTEGER'
  | 'BAD_AMOUNT'
  | 'BAD_DATE'
  | 'BAD_PATTERN'
  | 'DELIMITER_IN_CELL'
  | 'HEADER_MISMATCH'
  | 'LINE_ENDING'
  | 'TOTAL_MISMATCH'
  | 'COUNT_MISMATCH'
  | 'SUMMARY_MISMATCH'
  | 'FRACTIONAL_AMOUNT'
  | 'FRACTIONAL_DAYS'
  | 'MISSING_VALUE';

export interface FileProblem {
  code: FileProblemCode;
  /** 1-based data row, or null for the whole file. */
  row: number | null;
  field: string | null;
  personId: string | null;
}

export type FileRecord = Record<string, string | bigint | null>;

/** The record of one member for a kind of file: field name to value (bigint = paise; text otherwise). */
export function recordOf(
  layoutKind: LayoutDefinition['kind'],
  m: Member,
  ids: FileIds,
): FileRecord {
  switch (layoutKind) {
    case 'pf_ecr':
      return {
        uan: ids.uan,
        member_name: m.name,
        gross_wages: m.wages.gross,
        epf_wages: m.wages.epf,
        eps_wages: m.wages.eps,
        edli_wages: m.wages.edli,
        epf_contribution: m.amounts.pfEmployee + m.amounts.pfVoluntary,
        eps_contribution: m.amounts.pfEps,
        epf_eps_diff: m.amounts.pfEmployerEpf,
        ncp_days: m.lopDays,
        refund_advances: 0n,
      };
    case 'esi_sheet':
      return {
        ip_number: ids.esic,
        ip_name: m.name,
        days_worked: m.payableDays,
        total_wages: m.wages.esi,
        reason_code: '0',
        last_working_day: m.lastWorkingDay,
      };
    case 'pt_statement':
      return {
        employee_code: m.employeeCode ?? '',
        employee_name: m.name,
        gross_wages: m.wages.gross,
        pt_amount: m.amounts.pt,
      };
    case 'lwf_statement':
      return {
        employee_code: m.employeeCode ?? '',
        employee_name: m.name,
        employee_contribution: m.amounts.lwfEmployee,
        employer_contribution: m.amounts.lwfEmployer,
        total_contribution: m.amounts.lwfEmployee + m.amounts.lwfEmployer,
      };
  }
}

/** The file's own summary values (control sheet) from the filing's totals. */
export function summaryOf(kind: FilingKind, t: FilingTotals): Record<SummaryKey, bigint> {
  const employee =
    kind === 'esi' ? t.esiEmployee : kind === 'lwf' ? t.lwfEmployee : kind === 'pt' ? t.pt : 0n;
  const employer = kind === 'esi' ? t.esiEmployer : kind === 'lwf' ? t.lwfEmployer : 0n;
  return {
    members: BigInt(t.members),
    total_wages: kind === 'esi' ? t.esiWages : t.ptWages,
    employee_contribution: employee,
    employer_contribution: employer,
    total_contribution: employee + employer,
  };
}

interface Cell {
  text: string;
  /** Paise (amount columns) or the integer itself (integer columns), for totals. */
  value: bigint | null;
}

function cellOf(
  column: LayoutColumn,
  raw: string | bigint | null,
): { cell: Cell } | { problem: FileProblemCode } {
  if (raw === null || raw === '') return { cell: { text: '', value: null } };
  switch (column.type) {
    case 'amount': {
      const paise = typeof raw === 'bigint' ? raw : BigInt(raw);
      if (column.unit === 'rupees') {
        const rupees = toRupees(paise, column.rounding ?? 'refuse');
        if (rupees === null) return { problem: 'FRACTIONAL_AMOUNT' };
        return { cell: { text: rupees.toString(), value: rupees * 100n } };
      }
      const decimals = column.decimals ?? 2;
      if (decimals === 2) {
        const abs = paise < 0n ? -paise : paise;
        const text = `${paise < 0n ? '-' : ''}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
        return { cell: { text, value: paise } };
      }
      const rupees = toRupees(paise, column.rounding ?? 'refuse');
      if (rupees === null) return { problem: 'FRACTIONAL_AMOUNT' };
      return { cell: { text: rupees.toString(), value: rupees * 100n } };
    }
    case 'integer':
    case 'digits': {
      if (typeof raw === 'bigint') return { cell: { text: raw.toString(), value: raw } };
      if (/^\d+(\.\d+)?$/.test(raw) && (column.rounding || column.type === 'integer')) {
        const days = toDays(raw, column.rounding ?? 'refuse');
        if (days === null) return { problem: 'FRACTIONAL_DAYS' };
        return { cell: { text: String(days), value: BigInt(days) } };
      }
      return { cell: { text: raw, value: null } };
    }
    case 'date':
      return {
        cell: { text: formatDate(raw as string, column.dateFormat ?? 'DD/MM/YYYY'), value: null },
      };
    default:
      return { cell: { text: String(raw), value: null } };
  }
}

export interface RenderedFile {
  header: string[] | null;
  rows: string[][];
  /** Column totals (paise for amounts, plain for integers) of the columns the layout totals. */
  totals: Record<string, bigint>;
  summary: Record<string, string> | null;
  /** The file as text when the layout is a text one. */
  text: string | null;
  /** Counts and totals in one line, hashed by the caller for the control digest. */
  controlText: string;
}

export type RenderResult =
  { ok: true; file: RenderedFile } | { ok: false; problems: FileProblem[] };

const EOL = { LF: '\n', CRLF: '\r\n' } as const;

export function renderFile(input: {
  layout: LayoutDefinition;
  kind: FilingKind;
  members: readonly Member[];
  ids: ReadonlyMap<string, FileIds>;
  totals: FilingTotals;
}): RenderResult {
  const { layout } = input;
  const problems: FileProblem[] = [];
  const rows: string[][] = [];
  const totals: Record<string, bigint> = {};
  for (const c of layout.columns) if (c.total) totals[c.field] = 0n;
  input.members.forEach((m, index) => {
    const record = recordOf(layout.kind, m, input.ids.get(m.personId) ?? { uan: null, esic: null });
    const row: string[] = [];
    for (const column of layout.columns) {
      const made = cellOf(column, record[column.field] ?? null);
      if ('problem' in made) {
        problems.push({
          code: made.problem,
          row: index + 1,
          field: column.field,
          personId: m.personId,
        });
        row.push('');
        continue;
      }
      if (made.cell.text === '' && column.required)
        problems.push({
          code: 'MISSING_VALUE',
          row: index + 1,
          field: column.field,
          personId: m.personId,
        });
      if (column.total && made.cell.value !== null) totals[column.field]! += made.cell.value;
      row.push(made.cell.text);
    }
    rows.push(row);
  });
  if (problems.length > 0) return { ok: false, problems };
  const header = layout.header ? layout.columns.map((c) => c.heading) : null;
  const summaryValues = summaryOf(input.kind, input.totals);
  const summary = layout.summary
    ? Object.fromEntries(
        layout.summary.map((s) => [
          s.key,
          s.key === 'members' ? summaryValues.members.toString() : amountText(summaryValues[s.key]),
        ]),
      )
    : null;
  let text: string | null = null;
  if (layout.medium === 'text') {
    const eol = EOL[layout.lineEnding];
    const lines = [...(header ? [header] : []), ...rows].map((r) => r.join(layout.delimiter!));
    text = lines.length === 0 ? '' : `${lines.join(eol)}${eol}`;
  }
  const controlText = [
    layout.kind,
    String(rows.length),
    ...Object.keys(totals)
      .sort()
      .map((k) => `${k}=${totals[k]}`),
    ...(summary
      ? Object.keys(summary)
          .sort()
          .map((k) => `${k}=${summary[k]}`)
      : []),
  ].join('|');
  return { ok: true, file: { header, rows, totals, summary, text, controlText } };
}

const amountText = (paise: bigint): string => {
  const abs = paise < 0n ? -paise : paise;
  return `${paise < 0n ? '-' : ''}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
};

/** Cells of a text file by the layout's delimiter and line ending. Null when the line endings are not the layout's. */
export function parseText(layout: LayoutDefinition, text: string): string[][] | null {
  if (text === '') return [];
  const eol = EOL[layout.lineEnding];
  if (!text.endsWith(eol)) return null;
  const body = text.slice(0, -eol.length);
  const lines = body.split(eol);
  if (lines.some((l) => l.includes('\n') || l.includes('\r'))) return null;
  return lines.map((l) => l.split(layout.delimiter!));
}

/** What a rendered file must add up to. */
export interface FileExpectation {
  count: number;
  /** By field, in the same unit the file's totals use (paise for amounts). */
  totals: Record<string, bigint>;
  /** Control sheet values by key (as text), when the layout has one. */
  summary?: Record<string, string> | null;
}

const toPaise = (column: LayoutColumn, text: string): bigint | null => {
  if (column.type === 'integer') return /^-?\d+$/.test(text) ? BigInt(text) : null;
  if (column.unit === 'rupees' || (column.unit === 'paise' && (column.decimals ?? 2) === 0))
    return /^-?\d+$/.test(text) ? BigInt(text) * 100n : null;
  const m = /^(-?)(\d+)\.(\d{2})$/.exec(text);
  if (!m) return null;
  const value = BigInt(m[2]!) * 100n + BigInt(m[3]!);
  return m[1] === '-' ? -value : value;
};

/**
 * Checks cells (data rows, without the header row) against the layout: field count, lengths, digits,
 * integers, amounts, dates, patterns, separators and the column totals and row count against what the
 * file was meant to hold. Returns every problem found; an empty list means the file may be downloaded.
 */
export function validateRows(
  layout: LayoutDefinition,
  rows: readonly (readonly string[])[],
  expected: FileExpectation,
  options: { header?: readonly string[] | null; summary?: Record<string, string> | null } = {},
): FileProblem[] {
  const problems: FileProblem[] = [];
  const add = (code: FileProblemCode, row: number | null, field: string | null) =>
    problems.push({ code, row, field, personId: null });
  if (layout.header) {
    const want = layout.columns.map((c) => c.heading);
    const got = options.header ?? null;
    if (!got || got.length !== want.length || got.some((h, i) => h !== want[i]))
      add('HEADER_MISMATCH', null, null);
  }
  const sums: Record<string, bigint> = {};
  for (const c of layout.columns) if (c.total) sums[c.field] = 0n;
  rows.forEach((cells, i) => {
    const rowNo = i + 1;
    if (cells.length !== layout.columns.length) {
      add('FIELD_COUNT', rowNo, null);
      return;
    }
    layout.columns.forEach((c, j) => {
      const text = cells[j]!;
      if (layout.delimiter && layout.medium === 'text' && text.includes(layout.delimiter))
        add('DELIMITER_IN_CELL', rowNo, c.field);
      if (text === '') {
        if (c.required) add('EMPTY_REQUIRED', rowNo, c.field);
        return;
      }
      if (c.exactLength && text.length !== c.exactLength) add('WRONG_LENGTH', rowNo, c.field);
      if (c.maxLength && text.length > c.maxLength) add('TOO_LONG', rowNo, c.field);
      if (c.minLength && text.length < c.minLength) add('TOO_SHORT', rowNo, c.field);
      if (c.pattern && !new RegExp(`^(?:${c.pattern})$`).test(text))
        add('BAD_PATTERN', rowNo, c.field);
      if (c.type === 'digits' && !/^\d+$/.test(text)) add('NOT_DIGITS', rowNo, c.field);
      if (c.type === 'integer' && !/^-?\d+$/.test(text)) add('NOT_INTEGER', rowNo, c.field);
      if (c.type === 'date' && parseDate(text, c.dateFormat ?? 'DD/MM/YYYY') === null)
        add('BAD_DATE', rowNo, c.field);
      if (c.type === 'amount') {
        const value = toPaise(c, text);
        if (value === null) add('BAD_AMOUNT', rowNo, c.field);
        else if (c.total) sums[c.field]! += value;
      } else if (c.type === 'integer' && c.total && /^-?\d+$/.test(text)) {
        sums[c.field]! += BigInt(text);
      }
    });
  });
  if (rows.length !== expected.count) add('COUNT_MISMATCH', null, null);
  for (const [field, total] of Object.entries(sums))
    if (expected.totals[field] !== undefined && expected.totals[field] !== total)
      add('TOTAL_MISMATCH', null, field);
  if (layout.summary) {
    const got = options.summary ?? null;
    for (const s of layout.summary)
      if (!got || got[s.key] !== (expected.summary ?? {})[s.key])
        add('SUMMARY_MISMATCH', null, s.key);
  }
  return problems;
}

/** Reads a rendered text file back and checks it: the validator that runs before a file can be downloaded. */
export function validateText(
  layout: LayoutDefinition,
  text: string,
  expected: FileExpectation,
): FileProblem[] {
  const all = parseText(layout, text);
  if (all === null) return [{ code: 'LINE_ENDING', row: null, field: null, personId: null }];
  const header = layout.header ? (all[0] ?? null) : null;
  const rows = layout.header ? all.slice(1) : all;
  return validateRows(layout, rows, expected, { header });
}

/** What the filing's own totals say each total column of a layout must add up to (paise; integers for day counts are not totalled). */
export function filingFieldTotals(
  layoutKind: LayoutDefinition['kind'],
  t: FilingTotals,
): Record<string, bigint> {
  switch (layoutKind) {
    case 'pf_ecr':
      return {
        gross_wages: t.grossWages,
        epf_wages: t.epfWages,
        eps_wages: t.epsWages,
        edli_wages: t.edliWages,
        epf_contribution: t.pfEmployee + t.pfVoluntary,
        eps_contribution: t.pfEps,
        epf_eps_diff: t.pfEmployerEpf,
        refund_advances: 0n,
      };
    case 'esi_sheet':
      return { total_wages: t.esiWages };
    case 'pt_statement':
      return { gross_wages: t.ptWages, pt_amount: t.pt };
    case 'lwf_statement':
      return {
        employee_contribution: t.lwfEmployee,
        employer_contribution: t.lwfEmployer,
        total_contribution: t.lwfEmployee + t.lwfEmployer,
      };
  }
}

/**
 * The totals a file must add up to: a column whose rounding rule is "refuse" (the amount is whole
 * rupees by rule) must equal the filing's own total exactly; a column that rounds each member (wages)
 * must equal the sum of the members' rounded cells, read from the members independently of the rows.
 */
export function expectedFile(
  layout: LayoutDefinition,
  members: readonly Member[],
  totals: FilingTotals,
): FileExpectation {
  const exact = filingFieldTotals(layout.kind, totals);
  const out: Record<string, bigint> = {};
  for (const column of layout.columns) {
    if (!column.total) continue;
    if (column.type === 'amount' && column.rounding === 'refuse') {
      out[column.field] = exact[column.field] ?? 0n;
      continue;
    }
    let sum = 0n;
    for (const m of members) {
      const made = cellOf(
        column,
        recordOf(layout.kind, m, { uan: null, esic: null })[column.field] ?? null,
      );
      if ('cell' in made && made.cell.value !== null) sum += made.cell.value;
    }
    out[column.field] = sum;
  }
  const summaryValues = summaryOf(layoutKindToFiling(layout.kind), totals);
  return {
    count: members.length,
    totals: out,
    summary: layout.summary
      ? Object.fromEntries(
          layout.summary.map((s) => [
            s.key,
            s.key === 'members'
              ? summaryValues.members.toString()
              : amountText(summaryValues[s.key]),
          ]),
        )
      : null,
  };
}

const layoutKindToFiling = (k: LayoutDefinition['kind']): FilingKind =>
  k === 'pf_ecr' ? 'pf' : k === 'esi_sheet' ? 'esi' : k === 'pt_statement' ? 'pt' : 'lwf';

/** File names of the generated files, by layout kind. */
export const FILE_NAMES: Record<
  LayoutDefinition['kind'],
  (periodFrom: string, stateCode: string | null, extension: string) => string
> = {
  pf_ecr: (p, _s, ext) => `pf-ecr-${p.slice(0, 7)}.${ext}`,
  esi_sheet: (p, _s, ext) => `esi-contribution-${p.slice(0, 7)}.${ext}`,
  pt_statement: (p, s, ext) => `pt-${(s ?? 'xx').toLowerCase()}-${p.slice(0, 7)}.${ext}`,
  lwf_statement: (p, s, ext) => `lwf-${(s ?? 'xx').toLowerCase()}-${p.slice(0, 7)}.${ext}`,
};
