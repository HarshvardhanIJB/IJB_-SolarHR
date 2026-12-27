'use client';

import { EmptyState, Page, PageHeader, PageSkeleton, Select } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { Note } from './parts';

/** A department's people against skills and certificates, with the gaps marked in words. */
export function MatrixPage() {
  const t = useTranslations('learning.matrix');
  const [departmentId, setDepartmentId] = useState<string | null>(null);
  const query = trpc.learning.record.matrix.useQuery(departmentId ? { departmentId } : {}, {
    retry: false,
  });
  if (query.isLoading && !query.data) {
    return <PageSkeleton kind="collection" label={t('loading')} />;
  }
  if (!query.data) {
    return (
      <Page>
        <LoadError query={query} />
      </Page>
    );
  }
  const data = query.data;
  return (
    <Page>
      <div data-testid="matrix-page">
        <PageHeader title={t('title')} subtitle={t('subtitle')} />
        {data.departments.length > 1 && (
          <div className="mb-4 max-w-sm">
            <Select
              aria-label={t('department')}
              value={data.departmentId ?? ''}
              onValueChange={setDepartmentId}
              options={data.departments.map((d) => ({ value: d.id, label: d.name }))}
            />
          </div>
        )}
        {data.rows.length === 0 || data.columns.length === 0 ? (
          <EmptyState illustration="chart" title={t('emptyTitle')} description={t('emptyText')} />
        ) : (
          <>
            <Note>{t('legend')}</Note>
            <div
              className="mt-3 overflow-x-auto rounded-card border border-border outline-none focus-visible:ring-3 focus-visible:ring-accent-soft"
              role="region"
              aria-label={t('title')}
              tabIndex={0}
            >
              <table className="w-full border-collapse text-callout">
                <thead>
                  <tr className="border-b border-border">
                    <th
                      scope="col"
                      className="sticky left-0 border-r border-border bg-surface px-3 py-2 text-left"
                    >
                      {t('person')}
                    </th>
                    {data.columns.map((column) => (
                      <th key={column.id} scope="col" className="px-3 py-2 text-left font-medium">
                        {column.name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((row) => (
                    <tr
                      key={row.personId}
                      className="border-b border-border"
                      data-testid="matrix-row"
                      data-person={row.name}
                    >
                      <th scope="row" className="sticky left-0 bg-surface px-3 py-2 text-left">
                        <Link
                          href={`/staff/learning/people/${row.personId}`}
                          className="text-accent-ink"
                        >
                          {row.name}
                        </Link>
                        <span className="block font-normal text-text-2">{row.title}</span>
                      </th>
                      {row.cells.map((cell, i) => {
                        const column = data.columns[i]!;
                        const has =
                          cell.level === null
                            ? '—'
                            : column.kind === 'certification'
                              ? t('held')
                              : (data.levelNames[cell.level - 1] ?? String(cell.level));
                        const needs =
                          cell.required === null || column.kind === 'certification'
                            ? null
                            : (data.levelNames[cell.required - 1] ?? String(cell.required));
                        return (
                          <td
                            key={cell.columnId}
                            className="px-3 py-2 align-top"
                            data-gap={cell.gap}
                          >
                            <span className="block text-text">{has}</span>
                            {cell.gap && (
                              <span className="block text-negative-ink">
                                {needs ? t('gapNeeds', { level: needs }) : t('gapMissing')}
                              </span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </Page>
  );
}
