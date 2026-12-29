'use client';

import {
  Banner,
  Card,
  CollectionPage,
  DataTable,
  EmptyState,
  Page,
  PageSkeleton,
  SegmentedControl,
  createDataTableColumns,
  type DataTableColumn,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useMemo } from 'react';
import { trpc } from '../../trpc/client';
import { ApprovalActions } from '../records/approval-actions';
import { LoadError } from '../load-error';
import { dayText } from '../loans/hooks';
import { useTaxError, type TaxQueueRow } from './hooks';

const col = createDataTableColumns<TaxQueueRow>();

/** Payroll's queue: who has proofs nobody has looked at, and reopenings waiting for approval. */
export function VerifyPage() {
  const t = useTranslations('taxDeclarations.verify');
  const router = useRouter();
  const year = useSearchParams().get('year');
  const fail = useTaxError();
  const query = trpc.taxDeclarations.queue.useQuery(year ? { taxYear: year } : undefined, {
    retry: false,
  });
  const taxYear = query.data?.taxYear ?? '';
  const href = (personId: string) => `/staff/tax/declarations/${personId}?year=${taxYear}`;
  const columns = useMemo<DataTableColumn<TaxQueueRow>[]>(
    () => [
      col.accessor('fullName', { header: t('person'), meta: { primary: true } }),
      col.accessor('waiting', {
        header: t('waiting'),
        meta: { align: 'right' },
        cell: (c) => t('items', { count: c.getValue() }),
      }),
      col.accessor('since', {
        header: t('since'),
        cell: (c) => dayText(c.getValue()),
      }),
    ],
    [t],
  );

  if (query.isLoading) return <PageSkeleton kind="collection" label={t('loading')} />;
  if (query.isLoadingError)
    return (
      <Page>
        <LoadError query={query} title={fail(query.error)} />
      </Page>
    );
  const data = query.data!;
  const empty = <EmptyState title={t('empty')} />;
  return (
    <CollectionPage
      header={{
        title: t('title'),
        subtitle: data.taxYear ? t('subtitle', { year: data.taxYear }) : undefined,
      }}
      above={
        <div className="flex flex-col gap-3">
          {data.years.length > 1 && (
            <SegmentedControl
              aria-label={t('yearLabel')}
              value={data.taxYear}
              onValueChange={(v) => router.replace(`/staff/tax/verify?year=${v}`)}
              options={data.years.map((y) => ({ value: y, label: y }))}
            />
          )}
          {data.reopens.length > 0 && (
            <section aria-labelledby="tax-reopens" className="flex flex-col gap-2">
              <h2 id="tax-reopens" className="text-headline">
                {t('reopens')}
              </h2>
              {data.reopens.map((r) => (
                <Card key={r.id} padding="md" data-testid="reopen-waiting">
                  <p className="text-headline">
                    <Link href={`/staff/tax/declarations/${r.personId}?year=${r.taxYear}`}>
                      {t('reopenRow', { name: r.fullName, year: r.taxYear })}
                    </Link>
                  </p>
                  <p className="mt-1 text-callout text-text-2">{r.reason}</p>
                  <Banner tone="info" title={t('reopenWaiting')} />
                  <div className="mt-2 flex flex-wrap gap-2">
                    <ApprovalActions entityType="tax.regime_reopen" entityId={r.id} />
                  </div>
                </Card>
              ))}
            </section>
          )}
        </div>
      }
      table={
        <DataTable<TaxQueueRow>
          data={data.rows}
          columns={columns}
          getRowId={(r) => r.personId}
          label={t('table')}
          selectable={false}
          onRowOpen={(r) => router.push(href(r.personId))}
          empty={empty}
          renderMobileRow={(r) => (
            <div className="flex flex-col gap-1 py-1" data-testid="tax-queue-row">
              <span className="text-callout">{r.fullName}</span>
              <span className="text-caption text-text-2">
                {t('items', { count: r.waiting })} · {dayText(r.since)}
              </span>
            </div>
          )}
        />
      }
    />
  );
}
