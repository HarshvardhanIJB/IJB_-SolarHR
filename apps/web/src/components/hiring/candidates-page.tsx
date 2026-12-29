'use client';

import {
  Badge,
  Banner,
  Button,
  CollectionPage,
  DataTable,
  FirstRun,
  Tag,
  createDataTableColumns,
  formatDate,
  toast,
  type DataTableView,
  Page,
  PageHeader,
} from '@solarhr/ui';
import { Sun } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { NoAccess } from './no-access';
import { ChoiceDialog, MessageDialog, RejectDialog, TagDialog } from './pipeline-dialogs';
import {
  downloadWorkbook,
  kindTone,
  PIPELINE_PATHS,
  usePipelineErrorText,
  type RouterOutputs,
} from './pipeline-hooks';
import { HiringSectionNav } from './section-nav';
import { stageKinds } from '@solarhr/module-recruitment/client';
import { LoadError } from '../load-error';
import { RowLink } from '../org/row-link';

type Row = RouterOutputs['pipeline']['candidates']['list']['items'][number];
const helper = createDataTableColumns<Row>();

/** Hiring → Candidates: everyone who applied, grouped by person, with bulk actions. */
export function CandidatesPage() {
  const t = useTranslations('pipeline.candidates');
  const tk = useTranslations('pipeline.kind');
  const router = useRouter();
  const errorText = usePipelineErrorText();
  const utils = trpc.useUtils();
  const list = trpc.pipeline.candidates.list.useQuery({ limit: 200 }, { retry: false });
  const [views, setViews] = useState<DataTableView[]>(() => [
    { id: 'all', name: t('views.all'), state: {} },
    {
      id: 'duplicates',
      name: t('views.duplicates'),
      state: { columnFilters: [{ id: 'possibleDuplicate', value: ['yes'] }] },
    },
    {
      id: 'interview',
      name: t('views.interview'),
      state: { columnFilters: [{ id: 'stage', value: ['interview'] }] },
    },
  ]);
  const [dialog, setDialog] = useState<{
    kind: 'tag' | 'message' | 'move' | 'reject';
    ids: string[];
  } | null>(null);
  const rows = useMemo(() => list.data?.items ?? [], [list.data]);
  const latest = useMemo(
    () => new Map(rows.map((r) => [r.id, r.applications[0]?.id ?? ''])),
    [rows],
  );
  const applicationIds = (candidateIds: string[]) =>
    candidateIds.map((id) => latest.get(id)).filter((x): x is string => Boolean(x));

  const bulkMove = trpc.pipeline.bulk.move.useMutation();
  const bulkTag = trpc.pipeline.bulk.tag.useMutation();
  const exporter = trpc.pipeline.bulk.export.useMutation({
    onSuccess: (file) => downloadWorkbook(file.fileName, file.base64),
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const done = (message: string, ok = true) => {
    toast({ title: message, tone: ok ? 'positive' : 'warning' });
    setDialog(null);
    void utils.pipeline.invalidate();
  };

  const columns = useMemo(
    () => [
      helper.accessor('fullName', {
        header: t('cols.name'),
        meta: { label: t('cols.name'), primary: true },
        enableHiding: false,
        cell: (c) => (
          <RowLink href={PIPELINE_PATHS.candidate(c.row.original.id)} className="font-medium">
            {c.getValue()}
          </RowLink>
        ),
      }),
      helper.accessor((r) => r.phone ?? '', {
        id: 'phone',
        header: t('cols.phone'),
        cell: (c) => <span className="num text-text-2">{c.getValue() || '—'}</span>,
        meta: { label: t('cols.phone'), export: false },
      }),
      helper.accessor((r) => r.applications[0]?.stageKind ?? 'new', {
        id: 'stage',
        header: t('cols.stage'),
        filterFn: 'inSet',
        cell: (c) => {
          const a = c.row.original.applications[0];
          return a ? <Badge tone={kindTone[a.stageKind]}>{a.stageName}</Badge> : '—';
        },
        meta: {
          label: t('cols.stage'),
          filter: { options: stageKinds.map((k) => ({ value: k, label: tk(k) })) },
          exportValue: (r) => (r as Row).applications[0]?.stageName ?? '',
        },
      }),
      helper.accessor((r) => r.applications[0]?.openingTitle ?? '', {
        id: 'opening',
        header: t('cols.opening'),
        cell: (c) => (
          <span className="block min-w-0 truncate">
            {c.getValue()}
            {c.row.original.applications.length > 1
              ? ` +${c.row.original.applications.length - 1}`
              : ''}
          </span>
        ),
        meta: { label: t('cols.opening') },
      }),
      helper.accessor((r) => r.totalExperienceYears ?? -1, {
        id: 'experience',
        header: t('cols.experience'),
        cell: (c) => (
          <span className="num">
            {c.getValue() < 0 ? '—' : t('years', { years: c.getValue() })}
          </span>
        ),
        meta: { label: t('cols.experience'), width: '120px', align: 'right' },
      }),
      helper.accessor((r) => r.location ?? '', {
        id: 'location',
        header: t('cols.location'),
        meta: { label: t('cols.location') },
      }),
      helper.accessor((r) => (r.solarExperience ? 'yes' : 'no'), {
        id: 'solar',
        header: t('cols.solar'),
        filterFn: 'inSet',
        cell: (c) =>
          c.getValue() === 'yes' ? (
            <Badge tone="positive" icon={<Sun aria-hidden="true" />}>
              {t('solar')}
            </Badge>
          ) : (
            '—'
          ),
        meta: {
          label: t('cols.solar'),
          filter: { options: [{ value: 'yes', label: t('solar') }] },
          width: '120px',
        },
      }),
      helper.accessor((r) => r.tags.map((x) => x.name).join(', '), {
        id: 'tags',
        header: t('cols.tags'),
        cell: (c) => (
          <span className="flex flex-wrap gap-1">
            {c.row.original.tags.map((tag) => (
              <Tag key={tag.id} {...(tag.tint ? { tint: tag.tint as 1 } : {})}>
                {tag.name}
              </Tag>
            ))}
          </span>
        ),
        meta: { label: t('cols.tags') },
      }),
      helper.accessor((r) => (r.possibleDuplicate ? 'yes' : 'no'), {
        id: 'possibleDuplicate',
        header: t('cols.duplicate'),
        filterFn: 'inSet',
        cell: (c) =>
          c.getValue() === 'yes' ? <Badge tone="warning">{t('duplicate')}</Badge> : '—',
        meta: {
          label: t('cols.duplicate'),
          filter: { options: [{ value: 'yes', label: t('duplicate') }] },
          width: '120px',
        },
      }),
      helper.accessor('lastActivityAt', {
        header: t('cols.activity'),
        cell: (c) => <span className="num">{formatDate(c.getValue())}</span>,
        meta: { label: t('cols.activity'), width: '130px', align: 'right' },
      }),
    ],
    [t, tk],
  );

  if (list.isError && ['FORBIDDEN', 'NOT_FOUND'].includes(list.error.data?.code ?? '')) {
    return (
      <Page>
        <PageHeader title={t('title')} tabs={<HiringSectionNav inHeader />} />
        <NoAccess />
      </Page>
    );
  }
  const empty = !list.isLoading && rows.length === 0;
  const duplicates = rows.filter((r) => r.possibleDuplicate).length;

  return (
    <>
      <CollectionPage
        header={{
          title: t('title'),
          subtitle: list.data ? t('subtitle', { count: list.data.total }) : t('subtitleLoading'),
          tabs: <HiringSectionNav inHeader />,
        }}
        above={
          list.isError || duplicates > 0 ? (
            <div className="flex flex-col gap-4">
              {list.isError && (
                <LoadError query={list} title={t('loadFailed')}>
                  {errorText(list.error)}
                </LoadError>
              )}
              {duplicates > 0 && (
                <Banner tone="warning" title={t('duplicatesTitle', { count: duplicates })}>
                  {t('duplicatesBody')}
                </Banner>
              )}
            </div>
          ) : undefined
        }
        table={
          list.isLoadingError ? null : empty ? (
            <FirstRun illustration="inbox" title={t('emptyTitle')} description={t('emptyBody')} />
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
              exportFileName="candidates"
              maxHeight="fill"
              onRowOpen={(r) => router.push(PIPELINE_PATHS.candidate(r.id))}
              bulkActions={(ids, clear) => (
                <>
                  <Button
                    size="sm"
                    onClick={() => setDialog({ kind: 'move', ids: applicationIds(ids) })}
                  >
                    {t('bulk.move')}
                  </Button>
                  <Button
                    size="sm"
                    variant="destructive-quiet"
                    onClick={() => setDialog({ kind: 'reject', ids: applicationIds(ids) })}
                  >
                    {t('bulk.reject')}
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => setDialog({ kind: 'tag', ids: applicationIds(ids) })}
                  >
                    {t('bulk.tag')}
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => setDialog({ kind: 'message', ids: applicationIds(ids) })}
                  >
                    {t('bulk.message')}
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => exporter.mutate({ applicationIds: applicationIds(ids) })}
                  >
                    {t('bulk.export')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={clear}>
                    {t('bulk.clear')}
                  </Button>
                </>
              )}
              renderMobileRow={(r) => (
                <span className="flex items-center gap-3">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body font-medium">{r.fullName}</span>
                    <span className="block truncate text-callout text-text-2">
                      {r.applications[0]?.openingTitle ?? ''}
                    </span>
                  </span>
                  {r.applications[0] && (
                    <Badge tone={kindTone[r.applications[0].stageKind]}>
                      {r.applications[0].stageName}
                    </Badge>
                  )}
                </span>
              )}
            />
          )
        }
      />
      <ChoiceDialog
        open={dialog?.kind === 'move'}
        onOpenChange={(open) => !open && setDialog(null)}
        title={t('moveDialog.title', { count: dialog?.ids.length ?? 0 })}
        description={t('moveDialog.body')}
        label={t('moveDialog.label')}
        confirmLabel={t('moveDialog.confirm')}
        options={stageKinds
          .filter((k) => k !== 'hired' && k !== 'rejected')
          .map((k) => ({ value: k, label: tk(k) }))}
        pending={bulkMove.isPending}
        onConfirm={(kind) =>
          void bulkMove
            .mutateAsync({ applicationIds: dialog?.ids ?? [], toKind: kind as 'screening' })
            .then((res) =>
              done(
                t('bulkDone', { ok: res.filter((r) => r.ok).length, total: res.length }),
                res.every((r) => r.ok),
              ),
            )
            .catch((e: unknown) => toast({ title: errorText(e), tone: 'negative' }))
        }
      />
      <RejectDialog
        open={dialog?.kind === 'reject'}
        onOpenChange={(open) => !open && setDialog(null)}
        count={dialog?.ids.length ?? 0}
        pending={bulkMove.isPending}
        onConfirm={(reasonId, note) =>
          void bulkMove
            .mutateAsync({
              applicationIds: dialog?.ids ?? [],
              toKind: 'rejected',
              reasonId,
              ...(note ? { note } : {}),
            })
            .then((res) =>
              done(
                t('bulkDone', { ok: res.filter((r) => r.ok).length, total: res.length }),
                res.every((r) => r.ok),
              ),
            )
            .catch((e: unknown) => toast({ title: errorText(e), tone: 'negative' }))
        }
      />
      <TagDialog
        open={dialog?.kind === 'tag'}
        onOpenChange={(open) => !open && setDialog(null)}
        pending={bulkTag.isPending}
        onConfirm={(tagIds) =>
          void bulkTag
            .mutateAsync({ applicationIds: dialog?.ids ?? [], add: tagIds })
            .then(() => done(t('tagged')))
            .catch((e: unknown) => toast({ title: errorText(e), tone: 'negative' }))
        }
      />
      <MessageDialog
        open={dialog?.kind === 'message'}
        onOpenChange={(open) => !open && setDialog(null)}
        applicationIds={dialog?.ids ?? []}
      />
    </>
  );
}
