'use client';

import { Button, Card, EmptyState, Skeleton } from '@solarhr/ui';
import { ChevronRight, LayoutDashboard, Plus } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { trpc } from '../../../trpc/client';
import { LoadError } from '../../load-error';
import { useErrorText } from '../hooks';

/** The reports you built or were given, above the standard ones. */
export function SavedList() {
  const t = useTranslations('reports.builder');
  const errorText = useErrorText();
  const list = trpc.reports.saved.list.useQuery(undefined, { retry: false });
  return (
    <section aria-labelledby="reports-saved">
      <div className="mb-2 flex flex-wrap items-center gap-3">
        <h2 id="reports-saved" className="flex-1 text-headline">
          {t('yours')}
        </h2>
        <Button asChild variant="secondary" size="sm">
          <Link href="/staff/reports/boards" data-testid="boards-link">
            <LayoutDashboard aria-hidden="true" />
            {t('boards')}
          </Link>
        </Button>
        <Button asChild variant="primary" size="sm">
          <Link href="/staff/reports/builder" data-testid="new-report">
            <Plus aria-hidden="true" />
            {t('newTitle')}
          </Link>
        </Button>
      </div>
      {list.isLoading && <Skeleton className="h-24" rounded="card" />}
      {list.isError && <LoadError query={list} title={errorText(list.error)} />}
      {list.data && list.data.length === 0 && (
        <EmptyState illustration="documents" title={t('noSaved')} description={t('noSavedHint')} />
      )}
      {list.data && list.data.length > 0 && (
        <Card padding="none">
          <ul className="divide-y divide-border" data-testid="saved-list">
            {list.data.map((report) => (
              <li key={report.id}>
                <Link
                  href={`/staff/reports/saved/${report.id}`}
                  className="flex items-center gap-3 px-4 py-3 hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block text-body font-medium">{report.name}</span>
                    <span className="block text-callout text-text-2">
                      {report.mine
                        ? report.datasetTitle
                        : t('byline', { dataset: report.datasetTitle, owner: report.ownerName })}
                    </span>
                  </span>
                  <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-text-3" />
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </section>
  );
}
