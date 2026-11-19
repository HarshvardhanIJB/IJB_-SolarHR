import {
  ISSUES_HEADER,
  type CellValue,
  type ColumnDef,
  type ImportContext,
  type ImportSpec,
  type ParsedRow,
  type RowIssue,
} from './spec';
import type { RawCell, RawTable } from './read';
import { isMaskedValue, looksLikeFormula, unneutralizeCell } from './safety';

/*
 * Dry run: turns raw cells into typed rows and collects every problem with its row and column.
 * Pure given the context (lookups are read through the scoped session); writes nothing.
 */

const MESSAGES: Record<string, string> = {
  'excel.file.specMismatch': 'This workbook was made for a different import.',
  'excel.file.outdated': 'This template is older than the current version; columns may differ.',
  'excel.file.noTemplateInfo':
    'The workbook does not carry template information; columns are matched by header.',
  'excel.file.missingColumn': 'Column "{header}" is missing.',
  'excel.file.unknownColumn': 'Column "{header}" is not part of this import and is ignored.',
  'excel.file.empty': 'The workbook has no data rows.',
  'excel.row.formula': 'Formulas are not accepted; type the value.',
  'excel.row.errorCell': 'The cell holds an error value.',
  'excel.row.formulaLike': 'Text cannot start with = or @.',
  'excel.row.required': 'A value is required.',
  'excel.row.tooLong': 'At most {max} characters.',
  'excel.row.notInteger': 'Enter a whole number.',
  'excel.row.notDecimal': 'Enter a number.',
  'excel.row.notDate': 'Enter a real date as YYYY-MM-DD.',
  'excel.row.notBoolean': 'Enter Yes or No.',
  'excel.row.notAllowed': 'Not one of the allowed values: {values}.',
  'excel.row.notMoney': 'Enter an amount in rupees with at most two decimals.',
  'excel.row.unknownRef': 'No existing record "{value}" ({lookup}).',
  'excel.row.maskedIgnored': 'The masked value is ignored (unchanged).',
  'excel.row.exampleIgnored': 'The example row is ignored.',
};

export function issueMessage(code: string, params: Record<string, string | number> = {}): string {
  const template = MESSAGES[code] ?? code;
  return template.replace(/\{(\w+)\}/g, (_m, name: string) => String(params[name] ?? ''));
}

function cellText(cell: RawCell | undefined): string | undefined {
  if (!cell || cell.kind !== 'value') return undefined;
  if (cell.value instanceof Date) return cell.value.toISOString().slice(0, 10);
  return String(cell.value);
}

function isRealDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

function parseDate(raw: RawCell): string | undefined {
  if (raw.kind !== 'value') return undefined;
  if (raw.value instanceof Date) return raw.value.toISOString().slice(0, 10);
  const text = String(raw.value).trim();
  if (isRealDate(text)) return text;
  const dmy = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(text);
  if (dmy) {
    const iso = `${dmy[3]}-${dmy[2]!.padStart(2, '0')}-${dmy[1]!.padStart(2, '0')}`;
    return isRealDate(iso) ? iso : undefined;
  }
  return undefined;
}

/** Rupees as a decimal string (or number) to integer paise: no floating point arithmetic. */
export function rupeesToPaise(value: string | number): bigint | undefined {
  const text = typeof value === 'number' ? String(value) : value.trim().replace(/,/g, '');
  const match = /^(-?)(\d{1,15})(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return undefined;
  const paise = BigInt(match[2]!) * 100n + BigInt((match[3] ?? '').padEnd(2, '0') || '0');
  return match[1] ? -paise : paise;
}

interface Coerced {
  value: CellValue;
  issue?: { code: string; params?: Record<string, string | number> };
  ignoredMask?: boolean;
}

function coerce(
  column: ColumnDef,
  raw: RawCell | undefined,
  allowed: readonly string[] | undefined,
): Coerced {
  if (!raw || raw.kind === 'empty') {
    return column.required
      ? { value: undefined, issue: { code: 'excel.row.required' } }
      : { value: undefined };
  }
  if (raw.kind === 'formula') return { value: undefined, issue: { code: 'excel.row.formula' } };
  if (raw.kind === 'error') return { value: undefined, issue: { code: 'excel.row.errorCell' } };

  switch (column.type) {
    case 'text':
    case 'choice': {
      let text = unneutralizeCell(cellText(raw)!).trim();
      if (text === '')
        return column.required
          ? { value: undefined, issue: { code: 'excel.row.required' } }
          : { value: undefined };
      if (!column.allowFormulaChars && looksLikeFormula(text)) {
        return { value: undefined, issue: { code: 'excel.row.formulaLike' } };
      }
      if (column.sensitive && isMaskedValue(text)) return { value: undefined, ignoredMask: true };
      const max = column.maxLength ?? 500;
      if (text.length > max)
        return { value: undefined, issue: { code: 'excel.row.tooLong', params: { max } } };
      if (column.type === 'choice' && allowed) {
        const match = allowed.find((option) => option.toLowerCase() === text.toLowerCase());
        if (!match) {
          return {
            value: undefined,
            issue: { code: 'excel.row.notAllowed', params: { values: allowed.join(', ') } },
          };
        }
        text = match;
      }
      return { value: text };
    }
    case 'integer': {
      const value = raw.value;
      const number = typeof value === 'number' ? value : Number(String(value).trim());
      return Number.isSafeInteger(number) && String(value).trim() !== ''
        ? { value: number }
        : { value: undefined, issue: { code: 'excel.row.notInteger' } };
    }
    case 'decimal': {
      const value = raw.value;
      const number = typeof value === 'number' ? value : Number(String(value).trim());
      return Number.isFinite(number) && String(value).trim() !== ''
        ? { value: number }
        : { value: undefined, issue: { code: 'excel.row.notDecimal' } };
    }
    case 'date': {
      const date = parseDate(raw);
      return date ? { value: date } : { value: undefined, issue: { code: 'excel.row.notDate' } };
    }
    case 'boolean': {
      const text = String(raw.value).trim().toLowerCase();
      if (['yes', 'y', 'true', '1'].includes(text)) return { value: true };
      if (['no', 'n', 'false', '0'].includes(text)) return { value: false };
      return { value: undefined, issue: { code: 'excel.row.notBoolean' } };
    }
    case 'money': {
      const paise =
        typeof raw.value === 'boolean' || raw.value instanceof Date
          ? undefined
          : rupeesToPaise(raw.value);
      return paise !== undefined
        ? { value: paise }
        : { value: undefined, issue: { code: 'excel.row.notMoney' } };
    }
  }
}

export interface DryRunResult {
  rows: ParsedRow[];
  issues: RowIssue[];
  /** Rows that were blank or the example row, skipped. */
  skipped: number;
}

export async function validateTable(
  spec: ImportSpec,
  ctx: ImportContext,
  table: RawTable,
): Promise<DryRunResult> {
  const issues: RowIssue[] = [];
  const fileIssue = (
    severity: RowIssue['severity'],
    code: string,
    params: Record<string, string | number> = {},
  ) => issues.push({ severity, row: 0, code, message: issueMessage(code, params) });

  if (table.meta === null) fileIssue('warning', 'excel.file.noTemplateInfo');
  else {
    if (table.meta.specKey && table.meta.specKey !== spec.key)
      fileIssue('error', 'excel.file.specMismatch');
    if (table.meta.specVersion !== undefined && table.meta.specVersion < spec.version) {
      fileIssue('warning', 'excel.file.outdated');
    }
  }

  // Columns are matched by header text, so reordered or extra columns do not matter.
  const columnAt = new Map<number, ColumnDef>();
  const byHeader = new Map(
    spec.columns.map((column) => [column.header.trim().toLowerCase(), column]),
  );
  for (const [index, header] of table.headers) {
    if (header === ISSUES_HEADER) continue;
    const column = byHeader.get(header.toLowerCase());
    if (column) columnAt.set(index, column);
    else fileIssue('warning', 'excel.file.unknownColumn', { header });
  }
  for (const column of spec.columns) {
    if (![...columnAt.values()].includes(column)) {
      fileIssue(column.required ? 'error' : 'warning', 'excel.file.missingColumn', {
        header: column.header,
      });
    }
  }
  if (issues.some((issue) => issue.severity === 'error')) return { rows: [], issues, skipped: 0 };

  // Dropdown values and lookups are loaded once.
  const allowedByKey = new Map<string, readonly string[]>();
  const lookups = new Map<string, ReadonlyMap<string, string>>();
  for (const column of spec.columns) {
    if (column.type === 'boolean') allowedByKey.set(column.key, ['Yes', 'No']);
    else if (column.allowed) {
      allowedByKey.set(
        column.key,
        typeof column.allowed === 'function' ? await column.allowed(ctx) : column.allowed,
      );
    }
    if (column.lookup) lookups.set(column.key, await column.lookup.load(ctx));
  }

  const exampleText = new Map(spec.columns.map((column) => [column.key, String(column.example)]));
  const rows: ParsedRow[] = [];
  let skipped = 0;
  for (const raw of table.rows) {
    const cells = new Map<string, RawCell>();
    for (const [index, column] of columnAt)
      cells.set(column.key, raw.cells.get(index) ?? { kind: 'empty' });
    const empty = [...cells.values()].every((cell) => cell.kind === 'empty');
    if (empty) {
      skipped += 1;
      continue;
    }
    if (
      raw.rowNumber === 2 &&
      spec.columns.every(
        (column) => (cellText(cells.get(column.key)) ?? '') === exampleText.get(column.key),
      )
    ) {
      skipped += 1;
      issues.push({
        severity: 'warning',
        row: 2,
        code: 'excel.row.exampleIgnored',
        message: issueMessage('excel.row.exampleIgnored'),
      });
      continue;
    }

    const values: Record<string, CellValue> = {};
    const refs: Record<string, string | undefined> = {};
    const add = (
      severity: RowIssue['severity'],
      column: ColumnDef,
      code: string,
      params?: Record<string, string | number>,
    ) =>
      issues.push({
        severity,
        row: raw.rowNumber,
        column: column.key,
        code,
        message: issueMessage(code, params),
      });

    for (const column of spec.columns) {
      const coerced = coerce(column, cells.get(column.key), allowedByKey.get(column.key));
      values[column.key] = coerced.value;
      if (coerced.ignoredMask) add('warning', column, 'excel.row.maskedIgnored');
      if (coerced.issue) {
        add('error', column, coerced.issue.code, coerced.issue.params);
        continue;
      }
      const lookup = lookups.get(column.key);
      if (lookup && typeof coerced.value === 'string') {
        const id =
          lookup.get(coerced.value) ??
          lookup.get(coerced.value.toLowerCase()) ??
          lookup.get(coerced.value.toUpperCase());
        refs[column.key] = id;
        if (!id && !column.lookup!.allowUnresolved) {
          add('error', column, 'excel.row.unknownRef', {
            value: coerced.value,
            lookup: column.lookup!.name,
          });
        }
      }
    }
    for (const column of spec.columns) {
      if (
        !column.validate ||
        issues.some(
          (i) => i.row === raw.rowNumber && i.column === column.key && i.severity === 'error',
        )
      )
        continue;
      const message = await column.validate(values[column.key], values, ctx);
      if (message) {
        issues.push({
          severity: 'error',
          row: raw.rowNumber,
          column: column.key,
          code: 'excel.row.custom',
          message,
        });
      }
    }
    rows.push({ rowNumber: raw.rowNumber, values, refs });
  }
  if (rows.length === 0 && !issues.some((issue) => issue.severity === 'error')) {
    fileIssue('error', 'excel.file.empty');
  }

  // File-level rules run on rows that parsed cleanly enough to compare.
  if (spec.fileRules && rows.length > 0) issues.push(...(await spec.fileRules(rows, ctx)));
  return { rows, issues, skipped };
}
