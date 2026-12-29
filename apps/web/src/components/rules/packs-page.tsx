'use client';

import {
  Badge,
  Banner,
  Button,
  CollectionPage,
  createDataTableColumns,
  DataTable,
  FirstRun,
  formatDate,
  toast,
} from '@solarhr/ui';
import { Download, FileUp, ListChecks } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { useCan } from '../org/hooks';
import { downloadText, scopeQuery, useRulesError, type PackItem, type ReadScope } from './hooks';
import { NoAccess } from './no-access';
import { ScopeBar } from './scope-bar';
import { LoadError } from '../load-error';

const helper = createDataTableColumns<PackItem>();

/** Settings → Rules: every rule pack, the version in force for a date and place, and what is still unverified. */
export function PacksPage({ initial }: { initial: ReadScope }) {
  const t = useTranslations('rules.packs');
  const ts = useTranslations('rules.states');
  const errorText = useRulesError();
  const router = useRouter();
  const { can } = useCan();
  const [scope, setScope] = useState<ReadScope>(initial);
  const packs = trpc.rules.packs.list.useQuery(
    { asOf: scope.asOf, ...(scope.state ? { state: scope.state } : {}) },
    { retry: false },
  );
  const drafts = trpc.rules.versions.drafts.useQuery(undefined, { retry: false });
  const exportAll = trpc.rules.file.export.useMutation({
    onSuccess: (file) => {
      downloadText(file.fileName, file.json);
      toast({
        title: t('exported', { packs: file.packs, versions: file.versions }),
        tone: 'positive',
      });
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });

  const change = (next: ReadScope) => {
    setScope(next);
    router.replace(scopeQuery(next), { scroll: false });
  };
  const rows = useMemo(() => packs.data ?? [], [packs.data]);
  const columns = useMemo(
    () => [
      helper.accessor('label', {
        header: t('cols.pack'),
        cell: (c) => (
          <span className="flex flex-col">
            <span className="font-medium">{c.getValue()}</span>
            <span className="font-mono text-caption text-text-2">{c.row.original.key}</span>
          </span>
        ),
        meta: { label: t('cols.pack') },
      }),
      helper.accessor('status', {
        header: t('cols.status'),
        filterFn: 'inSet',
        cell: (c) => {
          const v = c.getValue();
          return (
            <Badge
              tone={v === 'verified' ? 'positive' : v === 'unverified' ? 'warning' : 'negative'}
            >
              {t(`status.${v}`)}
            </Badge>
          );
        },
        meta: {
          label: t('cols.status'),
          filter: {
            options: (['verified', 'unverified', 'no_rule'] as const).map((s) => ({
              value: s,
              label: t(`status.${s}`),
            })),
          },
          exportValue: (r) => t(`status.${(r as PackItem).status}`),
        },
      }),
      helper.accessor((r) => r.current?.effectiveFrom ?? '', {
        id: 'inForce',
        header: t('cols.inForce'),
        cell: (c) =>
          c.getValue() ? (
            <span className="num">{t('since', { date: formatDate(c.getValue()) })}</span>
          ) : (
            <span className="text-text-2">{t('noneInForce')}</span>
          ),
        meta: { label: t('cols.inForce') },
      }),
      helper.accessor('unverified', {
        header: t('cols.unverified'),
        cell: (c) => <span className="num">{c.getValue()}</span>,
        meta: { label: t('cols.unverified'), align: 'right' },
      }),
      helper.accessor('versionCount', {
        header: t('cols.versions'),
        cell: (c) => (
          <span className="num">
            {c.getValue()}
            {c.row.original.draftCount > 0 && (
              <span className="text-text-2">
                {' '}
                · {t('draftsCount', { count: c.row.original.draftCount })}
              </span>
            )}
          </span>
        ),
        meta: { label: t('cols.versions'), align: 'right' },
      }),
    ],
    [t],
  );

  if (packs.isError && packs.error.data?.code === 'FORBIDDEN') return <NoAccess />;

  const totalUnverified = rows.reduce((n, r) => n + r.unverified, 0);
  const blocking = rows.filter((r) => r.status === 'no_rule').length;
  const place = scope.state ? `${ts(scope.state as never)} (${scope.state})` : t('allIndia');
  const open = (row: PackItem) =>
    router.push(`/staff/settings/rules/${row.key}${scopeQuery(scope)}`);
  const pending = (drafts.data ?? []).filter((d) => d.submission !== 'none').length;

  return (
    <CollectionPage
      header={{
        title: t('title'),
        subtitle: t('subtitle'),
        actions: (
          <>
            <Button asChild leading={<ListChecks />}>
              <Link href="/staff/settings/rules/changes">
                {t('changes')}
                {pending > 0 ? ` (${pending})` : ''}
              </Link>
            </Button>
            {can('rules.version.manage') && (
              <Button asChild leading={<FileUp />}>
                <Link href="/staff/settings/rules/import">{t('importFile')}</Link>
              </Button>
            )}
            <Button
              leading={<Download />}
              loading={exportAll.isPending}
              onClick={() => exportAll.mutate({})}
            >
              {t('exportFile')}
            </Button>
          </>
        ),
      }}
      above={
        <div className="flex flex-col gap-4">
          <ScopeBar scope={scope} onChange={change} />
          {packs.isError && (
            <LoadError query={packs} title={t('loadFailed')}>
              {errorText(packs.error)}
            </LoadError>
          )}
          {packs.data && totalUnverified > 0 && (
            <Banner tone="warning" title={t('unverifiedTitle', { count: totalUnverified, place })}>
              {blocking > 0 ? t('unverifiedBodyBlocking', { blocking }) : t('unverifiedBody')}
            </Banner>
          )}
          {packs.data && totalUnverified === 0 && blocking === 0 && rows.length > 0 && (
            <Banner tone="positive" title={t('allVerified', { place })} />
          )}
        </div>
      }
      table={
        packs.isLoadingError ? null : !packs.isLoading && rows.length === 0 && !packs.isError ? (
          <FirstRun illustration="inbox" title={t('emptyTitle')} description={t('emptyBody')} />
        ) : (
          <DataTable
            label={t('title')}
            data={rows}
            columns={columns}
            getRowId={(r) => r.key}
            loading={packs.isLoading}
            searchPlaceholder={t('search')}
            exportFileName="rule-packs"
            selectable={false}
            onRowOpen={open}
            renderMobileRow={(r) => (
              <span className="flex items-center gap-3">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body font-medium">{r.label}</span>
                  <span className="block truncate text-callout text-text-2">
                    {r.current
                      ? t('since', { date: formatDate(r.current.effectiveFrom) })
                      : t('noneInForce')}
                    {' · '}
                    {t('unverifiedShort', { count: r.unverified })}
                  </span>
                </span>
                <Badge
                  tone={
                    r.status === 'verified'
                      ? 'positive'
                      : r.status === 'unverified'
                        ? 'warning'
                        : 'negative'
                  }
                >
                  {t(`status.${r.status}`)}
                </Badge>
              </span>
            )}
          />
        )
      }
    />
  );
}
