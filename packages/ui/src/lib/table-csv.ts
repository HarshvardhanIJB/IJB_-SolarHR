interface CsvColumn {
  id: string;
  columnDef: {
    meta?:
      | {
          label?: string;
          export?: boolean | undefined;
          exportValue?: (row: unknown) => string;
        }
      | undefined;
  };
}

interface CsvRow {
  original: unknown;
  getValue: (columnId: string) => unknown;
}

const escape = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** The file a `DataTable` exports. A column with `meta.export: false` gives neither head nor value. */
export function tableCsv(columns: readonly CsvColumn[], rows: readonly CsvRow[]): string {
  const cols = columns.filter((c) => c.columnDef.meta?.export !== false);
  const header = cols.map((c) => escape(c.columnDef.meta?.label ?? c.id)).join(',');
  const lines = rows.map((r) =>
    cols
      .map((c) => {
        const exportValue = c.columnDef.meta?.exportValue;
        return escape(exportValue ? exportValue(r.original) : String(r.getValue(c.id) ?? ''));
      })
      .join(','),
  );
  return [header, ...lines].join('\n');
}
