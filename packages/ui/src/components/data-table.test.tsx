import { NextIntlClientProvider } from 'next-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import en from '../i18n/en.json';
import { DataTable, createDataTableColumns } from './data-table';
import { TooltipProvider } from './tooltip';

interface Department {
  id: string;
  name: string;
  parentId: string | null;
  active: boolean;
}

const PARENT = '0b6f8a52-1111-4222-8333-944455556666';
const names = new Map([[PARENT, 'Operations']]);
const helper = createDataTableColumns<Department>();
const columns = [
  helper.accessor('name', { header: 'Name', meta: { primary: true } }),
  helper.accessor('parentId', {
    header: 'Parent',
    cell: (c) => names.get(c.getValue() ?? '') ?? '—',
  }),
  helper.accessor('active', {
    header: 'Status',
    cell: (c) => (c.getValue() ? 'Active' : 'Inactive'),
  }),
];

/** The phone cards of a table that gives no card of its own: the list that comes before the table. */
function cards(row: Department): string {
  const html = renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={{ ui: en }} timeZone="Asia/Kolkata">
      <TooltipProvider>
        <DataTable label="Departments" data={[row]} columns={columns} getRowId={(r) => r.id} />
      </TooltipProvider>
    </NextIntlClientProvider>,
  );
  const list = /<ul[^>]*aria-label="Departments"[^>]*>(.*?)<\/ul>/s.exec(html)?.[1] ?? '';
  return list.replace(/<[^>]+>/g, '|');
}

describe('DataTable phone card', () => {
  it('shows what the table cell shows, not the raw value', () => {
    const text = cards({ id: '1', name: 'Safety', parentId: PARENT, active: true });
    expect(text).toContain('Safety');
    expect(text).toContain('Operations');
    expect(text).toContain('Active');
    expect(text).not.toContain(PARENT);
    expect(text).not.toContain('true');
  });

  it('leaves an empty value out', () => {
    const text = cards({ id: '2', name: 'Finance', parentId: null, active: false });
    expect(text).toContain('Inactive');
    expect(text).not.toContain('—');
  });
});

describe('DataTable toolbar', () => {
  const html = (toolbar?: ReactNode) =>
    renderToStaticMarkup(
      <NextIntlClientProvider locale="en" messages={{ ui: en }} timeZone="Asia/Kolkata">
        <TooltipProvider>
          <DataTable
            label="Departments"
            data={[{ id: '1', name: 'Safety', parentId: null, active: true }]}
            columns={columns}
            getRowId={(r) => r.id}
            selectable={false}
            toolbar={toolbar}
          />
        </TooltipProvider>
      </NextIntlClientProvider>,
    );

  it('is there by default, with any extra controls', () => {
    expect(html()).toContain('<input');
    expect(html(<b>Extra</b>)).toContain('<b>Extra</b>');
  });

  it('is left out with false, and the table stays', () => {
    expect(html(false)).not.toContain('<input');
    expect(html(false)).toContain('<table');
  });
});
