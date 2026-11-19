import { departments } from '@solarhr/db';
import { corePermissions } from '../access/permissions';
import { departmentsResource } from '../resources';
import { defineImportSpec, type CellValue, type ParsedRow, type RowIssue } from './spec';

/*
 * Sample import spec: departments (an existing table). Rows are matched by code, so importing an
 * edited export updates records instead of duplicating them. Parents may be departments that
 * already exist or rows of the same file.
 */

export interface DepartmentImportSummary {
  created: number;
  updated: number;
  unchanged: number;
}

const upper = (value: CellValue) => (typeof value === 'string' ? value.trim().toUpperCase() : '');
const CODE = /^[A-Z][A-Z0-9_-]{1,19}$/;

export const departmentImportSpec = defineImportSpec<DepartmentImportSummary>({
  key: 'core.departments',
  version: 1,
  title: 'Departments',
  permissions: {
    import: corePermissions['core.department.manage'],
    export: corePermissions['core.department.read'],
  },
  columns: [
    {
      key: 'code',
      header: 'Code',
      type: 'text',
      required: true,
      note: 'Short unique code, capital letters, digits, - or _. An existing code updates that department.',
      example: 'EXAMPLE-01',
      maxLength: 20,
      validate: (value) =>
        CODE.test(upper(value))
          ? undefined
          : 'Use 2 to 20 capital letters, digits, - or _, starting with a letter.',
    },
    {
      key: 'name',
      header: 'Name',
      type: 'text',
      required: true,
      note: 'Department name.',
      example: 'Example department',
      maxLength: 100,
    },
    {
      key: 'parentCode',
      header: 'Parent code',
      type: 'text',
      note: 'Code of the parent department: one that exists, or one in this file. Leave empty for a top-level department.',
      example: '',
      maxLength: 20,
      lookup: {
        name: 'departments',
        allowUnresolved: true,
        load: async ({ s }) =>
          new Map(
            (await s.list(departmentsResource)).map((row) => [row.code.toUpperCase(), row.id]),
          ),
      },
    },
    {
      key: 'active',
      header: 'Active',
      type: 'boolean',
      note: 'Yes or No. Empty means Yes.',
      example: 'Yes',
    },
  ],

  async fileRules(rows, { s }): Promise<RowIssue[]> {
    const issues: RowIssue[] = [];
    const error = (row: ParsedRow, column: string, message: string) =>
      issues.push({
        severity: 'error',
        row: row.rowNumber,
        column,
        code: 'excel.row.custom',
        message,
      });

    const seen = new Map<string, number>();
    for (const row of rows) {
      const code = upper(row.values.code);
      if (!code) continue;
      const first = seen.get(code);
      if (first !== undefined) error(row, 'code', `Code ${code} is already used in row ${first}.`);
      else seen.set(code, row.rowNumber);
    }

    // Parent structure after the import: database departments overlaid with the file's rows.
    const existing = await s.list(departmentsResource);
    const idToCode = new Map(existing.map((row) => [row.id, row.code.toUpperCase()]));
    const parentOf = new Map<string, string | null>(
      existing.map((row) => [
        row.code.toUpperCase(),
        row.parentId ? (idToCode.get(row.parentId) ?? null) : null,
      ]),
    );
    for (const row of rows) {
      const code = upper(row.values.code);
      if (code) parentOf.set(code, upper(row.values.parentCode) || null);
    }
    for (const row of rows) {
      const code = upper(row.values.code);
      const parent = upper(row.values.parentCode);
      if (!code || !parent) continue;
      if (parent === code) {
        error(row, 'parentCode', 'A department cannot be its own parent.');
        continue;
      }
      if (!parentOf.has(parent)) {
        error(
          row,
          'parentCode',
          `Parent ${parent} is neither an existing department nor a row of this file.`,
        );
        continue;
      }
      // Walk up from the parent: reaching this code again means a loop.
      const walked = new Set<string>();
      for (
        let cursor: string | null = parent;
        cursor && !walked.has(cursor);
        cursor = parentOf.get(cursor) ?? null
      ) {
        if (cursor === code) {
          error(row, 'parentCode', 'This parent would create a loop.');
          break;
        }
        walked.add(cursor);
      }
    }
    return issues;
  },

  async commit({ s }, rows): Promise<DepartmentImportSummary> {
    const summary: DepartmentImportSummary = { created: 0, updated: 0, unchanged: 0 };
    const existing = await s.list(departmentsResource);
    const byCode = new Map(existing.map((row) => [row.code.toUpperCase(), row]));
    const idByCode = new Map(existing.map((row) => [row.code.toUpperCase(), row.id]));

    // Parents before children, so every parent id exists when its child is written.
    const pending = rows.map((row) => ({
      code: upper(row.values.code),
      name: String(row.values.name).trim(),
      parentCode: upper(row.values.parentCode) || null,
      active: row.values.active === undefined ? true : row.values.active === true,
    }));
    const fileCodes = new Set(pending.map((row) => row.code));
    const placed = new Set<string>();
    while (pending.length > 0) {
      const index = pending.findIndex(
        (row) => !row.parentCode || !fileCodes.has(row.parentCode) || placed.has(row.parentCode),
      );
      const row = pending.splice(index === -1 ? 0 : index, 1)[0]!;
      const parentId = row.parentCode ? (idByCode.get(row.parentCode) ?? null) : null;
      const current = byCode.get(row.code);
      if (current) {
        if (
          current.name === row.name &&
          current.parentId === parentId &&
          current.active === row.active
        ) {
          summary.unchanged += 1;
        } else {
          await s.update(departmentsResource, current.id, {
            name: row.name,
            parentId,
            active: row.active,
          });
          summary.updated += 1;
        }
      } else {
        const created = await s.create(departmentsResource, {
          code: row.code,
          name: row.name,
          parentId,
          active: row.active,
        });
        idByCode.set(row.code, created.id);
        summary.created += 1;
      }
      placed.add(row.code);
    }
    return summary;
  },

  async exportRows({ s }) {
    const list = await s.list(departmentsResource, { orderBy: [departments.code] });
    const codeById = new Map(list.map((row) => [row.id, row.code]));
    return list.map((row) => ({
      code: row.code,
      name: row.name,
      parentCode: row.parentId ? codeById.get(row.parentId) : undefined,
      active: row.active,
    }));
  },
});
