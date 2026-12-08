'use client';

import {
  Badge,
  Button,
  CollectionPage,
  createDataTableColumns,
  DataTable,
  FirstRun,
  formatDate,
} from '@solarhr/ui';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';
import { trpc } from '../../trpc/client';
import { useRulesError, type RulesOutputs } from './hooks';
import { NoAccess } from './no-access';
import { LoadError } from '../load-error';

type Row = RulesOutputs['versions']['drafts'][number];
const helper = createDataTableColumns<Row>();

/** Rule changes in progress: drafts being written, waiting for an approver, sent back or rejected. */
export function ChangesPage() {
  const t = useTranslations('rules.changes');
  const ts = useTranslations('rules.states');
  const errorText = useRulesError();
  const router = useRouter();
  const drafts = trpc.rules.versions.drafts.useQuery(undefined, { retry: false });
  const rows = useMemo(() => drafts.data ?? [], [drafts.data]);
  const columns = useMemo(
    () => [
      helper.accessor('packLabel', {
        header: t('cols.pack'),
        cell: (c) => (
          <span className="flex flex-col">
            <span className="font-medium">{c.getValue()}</span>
            <span className="font-mono text-caption text-text-2">{c.row.original.versionKey}</span>
          </span>
        ),
        meta: { label: t('cols.pack') },
      }),
      helper.accessor((r) => r.scope.state ?? '', {
        id: 'place',
        header: t('cols.place'),
        cell: (c) =>
          c.getValue() ? `${ts(c.getValue() as never)} (${c.getValue()})` : t('allIndia'),
        meta: { label: t('cols.place') },
      }),
      helper.accessor('effectiveFrom', {
        header: t('cols.from'),
        cell: (c) => <span className="num">{formatDate(c.getValue())}</span>,
        meta: { label: t('cols.from') },
      }),
      helper.accessor('submission', {
        header: t('cols.status'),
        filterFn: 'inSet',
        cell: (c) => (
          <Badge
            tone={
              c.getValue() === 'pending'
                ? 'accent'
                : c.getValue() === 'none'
                  ? 'neutral'
                  : 'warning'
            }
          >
            {t(`status.${c.getValue()}`)}
          </Badge>
        ),
        meta: {
          label: t('cols.status'),
          filter: {
            options: (['none', 'pending', 'sent_back', 'rejected'] as const).map((s) => ({
              value: s,
              label: t(`status.${s}`),
            })),
          },
          exportValue: (r) => t(`status.${(r as Row).submission}`),
        },
      }),
      helper.accessor((r) => r.createdByName ?? '', {
        id: 'by',
        header: t('cols.madeBy'),
        cell: (c) => c.getValue() || '—',
        meta: { label: t('cols.madeBy') },
      }),
      helper.accessor('updatedAt', {
        header: t('cols.updated'),
        cell: (c) => <span className="num">{formatDate(c.getValue())}</span>,
        meta: { label: t('cols.updated') },
      }),
    ],
    [t, ts],
  );
  if (drafts.isError && drafts.error.data?.code === 'FORBIDDEN') return <NoAccess />;
  return (
    <CollectionPage
      header={{
        title: t('title'),
        subtitle: t('subtitle'),
        back: { href: '/staff/settings/rules', label: t('back') },
        actions: (
          <Button asChild>
            <Link href="/staff/settings/rules">{t('allPacks')}</Link>
          </Button>
        ),
      }}
      above={
        drafts.isError ? (
          <LoadError query={drafts} title={t('loadFailed')}>
            {errorText(drafts.error)}
          </LoadError>
        ) : undefined
      }
      table={
        drafts.isLoadingError ? null : !drafts.isLoading && rows.length === 0 && !drafts.isError ? (
          <FirstRun illustration="inbox" title={t('emptyTitle')} description={t('emptyBody')} />
        ) : (
          <DataTable
            label={t('title')}
            data={rows}
            columns={columns}
            getRowId={(r) => r.id}
            loading={drafts.isLoading}
            searchPlaceholder={t('search')}
            selectable={false}
            onRowOpen={(r) => router.push(`/staff/settings/rules/versions/${r.id}`)}
            renderMobileRow={(r) => (
              <span className="flex items-center gap-3">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body font-medium">{r.packLabel}</span>
                  <span className="block truncate text-callout text-text-2">
                    {r.scope.state ?? t('allIndia')} · {formatDate(r.effectiveFrom)}
                  </span>
                </span>
                <Badge
                  tone={
                    r.submission === 'pending'
                      ? 'accent'
                      : r.submission === 'none'
                        ? 'neutral'
                        : 'warning'
                  }
                >
                  {t(`status.${r.submission}`)}
                </Badge>
              </span>
            )}
          />
        )
      }
    />
  );
}
