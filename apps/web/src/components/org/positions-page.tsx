'use client';

import {
  Badge,
  Button,
  CollectionPage,
  DataTable,
  DescriptionList,
  FirstRun,
  GradePill,
  Page,
  PageHeader,
  createDataTableColumns,
  formatDate,
  toast,
  useInspector,
  type DataTableView,
} from '@solarhr/ui';
import { Plus, Upload } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useCallback, useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { useCan, useErrorText, useLookups, type PositionRow } from './hooks';
import { NoAccess } from './no-access';
import { OrgSectionNav } from './section-nav';
import { PositionFormSheet } from './position-form';
import { LoadError } from '../load-error';
import { RowLink } from './row-link';

type Occupancy = 'filled' | 'vacant' | 'frozen' | 'planned' | 'closed';

interface Row extends PositionRow {
  occupancy: Occupancy;
  departmentName: string;
  gradeCode: string;
  entityCode: string;
  holderName: string;
  managerTitle: string;
  line: 'confirmed' | 'inferred' | 'none';
}

const helper = createDataTableColumns<Row>();

/** The reporting-manager column is one click away in the column chooser; it is hidden by default to fit. */
const hidden = { managerTitle: false };

const occupancyOf = (p: PositionRow): Occupancy =>
  p.status === 'active' ? (p.filled ? 'filled' : 'vacant') : p.status;

const tone = {
  filled: 'positive',
  // An open seat is an ordinary state of a chart; only a line to confirm needs someone here.
  vacant: 'neutral',
  frozen: 'neutral',
  planned: 'neutral',
  closed: 'neutral',
} as const;

/** Organisation → Positions: every seat, filled or vacant, with saved filters and an inspector. */
export function PositionsPage() {
  const t = useTranslations('org.positions');
  const errorText = useErrorText();
  const { can } = useCan();
  const lookups = useLookups();
  const inspector = useInspector();
  const positions = trpc.org.positions.list.useQuery(undefined, { retry: false });
  const [creating, setCreating] = useState(false);
  const [views, setViews] = useState<DataTableView[]>(() => [
    { id: 'all', name: t('views.all'), state: { columnVisibility: hidden } },
    {
      id: 'vacant',
      name: t('views.vacant'),
      state: { columnFilters: [{ id: 'occupancy', value: ['vacant'] }], columnVisibility: hidden },
    },
    {
      id: 'held',
      name: t('views.held'),
      state: {
        columnFilters: [{ id: 'occupancy', value: ['frozen', 'planned'] }],
        columnVisibility: hidden,
      },
    },
    {
      id: 'lines',
      name: t('views.lines'),
      state: {
        columnFilters: [{ id: 'line', value: ['inferred'] }],
        columnVisibility: { managerTitle: true },
      },
    },
  ]);

  const rows: Row[] = useMemo(() => {
    const byId = new Map((positions.data ?? []).map((p) => [p.positionId, p]));
    return (positions.data ?? []).map((p) => ({
      ...p,
      occupancy: occupancyOf(p),
      departmentName: lookups.department(p.departmentId),
      gradeCode: lookups.grade(p.gradeId),
      entityCode: lookups.entity(p.legalEntityId),
      holderName: p.holder?.fullName ?? '',
      managerTitle: p.reportsToPositionId ? (byId.get(p.reportsToPositionId)?.title ?? '') : '',
      line: p.reportsToPositionId ? (p.reportsToInferred ? 'inferred' : 'confirmed') : 'none',
    }));
  }, [positions.data, lookups]);

  // Stable, unlike the object around it: the columns are not rebuilt on every render.
  const openInspector = inspector.open;
  const openSeat = useCallback(
    (p: Row) =>
      openInspector({
        key: p.positionId,
        title: p.title,
        description: p.code,
        content: <PositionInspector row={p} />,
      }),
    [openInspector],
  );

  const columns = useMemo(
    () => [
      helper.accessor('title', {
        header: t('cols.position'),
        meta: { label: t('cols.position'), primary: true },
        enableHiding: false,
        cell: (c) => (
          <RowLink
            href={`/staff/organisation/positions/${c.row.original.positionId}`}
            onPlainClick={() => openSeat(c.row.original)}
            className="font-medium"
          >
            {c.getValue()}
          </RowLink>
        ),
      }),
      helper.accessor('code', {
        header: t('cols.code'),
        meta: { label: t('cols.code'), export: false },
        cell: (c) => <span className="code text-text-2">{c.getValue()}</span>,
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
        filterFn: 'inSet',
        sortFn: (a, b) =>
          (lookups.grades.find((g) => g.code === a.original.gradeCode)?.rank ?? 99) -
          (lookups.grades.find((g) => g.code === b.original.gradeCode)?.rank ?? 99),
        meta: {
          label: t('cols.grade'),
          width: '96px',
          filter: { options: lookups.grades.map((g) => ({ value: g.code, label: g.label })) },
        },
      }),
      helper.accessor('entityCode', {
        header: t('cols.entity'),
        filterFn: 'inSet',
        cell: (c) => c.getValue() || <span className="text-text-2">—</span>,
        meta: {
          label: t('cols.entity'),
          filter: { options: lookups.entities.map((e) => ({ value: e.code, label: e.code })) },
        },
      }),
      helper.accessor('occupancy', {
        header: t('cols.status'),
        filterFn: 'inSet',
        cell: (c) => <Badge tone={tone[c.getValue()]}>{t(`status.${c.getValue()}`)}</Badge>,
        meta: {
          label: t('cols.status'),
          filter: {
            options: (['filled', 'vacant', 'frozen', 'planned', 'closed'] as const).map((s) => ({
              value: s,
              label: t(`status.${s}`),
            })),
          },
          exportValue: (r) => t(`status.${(r as Row).occupancy}`),
        },
      }),
      helper.accessor('holderName', {
        header: t('cols.holder'),
        cell: (c) =>
          c.getValue() || (
            <span className="text-text-2">
              {c.row.original.filled ? t('hidden') : t('noHolder')}
            </span>
          ),
        meta: { label: t('cols.holder') },
      }),
      helper.accessor('managerTitle', {
        header: t('cols.reportsTo'),
        cell: (c) => c.getValue() || <span className="text-text-2">—</span>,
        meta: { label: t('cols.reportsTo') },
      }),
      helper.accessor('line', {
        header: t('cols.line'),
        filterFn: 'inSet',
        cell: (c) =>
          c.getValue() === 'inferred' ? (
            <Badge tone="warning">
              {t('line.inferredShort')}
              <span className="sr-only">: {t('line.inferred')}</span>
            </Badge>
          ) : (
            <span className="text-text-2">
              {c.getValue() === 'confirmed' ? t('line.confirmed') : '—'}
            </span>
          ),
        meta: {
          label: t('cols.line'),
          filter: {
            options: (['inferred', 'confirmed', 'none'] as const).map((s) => ({
              value: s,
              label: t(`line.${s}`),
            })),
          },
        },
      }),
    ],
    [t, lookups, openSeat],
  );

  if (positions.isError && positions.error.data?.code === 'FORBIDDEN') {
    return (
      <Page>
        <PageHeader title={t('title')} tabs={<OrgSectionNav inHeader />} />
        <NoAccess />
      </Page>
    );
  }
  const empty = !positions.isLoading && rows.length === 0;

  return (
    <>
      <CollectionPage
        header={{
          title: t('title'),
          subtitle: positions.data
            ? t('subtitle', {
                count: rows.length,
                vacant: rows.filter((r) => r.occupancy === 'vacant').length,
              })
            : t('subtitleLoading'),
          tabs: <OrgSectionNav inHeader />,
          actions: (
            <>
              {can('org.import.manage') && (
                <Button asChild leading={<Upload />}>
                  <Link href="/staff/organisation/import">{t('import')}</Link>
                </Button>
              )}
              {can('org.position.manage') && (
                <Button variant="primary" leading={<Plus />} onClick={() => setCreating(true)}>
                  {t('new')}
                </Button>
              )}
            </>
          ),
        }}
        above={
          positions.isError ? (
            <LoadError query={positions} title={t('loadFailed')}>
              {errorText(positions.error)}
            </LoadError>
          ) : undefined
        }
        table={
          positions.isLoadingError ? null : empty ? (
            <FirstRun
              illustration="org"
              title={t('emptyTitle')}
              description={t('emptyBody')}
              action={
                can('org.import.manage') ? (
                  <Button asChild variant="primary" leading={<Upload />}>
                    <Link href="/staff/organisation/import">{t('import')}</Link>
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <DataTable
              label={t('title')}
              data={rows}
              columns={columns}
              getRowId={(r) => r.positionId}
              loading={positions.isLoading}
              views={views}
              onSaveView={(v) => {
                setViews((vs) => [...vs, v]);
                toast({ title: t('viewSaved', { name: v.name }) });
              }}
              searchPlaceholder={t('search')}
              exportFileName="positions"
              selectable={false}
              maxHeight="fill"
              onRowOpen={openSeat}
              renderMobileRow={(p) => (
                <span className="flex items-center gap-3">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body font-medium">{p.title}</span>
                    <span className="block truncate text-callout text-text-2">
                      {p.departmentName} · {p.holderName || t('noHolder')}
                    </span>
                  </span>
                  <GradePill grade={p.gradeCode} />
                </span>
              )}
            />
          )
        }
      />
      <PositionFormSheet open={creating} onOpenChange={setCreating} />
    </>
  );
}

/** Quick facts about a seat, shown in the inspector panel. */
function PositionInspector({ row }: { row: Row }) {
  const t = useTranslations('org.positions');
  const lookups = useLookups();
  const inspector = useInspector();
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-2">
        <GradePill grade={row.gradeCode} />
        <Badge tone={tone[row.occupancy]}>{t(`status.${row.occupancy}`)}</Badge>
        {row.line === 'inferred' && <Badge tone="warning">{t('line.inferred')}</Badge>}
      </div>
      <DescriptionList
        columns={2}
        items={[
          { label: t('cols.department'), value: row.departmentName || '—' },
          {
            label: t('cols.holder'),
            value: row.holderName || (row.filled ? t('hidden') : t('noHolder')),
          },
          { label: t('cols.reportsTo'), value: row.managerTitle || '—' },
          { label: t('cols.entity'), value: lookups.entityName(row.legalEntityId) || '—' },
          { label: t('location'), value: lookups.location(row.locationId) || '—' },
          { label: t('costCentre'), value: lookups.costCentre(row.costCentreId) || '—' },
          {
            label: t('since'),
            value: <span className="num">{formatDate(row.effectiveFrom)}</span>,
          },
        ]}
      />
      <Button asChild variant="primary">
        <Link
          href={`/staff/organisation/positions/${row.positionId}`}
          onClick={() => inspector.close()}
        >
          {t('open')}
        </Link>
      </Button>
    </div>
  );
}
