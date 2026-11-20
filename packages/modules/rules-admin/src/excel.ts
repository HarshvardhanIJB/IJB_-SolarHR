import { createHash } from 'node:crypto';
import { type ScopedSession } from '@solarhr/core';
import {
  buildAnnotatedWorkbook,
  buildTemplateWorkbook,
  exportToBuffer,
  readWorkbook,
  validateTable,
  type CellValue,
  type ColumnDef,
  type ImportSpec,
  type ParsedRow,
  type RowIssue,
} from '@solarhr/core/excel';
import {
  DECIMAL,
  fieldValueSchema,
  PERCENT,
  type FieldSpec,
  type FieldValue,
  type PackDefinition,
  type Regime,
  type Scope,
} from '@solarhr/rules';
import { createDraft, saveDraft, validateVersion } from './drafts';
import { RuleRefusedError, type FieldIssue } from './errors';
import { rulesPermissions as p } from './permissions';
import { basePack, getVersionDetail, type VersionDetail } from './read';
import { getVersionRow, requirePermission, rowToVersion } from './repository';

/*
 * Rule tables from Excel (RULE-03). A table-shaped field (slabs, lookup, calendar) is described
 * to the Excel kit from its pack definition: the kit builds the template, reads the upload and
 * reports every problem by row and column. A clean upload becomes a DRAFT version that goes
 * through the same approval as any edit. Money columns are rupees in the sheet and integer paise
 * in storage; rates and counts stay exact decimal text all the way (no floats).
 */

export type TableFieldSpec = Extract<FieldSpec, { kind: 'slabs' | 'lookup' | 'calendar' }>;

export function isTableField(spec: FieldSpec): spec is TableFieldSpec {
  return spec.kind === 'slabs' || spec.kind === 'lookup' || spec.kind === 'calendar';
}

/** The fields of a pack that can be uploaded as a table. */
export function tableFields(pack: PackDefinition): TableFieldSpec[] {
  return pack.fields.filter(isTableField);
}

const upper = (v: CellValue) =>
  typeof v === 'string' ? v.trim() : v === undefined ? '' : String(v);
const paiseText = (v: CellValue) => (typeof v === 'bigint' ? v.toString() : undefined);
const MONTH_DAY = /^(?:[1-9]|[12]\d|3[01]|last)$/i;

/** `2=300, 3=250` → month overrides; the value is rupees for money results. */
function parseMonthOverrides(
  text: string,
  money: boolean,
): { month: number; value: string }[] | string {
  const out: { month: number; value: string }[] = [];
  for (const part of text
    .split(/[,;]/)
    .map((x) => x.trim())
    .filter(Boolean)) {
    const m = /^(\d{1,2})\s*[=:]\s*(-?[\d.,]+)$/.exec(part);
    if (!m) return `"${part}" is not month=value (for example 2=300).`;
    const month = Number(m[1]);
    if (month < 1 || month > 12) return `Month ${month} is not between 1 and 12.`;
    const raw = m[2]!.replace(/,/g, '');
    if (money) {
      const rupees = /^(-?)(\d{1,15})(?:\.(\d{1,2}))?$/.exec(raw);
      if (!rupees) return `"${raw}" is not an amount in rupees with at most two decimals.`;
      const paise = BigInt(rupees[2]!) * 100n + BigInt((rupees[3] ?? '').padEnd(2, '0') || '0');
      out.push({ month, value: (rupees[1] ? -paise : paise).toString() });
    } else {
      if (!PERCENT.test(raw)) return `"${raw}" is not a rate.`;
      out.push({ month, value: raw });
    }
  }
  return out;
}

const rupeesFromPaise = (paise: string): string => {
  const v = BigInt(paise);
  const abs = v < 0n ? -v : v;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, '0');
  return `${v < 0n ? '-' : ''}${whole}${frac === '00' ? '' : `.${frac}`}`;
};

function valueColumn(
  key: string,
  header: string,
  result: 'money' | 'rate' | 'count' | 'text' | 'boolean',
  options: { required: boolean; note: string; example: string | number | boolean },
): ColumnDef {
  const common = {
    key,
    header,
    required: options.required,
    note: options.note,
    example: options.example,
  };
  switch (result) {
    case 'money':
      return { ...common, type: 'money' };
    case 'boolean':
      return { ...common, type: 'boolean' };
    case 'text':
      return { ...common, type: 'text', maxLength: 500 };
    case 'rate':
      return {
        ...common,
        type: 'text',
        maxLength: 20,
        validate: (v) =>
          v === undefined || PERCENT.test(upper(v))
            ? undefined
            : 'Enter a rate in percent, for example 12 or 8.33.',
      };
    case 'count':
      return {
        ...common,
        type: 'text',
        maxLength: 30,
        validate: (v) =>
          v === undefined || DECIMAL.test(upper(v))
            ? undefined
            : 'Enter a number, for example 1.5.',
      };
  }
}

function cellToText(result: string, v: CellValue): string {
  if (result === 'money') return paiseText(v) ?? '';
  if (result === 'boolean') return v === true ? 'true' : 'false';
  return upper(v);
}

// ---------------------------------------------------------------- columns per kind

function slabColumns(spec: Extract<TableFieldSpec, { kind: 'slabs' }>): ColumnDef[] {
  const upToHeader = spec.basis === 'money' ? 'Up to (₹)' : 'Up to';
  const valueHeader = spec.result === 'money' ? 'Amount (₹)' : 'Rate (%)';
  const upTo: ColumnDef =
    spec.basis === 'money'
      ? {
          key: 'upTo',
          header: upToHeader,
          type: 'money',
          note: 'Highest basis amount of this row, in rupees. Leave empty on the last row (no upper limit).',
          example: 10000,
        }
      : {
          key: 'upTo',
          header: upToHeader,
          type: 'text',
          maxLength: 30,
          note: 'Highest basis of this row. Leave empty on the last row (no upper limit).',
          example: 10,
          validate: (v) =>
            v === undefined || DECIMAL.test(upper(v)) ? undefined : 'Enter a number.',
        };
  return [
    upTo,
    valueColumn('value', valueHeader, spec.result, {
      required: true,
      note:
        spec.mode === 'progressive'
          ? 'Rate that applies to the part of the basis inside this row.'
          : 'Value for this row.',
      example: spec.result === 'money' ? 200 : 10,
    }),
    {
      key: 'overrides',
      header: 'Month overrides',
      type: 'text',
      maxLength: 200,
      note: 'Optional. A different value in some calendar months, as month=value, comma separated (for example 2=300).',
      example: '',
      validate: (v) => {
        if (v === undefined) return undefined;
        const r = parseMonthOverrides(upper(v), spec.result === 'money');
        return typeof r === 'string' ? r : undefined;
      },
    },
  ];
}

function lookupColumns(spec: Extract<TableFieldSpec, { kind: 'lookup' }>): ColumnDef[] {
  return [
    ...spec.dimensions.map((dimension, i): ColumnDef => ({
      key: `key_${i}`,
      header: dimension,
      type: 'text',
      required: true,
      maxLength: 64,
      note: `Value of "${dimension}" this row applies to.`,
      example: 'example',
    })),
    valueColumn('value', 'Value', spec.result, {
      required: true,
      note:
        spec.result === 'money'
          ? 'Amount in rupees.'
          : spec.result === 'rate'
            ? 'Rate in percent.'
            : 'Value for this combination.',
      example:
        spec.result === 'money'
          ? 100
          : spec.result === 'boolean'
            ? 'Yes'
            : spec.result === 'text'
              ? 'text'
              : 1,
    }),
    valueColumn('default', 'Default', spec.result, {
      required: false,
      note: 'Optional. Used when no row matches. Fill it in one row only.',
      example: '',
    }),
  ];
}

function calendarColumns(): ColumnDef[] {
  return [
    {
      key: 'id',
      header: 'Id',
      type: 'text',
      required: true,
      maxLength: 64,
      note: 'Lower-case id, for example payment.',
      example: 'example',
      validate: (v) =>
        /^[a-z][a-z0-9_]{0,63}$/.test(upper(v))
          ? undefined
          : 'Use lower-case letters, digits and _, starting with a letter.',
    },
    {
      key: 'label',
      header: 'Label',
      type: 'text',
      required: true,
      maxLength: 200,
      note: 'What falls due.',
      example: 'Example due date',
    },
    {
      key: 'months',
      header: 'Months',
      type: 'text',
      maxLength: 60,
      note: 'Period months the obligation exists for, comma separated (1 to 12). Empty = every month.',
      example: '',
      validate: (v) =>
        v === undefined ||
        upper(v)
          .split(/[,;]/)
          .every((m) => /^(?:[1-9]|1[0-2])$/.test(m.trim()))
          ? undefined
          : 'Months are numbers from 1 to 12, comma separated.',
    },
    {
      key: 'day',
      header: 'Day',
      type: 'text',
      required: true,
      maxLength: 4,
      note: 'Due day of the target month (1 to 31) or "last".',
      example: 15,
      validate: (v) =>
        MONTH_DAY.test(upper(v)) ? undefined : 'Enter a day from 1 to 31, or "last".',
    },
    {
      key: 'monthOffset',
      header: 'Month offset',
      type: 'integer',
      required: true,
      note: 'Target month relative to the period month: 0 = same month, 1 = the month after.',
      example: 1,
      validate: (v) =>
        typeof v === 'number' && v >= -12 && v <= 12 ? undefined : 'Between -12 and 12.',
    },
    {
      key: 'overrides',
      header: 'Overrides',
      type: 'text',
      maxLength: 200,
      note: 'Optional. Different due date in some months as month:day:offset, comma separated (for example 3:30:1).',
      example: '',
      validate: (v) =>
        v === undefined
          ? undefined
          : typeof parseOverrides(upper(v)) === 'string'
            ? (parseOverrides(upper(v)) as string)
            : undefined,
    },
  ];
}

function parseOverrides(
  text: string,
): { month: number; day: number | 'last'; monthOffset: number }[] | string {
  const out: { month: number; day: number | 'last'; monthOffset: number }[] = [];
  for (const part of text
    .split(/[,;]/)
    .map((x) => x.trim())
    .filter(Boolean)) {
    const m = /^(\d{1,2}):(\d{1,2}|last):(-?\d{1,2})$/i.exec(part);
    if (!m) return `"${part}" is not month:day:offset (for example 3:30:1).`;
    const month = Number(m[1]);
    if (month < 1 || month > 12) return `Month ${month} is not between 1 and 12.`;
    const day = m[2]!.toLowerCase() === 'last' ? 'last' : Number(m[2]);
    if (day !== 'last' && (day < 1 || day > 31)) return `Day ${day} is not between 1 and 31.`;
    const monthOffset = Number(m[3]);
    if (monthOffset < -12 || monthOffset > 12) return 'Offset must be between -12 and 12.';
    out.push({ month, day, monthOffset });
  }
  return out;
}

// ---------------------------------------------------------------- rows → value

/** The field value a sheet's rows describe. Pure; problems are reported by `tableFileRules`. */
export function buildTableValue(spec: TableFieldSpec, rows: readonly ParsedRow[]): FieldValue {
  switch (spec.kind) {
    case 'slabs': {
      const money = spec.result === 'money';
      return {
        kind: 'slabs',
        mode: spec.mode,
        basis: spec.basis,
        result: spec.result,
        rows: rows.map((row) => {
          const upToRaw = row.values.upTo;
          const upTo =
            upToRaw === undefined
              ? null
              : spec.basis === 'money'
                ? (paiseText(upToRaw) ?? null)
                : upper(upToRaw);
          const value = cellToText(spec.result, row.values.value);
          const overrides =
            row.values.overrides === undefined
              ? []
              : parseMonthOverrides(upper(row.values.overrides), money);
          return {
            upTo,
            value,
            ...(Array.isArray(overrides) && overrides.length > 0
              ? { monthOverrides: overrides }
              : {}),
          };
        }),
      };
    }
    case 'lookup': {
      const defaults = [
        ...new Set(
          rows
            .map((r) => r.values.default)
            .filter((v) => v !== undefined)
            .map((v) => cellToText(spec.result, v)),
        ),
      ];
      return {
        kind: 'lookup',
        dimensions: [...spec.dimensions],
        result: spec.result,
        rows: rows.map((row) => ({
          keys: spec.dimensions.map((_, i) => upper(row.values[`key_${i}`])),
          value: cellToText(spec.result, row.values.value),
        })),
        ...(defaults.length === 1 ? { default: defaults[0]! } : {}),
      };
    }
    case 'calendar':
      return {
        kind: 'calendar',
        entries: rows.map((row) => {
          const months =
            row.values.months === undefined
              ? undefined
              : upper(row.values.months)
                  .split(/[,;]/)
                  .map((m) => Number(m.trim()));
          const overrides =
            row.values.overrides === undefined ? [] : parseOverrides(upper(row.values.overrides));
          const day = upper(row.values.day).toLowerCase();
          return {
            id: upper(row.values.id),
            label: upper(row.values.label),
            ...(months && months.length > 0 ? { months } : {}),
            day: day === 'last' ? ('last' as const) : Number(day),
            monthOffset: Number(row.values.monthOffset),
            ...(Array.isArray(overrides) && overrides.length > 0 ? { overrides } : {}),
          };
        }),
      };
  }
}

/** Cross-row rules: the assembled table must be a valid value of the field. */
function tableFileRules(spec: TableFieldSpec) {
  return (rows: ParsedRow[]): RowIssue[] => {
    const issues: RowIssue[] = [];
    const error = (row: number, column: string | undefined, message: string) =>
      issues.push({
        severity: 'error',
        row,
        ...(column ? { column } : {}),
        code: 'excel.row.custom',
        message,
      });
    const value = buildTableValue(spec, rows);
    const parsed = fieldValueSchema.safeParse(value);
    if (parsed.success) {
      if (spec.kind === 'lookup' && value.kind === 'lookup') {
        const defaults = new Set(
          rows
            .map((r) => r.values.default)
            .filter((v) => v !== undefined)
            .map((v) => cellToText(spec.result, v)),
        );
        if (defaults.size > 1)
          error(
            rows[0]?.rowNumber ?? 2,
            'default',
            'More than one different default value; fill it in one row only.',
          );
      }
      return issues;
    }
    const columnFor = (leaf: string | undefined): string | undefined => {
      if (spec.kind === 'slabs')
        return leaf === 'upTo'
          ? 'upTo'
          : leaf === 'value'
            ? 'value'
            : leaf === 'monthOverrides'
              ? 'overrides'
              : undefined;
      if (spec.kind === 'lookup')
        return leaf === 'value'
          ? 'value'
          : leaf === 'keys'
            ? 'key_0'
            : leaf === 'default'
              ? 'default'
              : undefined;
      return leaf === 'id'
        ? 'id'
        : leaf === 'day'
          ? 'day'
          : leaf === 'monthOffset'
            ? 'monthOffset'
            : leaf === 'label'
              ? 'label'
              : undefined;
    };
    for (const issue of parsed.error.issues) {
      const path = issue.path.map(String);
      const rowKey = path[0] === 'rows' || path[0] === 'entries' ? Number(path[1]) : Number.NaN;
      const rowNumber = Number.isInteger(rowKey)
        ? (rows[rowKey]?.rowNumber ?? rows[0]?.rowNumber ?? 2)
        : (rows[0]?.rowNumber ?? 2);
      error(rowNumber, columnFor(path[2]), issue.message);
    }
    return issues;
  };
}

// ---------------------------------------------------------------- the spec

/** The kit's import spec of one table field. `current` is the value the export starts from. */
export function buildTableSpec(
  pack: PackDefinition,
  field: TableFieldSpec,
  current?: FieldValue,
): ImportSpec<never> {
  const columns =
    field.kind === 'slabs'
      ? slabColumns(field)
      : field.kind === 'lookup'
        ? lookupColumns(field)
        : calendarColumns();
  return {
    key: `rules.${pack.key}.${field.name}`,
    version: 1,
    title: `${pack.label}: ${field.label ?? field.name}`,
    sheetName: 'Table',
    columns,
    permissions: { import: p['rules.version.manage'], export: p['rules.pack.read'] },
    fileRules: tableFileRules(field),
    commit: () => {
      throw new Error(
        'Rule tables are stored as drafts with uploadTableDraft, not committed by the kit.',
      );
    },
    exportRows: async () => (current ? valueToRows(field, current) : []),
    limits: { maxRows: field.kind === 'lookup' ? 5000 : 200 },
  };
}

function valueToRows(field: TableFieldSpec, value: FieldValue): Record<string, CellValue>[] {
  if (field.kind === 'slabs' && value.kind === 'slabs') {
    return value.rows.map((r) => ({
      upTo: r.upTo === null ? undefined : value.basis === 'money' ? BigInt(r.upTo) : r.upTo,
      value: value.result === 'money' ? BigInt(r.value) : r.value,
      overrides:
        r.monthOverrides
          ?.map(
            (o) => `${o.month}=${value.result === 'money' ? rupeesFromPaise(o.value) : o.value}`,
          )
          .join(', ') || undefined,
    }));
  }
  if (field.kind === 'lookup' && value.kind === 'lookup') {
    return value.rows.map((r, index) => ({
      ...Object.fromEntries(r.keys.map((k, i) => [`key_${i}`, k])),
      value:
        value.result === 'money'
          ? BigInt(r.value)
          : value.result === 'boolean'
            ? r.value === 'true'
            : r.value,
      default:
        index === 0 && value.default !== undefined
          ? value.result === 'money'
            ? BigInt(value.default)
            : value.result === 'boolean'
              ? value.default === 'true'
              : value.default
          : undefined,
    }));
  }
  if (field.kind === 'calendar' && value.kind === 'calendar') {
    return value.entries.map((e) => ({
      id: e.id,
      label: e.label,
      months: e.months?.join(', '),
      day: String(e.day),
      monthOffset: e.monthOffset,
      overrides: e.overrides?.map((o) => `${o.month}:${o.day}:${o.monthOffset}`).join(', '),
    }));
  }
  return [];
}

async function specFor(
  s: ScopedSession,
  packKey: string,
  fieldName: string,
  currentFrom?: string,
): Promise<{ pack: PackDefinition; field: TableFieldSpec; spec: ImportSpec<never> }> {
  const pack = await basePack(s, packKey);
  const field = pack.fields.find((f) => f.name === fieldName);
  if (!field || !isTableField(field)) throw new RuleRefusedError('errors.rules.notATable');
  let current: FieldValue | undefined;
  if (currentFrom) {
    const row = await getVersionRow(s, currentFrom);
    current = (row.values as Record<string, FieldValue>)[fieldName];
  }
  return { pack, field, spec: buildTableSpec(pack, field, current) };
}

// ---------------------------------------------------------------- services

export interface TableFileResult {
  fileName: string;
  contentBase64: string;
}

/** An empty template for a table field, from its definition. */
export async function tableTemplate(
  s: ScopedSession,
  input: { packKey: string; field: string },
): Promise<TableFileResult> {
  requirePermission(s, p['rules.version.manage']);
  const { spec } = await specFor(s, input.packKey, input.field);
  const bytes = await buildTemplateWorkbook(spec, { s, now: new Date() });
  return { fileName: `${spec.key}-template.xlsx`, contentBase64: bytes.toString('base64') };
}

/** The current table of a version as a workbook in the same layout, to edit and upload again. */
export async function exportTable(
  s: ScopedSession,
  input: { versionId: string; field: string },
): Promise<TableFileResult & { rows: number }> {
  requirePermission(s, p['rules.pack.read']);
  const row = await getVersionRow(s, input.versionId);
  const { spec } = await specFor(s, row.packKey, input.field, input.versionId);
  const result = await exportToBuffer(spec, { s, now: new Date() }, { reveal: false });
  await s.audit({
    action: 'excel.export',
    entityType: 'rules.version',
    entityId: row.id,
    metadata: { field: input.field, rows: result.rows },
  });
  return {
    fileName: `${spec.key}-${row.versionKey}.xlsx`,
    contentBase64: result.bytes.toString('base64'),
    rows: result.rows,
  };
}

export interface TableDryRun {
  ok: boolean;
  fileSha256: string;
  rowCount: number;
  errors: RowIssue[];
  warnings: RowIssue[];
  /** The workbook with problems marked (when there are any). */
  annotatedBase64: string | null;
  /** What the table will be, when the file is clean. */
  value: FieldValue | null;
}

async function analyse(
  s: ScopedSession,
  spec: ImportSpec<never>,
  field: TableFieldSpec,
  file: { fileName: string; bytes: Uint8Array },
): Promise<TableDryRun & { rows: ParsedRow[] }> {
  const table = await readWorkbook(spec, file.bytes);
  const now = new Date();
  const result = await validateTable(spec as ImportSpec, { s, now }, table);
  const errors = result.issues.filter((i) => i.severity === 'error');
  const annotated =
    result.issues.length > 0
      ? await buildAnnotatedWorkbook(spec as ImportSpec, table, result.issues, now)
      : null;
  return {
    ok: errors.length === 0,
    fileSha256: createHash('sha256').update(file.bytes).digest('hex'),
    rowCount: result.rows.length,
    errors,
    warnings: result.issues.filter((i) => i.severity === 'warning'),
    annotatedBase64: annotated ? annotated.toString('base64') : null,
    value: errors.length === 0 ? buildTableValue(field, result.rows) : null,
    rows: result.rows,
  };
}

/** Checks an uploaded sheet and reports every problem by row and column. Writes nothing. */
export async function dryRunTable(
  s: ScopedSession,
  input: { packKey: string; field: string; fileName: string; bytes: Uint8Array },
): Promise<TableDryRun> {
  requirePermission(s, p['rules.version.manage']);
  const { spec, field } = await specFor(s, input.packKey, input.field);
  const { rows: _rows, ...report } = await analyse(s, spec, field, input);
  void _rows;
  return report;
}

export interface UploadTableInput {
  packKey: string;
  field: string;
  /** Row id of the version to copy the other fields from. */
  baseVersionId: string;
  effectiveFrom: string;
  effectiveTo?: string | null | undefined;
  scope?: Scope | undefined;
  regime?: Regime | null | undefined;
  mode?: 'new_effective' | 'correction' | undefined;
  changeNote?: string | undefined;
  fileName: string;
  bytes: Uint8Array;
}

export type UploadTableResult =
  | { ok: true; draft: VersionDetail; report: TableDryRun }
  | { ok: false; report: TableDryRun; issues: FieldIssue[] };

/**
 * Turns a clean upload into a draft version: a copy of the base version with this table replaced,
 * from the given date and scope. The draft then goes through the same submission and approval as
 * any other change. Nothing is stored when the file or the dates have problems.
 */
export async function uploadTableDraft(
  s: ScopedSession,
  input: UploadTableInput,
): Promise<UploadTableResult> {
  requirePermission(s, p['rules.version.manage']);
  const { spec, field } = await specFor(s, input.packKey, input.field);
  const { rows: _rows, ...report } = await analyse(s, spec, field, input);
  void _rows;
  if (!report.ok || !report.value) return { ok: false, report, issues: [] };

  const baseRow = await getVersionRow(s, input.baseVersionId);
  if (baseRow.packKey !== input.packKey) throw new RuleRefusedError('errors.rules.notATable');
  const mode = input.mode ?? 'new_effective';
  const base = rowToVersion(baseRow);
  const candidate = {
    ...base,
    id: `candidate.${base.id}`,
    status: 'draft' as const,
    verified: false,
    effectiveFrom: mode === 'correction' ? base.effectiveFrom : input.effectiveFrom,
    scope: mode === 'correction' ? base.scope : (input.scope ?? base.scope),
    values: { ...base.values, [input.field]: report.value },
  };
  delete (candidate as { effectiveTo?: string }).effectiveTo;
  if (mode !== 'correction' && input.effectiveTo)
    (candidate as { effectiveTo?: string }).effectiveTo = input.effectiveTo;
  if (mode === 'correction' && base.effectiveTo)
    (candidate as { effectiveTo?: string }).effectiveTo = base.effectiveTo;
  const issues = await validateVersion(s, candidate, {
    replacesVersionKey: mode === 'correction' ? base.id : null,
  });
  if (issues.length > 0) return { ok: false, report, issues };

  const draft = await createDraft(s, {
    mode,
    baseVersionId: input.baseVersionId,
    effectiveFrom: input.effectiveFrom,
    effectiveTo: input.effectiveTo ?? null,
    ...(input.scope ? { scope: input.scope } : {}),
    ...(input.regime !== undefined ? { regime: input.regime } : {}),
    changeNote: input.changeNote ?? `Table uploaded from ${input.fileName}`,
  });
  const saved = await saveDraft(s, draft.id, {
    values: { [input.field]: report.value },
    provenance: {
      [input.field]: {
        sources: [
          {
            id: 'upload',
            title: `Uploaded sheet ${input.fileName.slice(0, 120)}`,
            kind: 'secondary',
          },
        ],
        note: `Uploaded from Excel (SHA-256 ${report.fileSha256.slice(0, 16)}…)`,
      },
    },
  });
  if (!saved.ok) throw new RuleRefusedError('errors.rules.invalid', {}, saved.issues[0]?.message);
  await s.audit({
    action: 'rules.table.upload',
    entityType: 'rules.version',
    entityId: draft.id,
    metadata: { field: input.field, fileSha256: report.fileSha256, rows: report.rowCount },
  });
  return { ok: true, draft: await getVersionDetail(s, draft.id), report };
}
