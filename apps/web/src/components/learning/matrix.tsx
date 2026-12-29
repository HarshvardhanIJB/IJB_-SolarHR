'use client';

import {
  EmptyState,
  Page,
  PageHeader,
  PageSkeleton,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from '@solarhr/ui';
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
            <Table label={t('title')} pinFirstColumn className="mt-3">
              <TableHead>
                <TableRow>
                  <TableHeaderCell>{t('person')}</TableHeaderCell>
                  {data.columns.map((column) => (
                    <TableHeaderCell key={column.id} className="whitespace-normal">
                      {column.name}
                    </TableHeaderCell>
                  ))}
                </TableRow>
              </TableHead>
              <TableBody>
                {data.rows.map((row) => (
                  <TableRow key={row.personId} data-testid="matrix-row" data-person={row.name}>
                    <TableCell header>
                      <Link
                        href={`/staff/learning/people/${row.personId}`}
                        className="font-medium text-accent-ink"
                      >
                        {row.name}
                      </Link>
                      <span className="block text-text-2">{row.title}</span>
                    </TableCell>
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
                        <TableCell key={cell.columnId} className="align-top" data-gap={cell.gap}>
                          <span className="block text-text">{has}</span>
                          {cell.gap && (
                            <span className="block text-negative-ink">
                              {needs ? t('gapNeeds', { level: needs }) : t('gapMissing')}
                            </span>
                          )}
                        </TableCell>
                      );
                    })}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </>
        )}
      </div>
    </Page>
  );
}
