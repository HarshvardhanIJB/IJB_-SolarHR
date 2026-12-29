'use client';

import {
  Badge,
  CollectionPage,
  createDataTableColumns,
  DataTable,
  FirstRun,
  GradePill,
  formatDate,
} from '@solarhr/ui';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';
import { trpc } from '../../trpc/client';
import { HiringSectionNav } from '../hiring/section-nav';
import { NoAccess } from '../hiring/no-access';
import { loose, OFFER_PATHS, stateTone, useCan, type OfferListRow } from './hooks';
import { OfferSettingsDialog } from './settings-dialog';
import { LoadError } from '../load-error';
import { RowLink } from '../org/row-link';

const helper = createDataTableColumns<OfferListRow>();

/** Every offer in scope: where it stands, until when it is valid, and whether it carries an exception (never the amount). */
export function OffersPage() {
  const t = useTranslations('offers.list');
  const ts = loose(useTranslations('offers.state'));
  const router = useRouter();
  const { can } = useCan();
  const list = trpc.offers.list.useQuery({}, { retry: false });

  const columns = useMemo(
    () => [
      helper.accessor('candidateName', {
        header: t('cols.candidate'),
        cell: (c) => (
          <span className="flex flex-col">
            <span className="font-medium">
              <RowLink href={OFFER_PATHS.workspace(c.row.original.applicationId)}>
                {c.getValue()}
              </RowLink>
            </span>
            <span className="text-caption text-text-2">{c.row.original.openingTitle}</span>
          </span>
        ),
        meta: { label: t('cols.candidate') },
      }),
      helper.accessor('gradeCode', {
        header: t('cols.grade'),
        cell: (c) => <GradePill grade={c.getValue()} />,
        meta: { label: t('cols.grade') },
      }),
      helper.accessor('state', {
        header: t('cols.state'),
        filterFn: 'inSet',
        cell: (c) => <Badge tone={stateTone[c.getValue()]}>{ts(c.getValue())}</Badge>,
        meta: {
          label: t('cols.state'),
          filter: {
            options: [...new Set((list.data ?? []).map((r) => r.state))].map((s) => ({
              value: s,
              label: ts(s),
            })),
          },
        },
      }),
      helper.accessor('versionNo', {
        header: t('cols.version'),
        cell: (c) => <span className="num">v{c.getValue()}</span>,
        meta: { label: t('cols.version') },
      }),
      helper.accessor('validUntil', {
        header: t('cols.validUntil'),
        cell: (c) => <span className="num">{formatDate(c.getValue())}</span>,
        meta: { label: t('cols.validUntil') },
      }),
      helper.accessor('joiningDate', {
        header: t('cols.joining'),
        cell: (c) => <span className="num">{formatDate(c.getValue())}</span>,
        meta: { label: t('cols.joining') },
      }),
      helper.accessor('exception', {
        header: t('cols.exception'),
        cell: (c) => (c.getValue() ? <Badge tone="warning">{t('exception')}</Badge> : null),
        meta: { label: t('cols.exception') },
      }),
      helper.accessor('annualPay', {
        header: t('cols.pay'),
        cell: (c) => (
          <span className="num text-text-2" aria-label={t('masked')}>
            {c.getValue()}
          </span>
        ),
        meta: { label: t('cols.pay'), align: 'right' },
      }),
    ],
    [t, ts, list.data],
  );

  if (list.isError && ['FORBIDDEN', 'NOT_FOUND'].includes(list.error.data?.code ?? '')) {
    return <NoAccess />;
  }
  const rows = list.data ?? [];
  return (
    <CollectionPage
      header={{
        title: t('title'),
        subtitle: t('subtitle'),
        ...(can('offers.settings.manage') ? { actions: <OfferSettingsDialog /> } : {}),
      }}
      above={
        <>
          <HiringSectionNav />
          {/* A refresh that failed leaves the offers on screen with the error above them. */}
          {list.isError && !list.isLoadingError && (
            <div className="mt-4">
              <LoadError query={list} />
            </div>
          )}
        </>
      }
      table={
        list.isLoadingError ? (
          <LoadError query={list} />
        ) : !list.isLoading && rows.length === 0 && !list.isError ? (
          <FirstRun illustration="inbox" title={t('emptyTitle')} description={t('emptyBody')} />
        ) : (
          <DataTable
            label={t('title')}
            data={rows}
            columns={columns}
            getRowId={(r) => r.id}
            loading={list.isLoading}
            searchPlaceholder={t('search')}
            exportFileName="offers"
            selectable={false}
            rowHref={(r) => OFFER_PATHS.workspace(r.applicationId)}
            onRowOpen={(r) => router.push(OFFER_PATHS.workspace(r.applicationId))}
            renderMobileRow={(r) => (
              <span className="flex items-center gap-3">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body font-medium">{r.candidateName}</span>
                  <span className="block truncate text-callout text-text-2">{r.openingTitle}</span>
                </span>
                <Badge tone={stateTone[r.state]}>{ts(r.state)}</Badge>
              </span>
            )}
          />
        )
      }
    />
  );
}
