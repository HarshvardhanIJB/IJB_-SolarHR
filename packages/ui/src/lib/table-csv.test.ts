import { describe, expect, it } from 'vitest';
import { tableCsv } from './table-csv';

const row = (values: Record<string, unknown>) => ({
  original: values,
  getValue: (id: string) => values[id],
});
const rows = [row({ name: 'Asha, Demo', phone: '9000000001', city: null })];

describe('tableCsv', () => {
  it('exports every column by default', () => {
    const columns = [
      { id: 'name', columnDef: { meta: { label: 'Name' } } },
      { id: 'phone', columnDef: {} },
      { id: 'city', columnDef: { meta: { export: true, exportValue: () => 'Pune' } } },
    ];
    expect(tableCsv(columns, rows)).toBe('Name,phone,city\n"Asha, Demo",9000000001,Pune');
  });

  it('leaves out the head and the value of a column with export: false', () => {
    const columns = [
      { id: 'name', columnDef: { meta: { label: 'Name' } } },
      { id: 'phone', columnDef: { meta: { export: false, exportValue: () => '9000000001' } } },
      { id: 'city', columnDef: {} },
    ];
    expect(tableCsv(columns, rows)).toBe('Name,city\n"Asha, Demo",');
  });
});
