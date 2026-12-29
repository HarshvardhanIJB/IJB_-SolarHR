'use client';

import { EmptyState, SkeletonTable } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { trpc } from '../../../trpc/client';
import { LoadError } from '../../load-error';
import { useErrorText } from '../hooks';
import { LinkTable } from './link-table';

/** The reports you built or were given, above the standard ones. */
export function SavedList() {
  const t = useTranslations('reports.builder');
  const errorText = useErrorText();
  const list = trpc.reports.saved.list.useQuery(undefined, { retry: false });
  return (
    <section aria-labelledby="reports-saved">
      <h2 id="reports-saved" className="mb-2 text-headline">
        {t('yours')}
      </h2>
      {list.isLoading && (
        <div className="rounded-card border border-border bg-surface">
          <SkeletonTable rows={3} />
        </div>
      )}
      {list.isError && <LoadError query={list} title={errorText(list.error)} />}
      {list.data && list.data.length === 0 && (
        <EmptyState
          illustration={false}
          compact
          title={t('noSaved')}
          description={t('noSavedHint')}
        />
      )}
      {list.data && list.data.length > 0 && (
        <LinkTable
          testId="saved-list"
          label={t('yours')}
          columns={[t('name'), t('dataset'), t('owner')]}
          rows={list.data.map((report) => ({
            id: report.id,
            href: `/staff/reports/saved/${report.id}`,
            name: report.name,
            cells: [report.datasetTitle, report.mine ? t('you') : report.ownerName],
          }))}
        />
      )}
    </section>
  );
}
