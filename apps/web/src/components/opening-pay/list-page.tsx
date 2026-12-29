'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  CollectionPage,
  DataTable,
  EmptyState,
  Field,
  Input,
  Page,
  PageSkeleton,
  createDataTableColumns,
  toast,
  type DataTableColumn,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { STATE_TONE, STATUS_TONE, useOpeningError, type OpeningPersonRow } from './hooks';
import { monthsText } from './months';
import { StatementDialog } from './statement-dialog';

const col = createDataTableColumns<OpeningPersonRow>();

/** Who is accounted for and who is missing, and the imports that are bringing it in. */
export function OpeningPayPage() {
  const t = useTranslations('openingPay.list');
  const ts = useTranslations('openingPay.state');
  const tb = useTranslations('openingPay.batchStatus');
  const fail = useOpeningError();
  const router = useRouter();
  const utils = trpc.useUtils();
  const query = trpc.openingPay.overview.useQuery(undefined, { retry: false });
  const [stating, setStating] = useState<{ ids: string[]; clear: () => void } | null>(null);
  const [percent, setPercent] = useState<string | null>(null);
  const failed = (error: unknown) => toast({ title: fail(error), tone: 'negative' });
  const tolerance = trpc.openingPay.setTolerance.useMutation({
    onSuccess: async () => {
      toast({ title: t('saved'), tone: 'positive' });
      setPercent(null);
      await utils.openingPay.invalidate();
    },
    onError: failed,
  });
  const href = (personId: string) => `/staff/payroll/opening/people/${personId}`;
  const columns = useMemo<DataTableColumn<OpeningPersonRow>[]>(
    () => [
      col.accessor('name', { header: t('person'), meta: { primary: true } }),
      col.accessor('employeeCode', { header: t('code'), cell: (c) => c.getValue() ?? '—' }),
      col.accessor('state', {
        header: t('status'),
        cell: (c) => (
          <Badge tone={STATE_TONE[c.row.original.state]}>{ts(c.row.original.state)}</Badge>
        ),
      }),
      col.accessor((r) => monthsText(r.missing.length > 0 ? r.missing : r.confirm), {
        id: 'missing',
        header: t('months'),
        cell: (c) => c.getValue() || '—',
      }),
      col.accessor((r) => monthsText(r.months), {
        id: 'covered',
        header: t('covered'),
        cell: (c) => c.getValue() || '—',
      }),
    ],
    [t, ts],
  );

  if (query.isLoading) return <PageSkeleton kind="collection" label={t('loading')} />;
  if (query.isLoadingError)
    return (
      <Page>
        <LoadError query={query} title={fail(query.error)} />
      </Page>
    );
  const data = query.data!;
  const chooseable = (ids: string[]) =>
    ids.filter((id) => {
      const row = data.people.find((p) => p.personId === id);
      // Nobody states their own: another payroll user does.
      return !row?.self && ['missing', 'gap', 'confirm'].includes(row?.state ?? '');
    });

  return (
    <CollectionPage
      header={{
        title: t('title'),
        subtitle: data.taxYear ? t('subtitle', { year: data.taxYear }) : t('noYear'),
        actions: data.canPrepare ? (
          <Button asChild variant="primary">
            <Link href="/staff/payroll/opening/bring">{t('bring')}</Link>
          </Button>
        ) : undefined,
      }}
      above={
        <div className="flex flex-col gap-4">
          {query.isError && <LoadError query={query} title={fail(query.error)} />}
          {data.counts.missing > 0 && (
            <Banner tone="warning" title={t('missingBanner', { count: data.counts.missing })}>
              {t('missingText')}
            </Banner>
          )}
          <Card padding="md">
            <CardHeader title={t('imports')} />
            {data.imports.length === 0 ? (
              <p className="text-callout text-text-2">{t('importsEmpty')}</p>
            ) : (
              <ul className="divide-y divide-border">
                {data.imports.map((batch) => (
                  <li
                    key={batch.id}
                    className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-callout"
                    data-testid="opening-import"
                    data-status={batch.status}
                  >
                    <span className="min-w-0 basis-full break-words sm:basis-0 sm:flex-1">
                      {batch.kind !== 'figures'
                        ? t('importStatement', { count: batch.peopleCount })
                        : batch.fileName
                          ? t('importFile', { name: batch.fileName })
                          : t('importConfirmed', { count: batch.peopleCount })}
                      {batch.preparedBy && (
                        <span className="block text-caption text-text-2">
                          {t('preparedBy', { name: batch.preparedBy })}
                        </span>
                      )}
                    </span>
                    <Badge tone={STATUS_TONE[batch.status]}>{tb(batch.status)}</Badge>
                    <Button asChild size="sm">
                      <Link href={`/staff/payroll/opening/batches/${batch.id}`}>{t('open')}</Link>
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          {data.canSetTolerance && (
            <div className="flex flex-wrap items-end gap-2">
              <Field label={`${t('tolerance')} (${t('percent')})`}>
                <Input
                  inputMode="numeric"
                  className="w-24"
                  value={percent ?? String(data.tolerance.percent)}
                  onChange={(e) => setPercent(e.target.value.replace(/\D/g, '').slice(0, 3))}
                />
              </Field>
              <Button
                disabled={percent === null || percent === ''}
                loading={tolerance.isPending}
                onClick={() => tolerance.mutate({ percent: Number(percent) })}
              >
                {t('save')}
              </Button>
            </div>
          )}
          <StatementDialog
            personIds={stating?.ids ?? null}
            onClose={() => setStating(null)}
            onSent={() => stating?.clear()}
          />
        </div>
      }
      table={
        <DataTable<OpeningPersonRow>
          data={data.people}
          columns={columns}
          getRowId={(r) => r.personId}
          label={t('table')}
          selectable={data.canPrepare}
          rowHref={(r) => href(r.personId)}
          onRowOpen={(r) => router.push(href(r.personId))}
          bulkActions={(ids, clear) => {
            const wanted = chooseable(ids);
            return (
              <Button
                size="sm"
                disabled={wanted.length === 0}
                onClick={() => setStating({ ids: wanted, clear })}
              >
                {t('noEarlierPay')}
              </Button>
            );
          }}
          empty={<EmptyState title={t('empty')} />}
          renderMobileRow={(r) => (
            <div className="flex flex-col gap-1" data-testid="opening-person">
              <span className="flex flex-wrap items-center justify-between gap-2 text-callout">
                {r.name}
                <Badge tone={STATE_TONE[r.state]}>{ts(r.state)}</Badge>
              </span>
              {r.missing.length > 0 && (
                <span className="text-caption text-text-2">
                  {t('months')}: {monthsText(r.missing)}
                </span>
              )}
              {r.confirm.length > 0 && (
                <span className="text-caption text-text-2">
                  {t('confirm', { months: monthsText(r.confirm) })}
                </span>
              )}
            </div>
          )}
        />
      }
    />
  );
}
