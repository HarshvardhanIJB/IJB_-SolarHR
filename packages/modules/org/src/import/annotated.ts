import {
  buildAnnotatedWorkbook,
  type ColumnDef,
  type ImportSpec,
  type RawTable,
  type RowIssue,
} from '@solarhr/core/excel';
import type { HierarchyRow, ReviewCategory, ReviewItem } from './types';

/*
 * The annotated download: the rows as read, with every review item written next to its row (and
 * the cell it is about highlighted), built with the Excel kit. The spec here only describes
 * columns for the kit; it is not registered as an importable spec.
 */

const col = (key: string, header: string): ColumnDef => ({
  key,
  header,
  type: 'text',
  example: '',
});

const columns: ColumnDef[] = [
  col('srNo', 'Sr. No.'),
  col('dept', 'Dept'),
  col('name', 'Name of the Person'),
  col('grade', 'Grade'),
  col('designation', 'Designation'),
  col('phone', 'Contact Details'),
  col('email', 'Mail'),
  col('remark', 'Remark'),
];

const annotationSpec: ImportSpec = {
  key: 'org.hierarchy',
  version: 1,
  title: 'Organisation hierarchy (review)',
  sheetName: 'Review',
  columns,
  permissions: { import: 'org.import.manage', export: 'org.import.read' },
  commit: async () => {
    throw new Error('Not importable');
  },
  exportRows: async () => [],
};

const COLUMN_OF: Record<ReviewCategory, string> = {
  missing_entity: 'remark',
  shared_email: 'email',
  invalid_phone: 'phone',
  unknown_grade: 'grade',
  unknown_department: 'dept',
  possible_duplicate: 'name',
  department_mismatch: 'designation',
  vacant_seat: 'name',
  inferred_reports_to: 'designation',
  missing_designation: 'designation',
  invalid_reports_to: 'designation',
};

const MESSAGE: Record<ReviewCategory, string> = {
  missing_entity: 'No legal entity could be taken from the remark.',
  shared_email: 'This mailbox is shared with another row.',
  invalid_phone: 'The phone number does not have a valid number of digits.',
  unknown_grade: 'This grade is not in the grade master.',
  unknown_department: 'This department is not in the department master.',
  possible_duplicate: 'This person may already be listed (same name).',
  department_mismatch: 'The designation does not look like it belongs to this department.',
  vacant_seat: 'No person is named: this seat will be imported as a vacancy.',
  inferred_reports_to: 'Reporting line proposed by the import; needs confirmation.',
  missing_designation: 'The designation is empty.',
  invalid_reports_to: 'The chosen reporting line is not valid.',
};

export function buildAnnotatedHierarchy(
  rows: readonly HierarchyRow[],
  items: readonly ReviewItem[],
  now: Date,
): Promise<Buffer> {
  const headers = new Map(columns.map((column, index) => [index + 1, column.header]));
  const position = new Map(columns.map((column, index) => [column.key, index + 1]));
  const rowOf = new Map(rows.map((row, index) => [row.rowNumber, index + 2]));
  const cell = (value: string | number | null) =>
    value === null || value === ''
      ? ({ kind: 'empty' } as const)
      : ({ kind: 'value', value } as const);
  const table: RawTable = {
    headers,
    meta: null,
    rows: rows.map((row, index) => ({
      rowNumber: index + 2,
      cells: new Map([
        [position.get('srNo')!, cell(row.srNo)],
        [position.get('dept')!, cell(row.dept)],
        [position.get('name')!, cell(row.name)],
        [position.get('grade')!, cell(row.grade)],
        [position.get('designation')!, cell(row.designation)],
        [position.get('phone')!, cell(row.phoneRaw)],
        [position.get('email')!, cell(row.email)],
        [position.get('remark')!, cell(row.remark)],
      ]),
    })),
  };
  const issues: RowIssue[] = items
    .filter((item) => item.status !== 'fixed')
    .map((item) => ({
      severity: item.severity === 'error' ? ('error' as const) : ('warning' as const),
      row: rowOf.get(item.rowNumber) ?? 0,
      column: COLUMN_OF[item.category],
      code: `org.import.${item.category}`,
      message:
        item.category === 'inferred_reports_to'
          ? `${MESSAGE[item.category]}`
          : MESSAGE[item.category],
    }));
  return buildAnnotatedWorkbook(annotationSpec, table, issues, now);
}
