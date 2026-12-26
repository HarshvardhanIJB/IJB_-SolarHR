'use client';

import {
  Badge,
  Button,
  Card,
  CollectionPage,
  DataTable,
  EmptyState,
  Select,
  SegmentedControl,
  createDataTableColumns,
  toast,
} from '@solarhr/ui';
import { TRPCClientError } from '@trpc/client';
import { Check, Download } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { roleDisplayName } from '@solarhr/module-demo/labels';
import { useDemoErrorText } from './suggest-button';
import { LoadError } from '../load-error';

interface Row {
  id: string;
  pagePath: string;
  roleKey: string;
  text: string;
  createdAt: string;
  notedAt: string | null;
}

const helper = createDataTableColumns<Row>();
const ALL = '__all__';
type Status = 'all' | 'new' | 'noted';

/** Admins: the suggestions reviewers left on the demo site, newest first, with page filter and export. */
export function SuggestionsPage() {
  const t = useTranslations('demo.suggestions');
  const tr = useTranslations('demo.suggestions.roles');
  const errorText = useDemoErrorText();
  const [pagePath, setPagePath] = useState(ALL);
  const [status, setStatus] = useState<Status>('all');
  const utils = trpc.useUtils();
  const input = {
    ...(pagePath !== ALL ? { pagePath } : {}),
    ...(status !== 'all' ? { status } : {}),
  };
  const list = trpc.demo.suggestions.list.useQuery(input, { retry: false });
  const pages = trpc.demo.suggestions.pages.useQuery(undefined, { retry: false });
  const noted = trpc.demo.suggestions.markNoted.useMutation();
  const rows = useMemo(() => list.data ?? [], [list.data]);
  const denied = list.error instanceof TRPCClientError && list.error.data?.code === 'FORBIDDEN';

  const roleLabel = (key: string) =>
    tr.has(key as never) ? tr(key as never) : roleDisplayName(key);
  const when = (iso: string) =>
    new Intl.DateTimeFormat('en-IN', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'Asia/Kolkata',
    }).format(new Date(iso));

  const markNoted = async (row: Row) => {
    try {
      await noted.mutateAsync({ id: row.id });
      await utils.demo.suggestions.invalidate();
    } catch (error) {
      toast({ tone: 'negative', title: errorText(error) });
    }
  };

  const columns = useMemo(
    () => [
      helper.accessor('createdAt', {
        header: t('columns.when'),
        cell: (c) => when(c.getValue()),
        meta: { label: t('columns.when'), exportValue: (r) => (r as Row).createdAt },
      }),
      helper.accessor('pagePath', {
        header: t('columns.page'),
        cell: (c) => <span className="break-all">{c.getValue()}</span>,
        meta: { label: t('columns.page') },
      }),
      helper.display({
        id: 'role',
        header: t('columns.role'),
        cell: (c) => roleLabel(c.row.original.roleKey),
        meta: { label: t('columns.role'), exportValue: (r) => roleLabel((r as Row).roleKey) },
      }),
      helper.accessor('text', {
        header: t('columns.text'),
        cell: (c) => <span className="whitespace-pre-wrap">{c.getValue()}</span>,
        meta: { label: t('columns.text') },
      }),
      helper.display({
        id: 'status',
        header: t('columns.status'),
        cell: (c) =>
          c.row.original.notedAt ? (
            <Badge tone="positive">{t('noted')}</Badge>
          ) : (
            <Button
              size="sm"
              leading={<Check />}
              loading={noted.isPending && noted.variables?.id === c.row.original.id}
              onClick={() => void markNoted(c.row.original)}
              data-testid="mark-noted"
            >
              {t('markNoted')}
            </Button>
          ),
        meta: {
          label: t('columns.status'),
          exportValue: (r) => ((r as Row).notedAt ? t('noted') : t('statusNew')),
        },
      }),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, noted.isPending, noted.variables],
  );

  if (denied) {
    return (
      <Card>
        <EmptyState illustration="inbox" title={t('title')} description={errorText(list.error)} />
      </Card>
    );
  }

  const exportHref = `/api/demo/suggestions/export`;
  return (
    <CollectionPage
      header={{
        title: t('title'),
        subtitle: t('subtitle'),
        actions: (
          <Button asChild leading={<Download />} data-testid="export-suggestions">
            <a href={exportHref} download>
              {t('export')}
            </a>
          </Button>
        ),
      }}
      above={
        <div className="flex flex-col gap-4">
          {list.isError && <LoadError query={list} title={errorText(list.error)} />}
          <div className="flex flex-wrap items-center gap-3">
            <Select
              aria-label={t('filterPage')}
              value={pagePath}
              onValueChange={setPagePath}
              options={[
                { value: ALL, label: t('allPages') },
                ...(pages.data ?? []).map((p) => ({
                  value: p.pagePath,
                  label: `${p.pagePath} (${p.count})`,
                })),
              ]}
            />
            <SegmentedControl
              aria-label={t('statusFilter')}
              size="sm"
              value={status}
              onValueChange={(v) => setStatus(v as Status)}
              options={[
                { value: 'all', label: t('statusAll') },
                { value: 'new', label: t('statusNew') },
                { value: 'noted', label: t('noted') },
              ]}
            />
            <span className="text-callout text-text-2">{t('count', { count: rows.length })}</span>
          </div>
        </div>
      }
      table={
        list.isLoadingError ? null : !list.isLoading && rows.length === 0 ? (
          <Card>
            <EmptyState
              illustration="inbox"
              title={pagePath === ALL && status === 'all' ? t('empty') : t('emptyFiltered')}
            />
          </Card>
        ) : (
          <DataTable
            label={t('title')}
            data={rows}
            columns={columns}
            getRowId={(r) => r.id}
            loading={list.isLoading}
            selectable={false}
            mobileActions={(r) =>
              r.notedAt
                ? []
                : [
                    {
                      label: t('markNoted'),
                      icon: <Check aria-hidden="true" />,
                      tone: 'positive',
                      onAction: () => void markNoted(r),
                    },
                  ]
            }
            renderMobileRow={(r) => (
              <span className="flex flex-col gap-1">
                <span>
                  <Badge tone={r.notedAt ? 'positive' : 'neutral'}>
                    {r.notedAt ? t('noted') : t('statusNew')}
                  </Badge>
                </span>
                <span className="whitespace-pre-wrap text-body">{r.text}</span>
                <span className="break-all text-callout text-text-2">
                  {r.pagePath} · {roleLabel(r.roleKey)} · {when(r.createdAt)}
                </span>
              </span>
            )}
          />
        )
      }
    />
  );
}
