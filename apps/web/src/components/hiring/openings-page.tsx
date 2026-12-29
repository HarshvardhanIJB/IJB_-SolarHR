'use client';

import {
  Badge,
  Button,
  CollectionPage,
  Combobox,
  DataTable,
  Dialog,
  DialogContent,
  Field,
  FirstRun,
  createDataTableColumns,
  formatDate,
  toast,
  type DataTableView,
  Page,
  PageHeader,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import {
  openingTone,
  SECTION_PATHS,
  useCan,
  useHiringErrorText,
  type RouterOutputs,
} from './hooks';
import { NoAccess } from './no-access';
import { HiringSectionNav } from './section-nav';
import { LoadError } from '../load-error';
import { RowLink } from '../org/row-link';

type Opening = RouterOutputs['hiring']['openings']['list'][number];
const helper = createDataTableColumns<Opening>();
const STATUSES = ['draft', 'published', 'unpublished', 'closed'] as const;

/** Hiring → Openings: what candidates see, per approved requisition. */
export function OpeningsPage() {
  const t = useTranslations('hiring.openings');
  const router = useRouter();
  const errorText = useHiringErrorText();
  const { can } = useCan();
  const list = trpc.hiring.openings.list.useQuery(undefined, { retry: false });
  const [creating, setCreating] = useState(false);
  const [views, setViews] = useState<DataTableView[]>(() => [
    { id: 'all', name: t('views.all'), state: {} },
    {
      id: 'live',
      name: t('views.live'),
      state: { columnFilters: [{ id: 'status', value: ['published'] }] },
    },
    {
      id: 'draft',
      name: t('views.draft'),
      state: { columnFilters: [{ id: 'status', value: ['draft', 'unpublished'] }] },
    },
    {
      id: 'closed',
      name: t('views.closed'),
      state: { columnFilters: [{ id: 'status', value: ['closed'] }] },
    },
  ]);

  const columns = useMemo(
    () => [
      helper.accessor('publicTitle', {
        header: t('cols.opening'),
        meta: { label: t('cols.opening'), primary: true },
        enableHiding: false,
        cell: (c) => (
          <RowLink href={`${SECTION_PATHS.openings}/${c.row.original.id}`} className="font-medium">
            {c.getValue()}
          </RowLink>
        ),
      }),
      helper.accessor((r) => r.requisitionNumber, {
        id: 'requisition',
        header: t('cols.requisition'),
        cell: (c) => <span className="code text-text-2">{c.getValue() || '—'}</span>,
        meta: { label: t('cols.requisition'), export: false },
      }),
      helper.accessor('departmentName', {
        header: t('cols.department'),
        filterFn: 'inSet',
        meta: { label: t('cols.department') },
      }),
      helper.accessor('status', {
        header: t('cols.status'),
        filterFn: 'inSet',
        cell: (c) => <Badge tone={openingTone[c.getValue()]}>{t(`status.${c.getValue()}`)}</Badge>,
        meta: {
          label: t('cols.status'),
          filter: { options: STATUSES.map((s) => ({ value: s, label: t(`status.${s}`) })) },
          exportValue: (r) => t(`status.${(r as Opening).status}`),
        },
      }),
      helper.accessor('applicationCount', {
        header: t('cols.applications'),
        cell: (c) => <span className="num">{c.getValue()}</span>,
        meta: { label: t('cols.applications'), width: '120px', align: 'right' },
      }),
      helper.accessor((r) => r.publishedAt ?? '', {
        id: 'publishedAt',
        header: t('cols.published'),
        cell: (c) => (c.getValue() ? <span className="num">{formatDate(c.getValue())}</span> : '—'),
        meta: { label: t('cols.published'), align: 'right' },
      }),
      helper.accessor((r) => r.closesOn ?? '', {
        id: 'closesOn',
        header: t('cols.closes'),
        cell: (c) => (c.getValue() ? <span className="num">{formatDate(c.getValue())}</span> : '—'),
        meta: { label: t('cols.closes'), align: 'right' },
      }),
    ],
    [t],
  );

  if (list.isError && list.error.data?.code === 'FORBIDDEN') {
    return (
      <Page>
        <PageHeader title={t('title')} tabs={<HiringSectionNav inHeader />} />
        <NoAccess />
      </Page>
    );
  }
  const rows = list.data ?? [];
  const empty = !list.isLoading && rows.length === 0;
  const live = rows.filter((r) => r.live).length;

  return (
    <>
      <CollectionPage
        header={{
          title: t('title'),
          subtitle: list.data ? t('subtitle', { count: rows.length, live }) : t('subtitleLoading'),
          tabs: <HiringSectionNav inHeader />,
          actions: can('recruitment.opening.manage') ? (
            <Button variant="primary" leading={<Plus />} onClick={() => setCreating(true)}>
              {t('new')}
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
                can('recruitment.opening.manage') ? (
                  <Button variant="primary" leading={<Plus />} onClick={() => setCreating(true)}>
                    {t('new')}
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
              exportFileName="openings"
              selectable={false}
              maxHeight="fill"
              onRowOpen={(r) => router.push(`${SECTION_PATHS.openings}/${r.id}`)}
              renderMobileRow={(r) => (
                <span className="flex items-center gap-3">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body font-medium">{r.publicTitle}</span>
                    <span className="block truncate text-callout text-text-2">
                      {r.departmentName} · {t('applicationsCount', { count: r.applicationCount })}
                    </span>
                  </span>
                  <Badge tone={openingTone[r.status]}>{t(`status.${r.status}`)}</Badge>
                </span>
              )}
            />
          )
        }
      />
      <NewOpeningDialog open={creating} onOpenChange={setCreating} />
    </>
  );
}

/** Starts an opening from an approved requisition that has none yet. */
function NewOpeningDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations('hiring.openings');
  const router = useRouter();
  const errorText = useHiringErrorText();
  const utils = trpc.useUtils();
  const approved = trpc.hiring.requisitions.list.useQuery(
    { states: ['approved'] },
    { enabled: open, retry: false },
  );
  const [requisitionId, setRequisitionId] = useState<string | null>(null);
  const create = trpc.hiring.openings.create.useMutation({
    onSuccess: (opening) => {
      void utils.hiring.invalidate();
      onOpenChange(false);
      router.push(`${SECTION_PATHS.openings}/${opening.id}`);
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const options = (approved.data ?? [])
    .filter((r) => r.can.createOpening)
    .map((r) => ({ value: r.id, label: r.title, hint: r.number }));
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={t('newTitle')}
        description={t('newBody')}
        size="sm"
        footer={
          <>
            <Button onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
            <Button
              variant="primary"
              loading={create.isPending}
              disabled={!requisitionId}
              onClick={() => requisitionId && create.mutate({ requisitionId })}
            >
              {t('create')}
            </Button>
          </>
        }
      >
        <Field label={t('requisition')} required>
          <Combobox
            value={requisitionId}
            onValueChange={setRequisitionId}
            options={options}
            placeholder={t('pick')}
            searchPlaceholder={t('search')}
            emptyText={t('noneApproved')}
            aria-label={t('requisition')}
          />
        </Field>
      </DialogContent>
    </Dialog>
  );
}
