import type { ScopedSession } from '../access/scope';
import { ValidationError } from '../errors';

/*
 * An import spec is how a module describes a spreadsheet: the columns, their rules, how rows are
 * committed and how existing records are exported. From it the kit builds the template workbook,
 * validates uploads (dry run) and commits all rows in one transaction, or none.
 */

export const columnTypes = [
  'text',
  'integer',
  'decimal',
  'date',
  'boolean',
  'choice',
  'money',
] as const;
export type ColumnType = (typeof columnTypes)[number];

export interface ImportContext {
  s: ScopedSession;
  now: Date;
}

/** A typed cell value: text and choices as strings, dates as YYYY-MM-DD, money as bigint paise. */
export type CellValue = string | number | bigint | boolean | undefined;

export interface ColumnDef {
  /** Stable key used in code and in the hidden spec sheet. */
  key: string;
  /** Header text in the workbook; matched case-insensitively on import. */
  header: string;
  type: ColumnType;
  required?: boolean;
  /** Help text shown as a note on the header cell and on the instructions sheet. */
  note?: string;
  /** The value of the example row (as it would be typed into the sheet). */
  example: string | number | boolean;
  maxLength?: number;
  /** Allowed values (dropdown). For `choice` columns. */
  allowed?: readonly string[] | ((ctx: ImportContext) => Promise<readonly string[]>);
  /** Resolves a label in the sheet to an existing record id; unresolved is an error unless allowed. */
  lookup?: {
    name: string;
    load: (ctx: ImportContext) => Promise<ReadonlyMap<string, string>>;
    allowUnresolved?: boolean;
  };
  /** Extra check; return an English message to reject the value. */
  validate?: (
    value: CellValue,
    row: Record<string, CellValue>,
    ctx: ImportContext,
  ) => string | undefined | Promise<string | undefined>;
  /** Masked on export unless the caller may reveal it; masked values on import are ignored. */
  sensitive?: boolean;
  /** Text columns reject cells that start with `=` or `@`; set for columns that need them. */
  allowFormulaChars?: boolean;
}

export interface ParsedRow {
  /** 1-based row number in the worksheet. */
  rowNumber: number;
  values: Record<string, CellValue>;
  /** Ids resolved through `lookup`, by column key. */
  refs: Record<string, string | undefined>;
}

export interface RowIssue {
  severity: 'error' | 'warning';
  /** 1-based worksheet row; 0 for problems with the file as a whole. */
  row: number;
  column?: string;
  code: string;
  message: string;
}

export interface ImportSpec<TSummary = unknown> {
  /** Unique key, e.g. `core.departments`. */
  key: string;
  /** Bump when columns change; templates carry it. */
  version: number;
  title: string;
  sheetName?: string;
  columns: readonly ColumnDef[];
  permissions: {
    import: string;
    export: string;
    /** Needed to export sensitive columns unmasked. */
    reveal?: string;
  };
  /** Rules across rows (duplicates, parents, totals). */
  fileRules?: (rows: ParsedRow[], ctx: ImportContext) => Promise<RowIssue[]> | RowIssue[];
  /** Applies all rows inside the caller's transaction. Throwing rolls everything back. */
  commit: (ctx: ImportContext, rows: ParsedRow[]) => Promise<TSummary>;
  /** Current records as typed values by column key, for export. */
  exportRows: (ctx: ImportContext) => Promise<Record<string, CellValue>[]>;
  /** Overrides of the kit limits for this spec. */
  limits?: Partial<ImportLimits>;
}

export interface ImportLimits {
  maxFileBytes: number;
  maxRows: number;
  maxColumns: number;
}

export const defaultLimits: ImportLimits = {
  maxFileBytes: 5 * 1024 * 1024,
  maxRows: 5000,
  maxColumns: 60,
};

export function limitsOf(spec: ImportSpec): ImportLimits {
  return { ...defaultLimits, ...spec.limits };
}

const registry = new Map<string, ImportSpec>();

export function defineImportSpec<T>(spec: ImportSpec<T>): ImportSpec<T> {
  if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(spec.key)) {
    throw new Error(`Import spec key "${spec.key}" must look like module.entity`);
  }
  const keys = spec.columns.map((column) => column.key);
  const headers = spec.columns.map((column) => column.header.trim().toLowerCase());
  if (new Set(keys).size !== keys.length || new Set(headers).size !== headers.length) {
    throw new Error(`Import spec ${spec.key} has duplicate columns`);
  }
  for (const column of spec.columns) {
    if (column.type === 'choice' && !column.allowed) {
      throw new Error(`Import spec ${spec.key}: choice column ${column.key} needs allowed values`);
    }
  }
  const existing = registry.get(spec.key);
  if (existing && existing.version !== spec.version) {
    throw new Error(`Import spec ${spec.key} is already registered with another version`);
  }
  registry.set(spec.key, spec as ImportSpec);
  return spec;
}

export function getImportSpec(key: string): ImportSpec {
  const spec = registry.get(key);
  if (!spec) throw new ValidationError('errors.excel.unknownSpec');
  return spec;
}

export function listImportSpecs(): ImportSpec[] {
  return [...registry.values()];
}

/** Header cell text of the issues column in annotated workbooks; ignored on import. */
export const ISSUES_HEADER = 'Issues (ignored on import)';
export const SPEC_SHEET = '_spec';
