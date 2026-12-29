'use client';

import {
  Badge,
  Button,
  CollectionPage,
  DataTable,
  FirstRun,
  GradePill,
  createDataTableColumns,
  formatDate,
  formatMoney,
  toast,
  type DataTableView,
  Page,
  PageHeader,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import {
  requisitionTone,
  SECTION_PATHS,
  useCan,
  useHiringErrorText,
  useLookups,
  type RouterOutputs,
} from './hooks';
import { NoAccess } from './no-access';
import { HiringSectionNav } from './section-nav';
import { LoadError } from '../load-error';
import { RowLink } from '../org/row-link';

type Requisition = RouterOutputs['hiring']['requisitions']['list'][number];

interface Row extends Requisition {
  departmentName: string;
  mine: 'yes' | 'no';
  awaiting: 'yes' | 'no';
  range: string;
}

const helper = createDataTableColumns<Row>();
const STATES = [
  'draft',
  'submitted',
  'approved',
  'on_hold',
  'rejected',
  'cancelled',
  'filled',
  'closed',
] as const;
/** Mine, awaiting and the people columns are views, not columns of their own, so they stay hidden. */
const hidden = { mine: false, awaiting: false, createdByName: false };

const shortRange = (r: Row) =>
  [r.budgetMinPaise, r.budgetMaxPaise]
    .map((paise) => formatMoney(BigInt(paise), { compact: true }))
    .join(' – ');

/** Hiring → Requisitions: every requisition in the viewer's departments, with saved filters. */
export function RequisitionsPage() {
  const t = useTranslations('hiring.requisitions');
  const router = useRouter();
  const errorText = useHiringErrorText();
  const { can } = useCan();
  const lookups = useLookups();
  const me = trpc.me.get.useQuery(undefined, { staleTime: 60_000 });
  const list = trpc.hiring.requisitions.list.useQuery(undefined, { retry: false });
  const [views, setViews] = useState<DataTableView[]>(() => [
    { id: 'all', name: t('views.all'), state: { columnVisibility: hidden } },
    {
      id: 'mine',
      name: t('views.mine'),
      state: { columnFilters: [{ id: 'mine', value: ['yes'] }], columnVisibility: hidden },
    },
    {
      id: 'awaiting',
      name: t('views.awaiting'),
      state: { columnFilters: [{ id: 'awaiting', value: ['yes'] }], columnVisibility: hidden },
    },
    {
      id: 'open',
      name: t('views.open'),
      state: {
        columnFilters: [{ id: 'state', value: ['draft', 'submitted', 'approved', 'on_hold'] }],
        columnVisibility: hidden,
      },
    },
    {
      id: 'closed',
      name: t('views.closed'),
      state: {
        columnFilters: [{ id: 'state', value: ['rejected', 'cancelled', 'filled', 'closed'] }],
        columnVisibility: hidden,
      },
    },
  ]);

  const userId = me.data?.userId;
  const rows: Row[] = useMemo(
    () =>
      (list.data ?? []).map((r) => ({
        ...r,
        departmentName: lookups.department(r.departmentId),
        mine: userId && (r.createdBy === userId || r.hiringManager?.id === userId) ? 'yes' : 'no',
        awaiting: r.awaitingMe ? 'yes' : 'no',
        range: `${formatMoney(BigInt(r.budgetMinPaise))} – ${formatMoney(BigInt(r.budgetMaxPaise))}`,
      })),
    [list.data, lookups, userId],
  );

  const columns = useMemo(
    () => [
      helper.accessor('title', {
        header: t('cols.requisition'),
        meta: { label: t('cols.requisition'), primary: true },
        enableHiding: false,
        cell: (c) => (
          <RowLink
            href={`${SECTION_PATHS.requisitions}/${c.row.original.id}`}
            className="font-medium"
          >
            {c.getValue()}
          </RowLink>
        ),
      }),
      helper.accessor((r) => r.number, {
        id: 'number',
        header: t('cols.number'),
        cell: (c) => <span className="code text-text-2">{c.getValue() || '—'}</span>,
        meta: { label: t('cols.number'), export: false },
      }),
      helper.accessor('departmentName', {
        header: t('cols.department'),
        filterFn: 'inSet',
        meta: {
          label: t('cols.department'),
          filter: { options: lookups.departments.map((d) => ({ value: d.name, label: d.name })) },
        },
      }),
      helper.accessor('gradeCode', {
        header: t('cols.grade'),
        cell: (c) => (c.getValue() ? <GradePill grade={c.getValue()} /> : null),
        meta: { label: t('cols.grade'), width: '96px' },
      }),
      helper.accessor('state', {
        header: t('cols.state'),
        filterFn: 'inSet',
        cell: (c) => (
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <Badge tone={requisitionTone[c.getValue()]}>{t(`states.${c.getValue()}`)}</Badge>
            {c.row.original.seatFlag && <Badge tone="warning">{t('flagged')}</Badge>}
          </span>
        ),
        meta: {
          label: t('cols.state'),
          filter: { options: STATES.map((s) => ({ value: s, label: t(`states.${s}`) })) },
          exportValue: (r) => t(`states.${(r as Row).state}`),
        },
      }),
      helper.accessor('range', {
        header: t('cols.budget'),
        enableSorting: false,
        cell: (c) => <span className="num">{c.getValue()}</span>,
        meta: {
          label: t('cols.budget'),
          align: 'right',
          // The file keeps the short form; the screen shows the amounts in full.
          exportValue: (r) => shortRange(r as Row),
        },
      }),
      helper.accessor('targetJoinDate', {
        header: t('cols.target'),
        cell: (c) => <span className="num">{formatDate(c.getValue())}</span>,
        meta: {
          label: t('cols.target'),
          align: 'right',
          exportValue: (r) => (r as Row).targetJoinDate,
        },
      }),
      helper.accessor('mine', {
        header: t('views.mine'),
        filterFn: 'inSet',
        meta: { label: t('views.mine') },
      }),
      helper.accessor('awaiting', {
        header: t('views.awaiting'),
        filterFn: 'inSet',
        meta: { label: t('views.awaiting') },
      }),
      helper.accessor((r) => r.createdByName ?? '', {
        id: 'createdByName',
        header: t('cols.createdBy'),
        meta: { label: t('cols.createdBy') },
      }),
    ],
    [t, lookups],
  );

  if (list.isError && list.error.data?.code === 'FORBIDDEN') {
    return (
      <Page>
        <PageHeader title={t('title')} tabs={<HiringSectionNav inHeader />} />
        <NoAccess />
      </Page>
    );
  }
  const empty = !list.isLoading && rows.length === 0;
  const awaiting = rows.filter((r) => r.awaitingMe).length;

  return (
    <CollectionPage
      header={{
        title: t('title'),
        subtitle: list.data
          ? t('subtitle', { count: rows.length, awaiting })
          : t('subtitleLoading'),
        tabs: <HiringSectionNav inHeader />,
        actions: can('recruitment.requisition.create') ? (
          <Button asChild variant="primary" leading={<Plus />}>
            <Link href={`${SECTION_PATHS.requisitions}/new`}>{t('new')}</Link>
          </Button>
        ) : undefined,
      }}
      above={
        list.isError ? (
          <LoadError query={list} title={t('loadFailed')}>
            {errorText(list.error)}
          </LoadError>
        ) : undefined
      }
      table={
        list.isLoadingError ? null : empty ? (
          <FirstRun
            illustration="inbox"
            title={t('emptyTitle')}
            description={t('emptyBody')}
            action={
              can('recruitment.requisition.create') ? (
                <Button asChild variant="primary" leading={<Plus />}>
                  <Link href={`${SECTION_PATHS.requisitions}/new`}>{t('new')}</Link>
                </Button>
              ) : undefined
            }
          />
        ) : (
          <DataTable
            label={t('title')}
            data={rows}
            columns={columns}
            getRowId={(r) => r.id}
            loading={list.isLoading}
            views={views}
            onSaveView={(v) => {
              setViews((vs) => [...vs, v]);
              toast({ title: t('viewSaved', { name: v.name }) });
            }}
            searchPlaceholder={t('search')}
            exportFileName="requisitions"
            selectable={false}
            maxHeight="fill"
            onRowOpen={(r) => router.push(`${SECTION_PATHS.requisitions}/${r.id}`)}
            renderMobileRow={(r) => (
              <span className="flex items-center gap-3">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body font-medium">{r.title}</span>
                  <span className="block truncate text-callout text-text-2">
                    {r.number} · {r.departmentName}
                  </span>
                </span>
                <Badge tone={requisitionTone[r.state]}>{t(`states.${r.state}`)}</Badge>
              </span>
            )}
          />
        )
      }
    />
  );
}
