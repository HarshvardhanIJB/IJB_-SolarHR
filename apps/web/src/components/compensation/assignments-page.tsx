'use client';

import {
  Badge,
  Banner,
  CollectionPage,
  createDataTableColumns,
  DataTable,
  FirstRun,
  GradePill,
  Sheet,
  SheetContent,
  formatDate,
} from '@solarhr/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { BandPlaceView } from './band-place';
import { CompensationSectionNav } from './section-nav';
import { NoAccess } from './no-access';
import { PayPanel } from './pay-panel';
import type { AssignmentRow } from './hooks';
import { LoadError } from '../load-error';

const helper = createDataTableColumns<AssignmentRow>();

/** Pay assignments of everyone in scope: who has pay, on which structure, and where in the band (never the amount). */
export function AssignmentsPage() {
  const t = useTranslations('compensation.assignments');
  const list = trpc.compensation.pay.list.useQuery(undefined, { retry: false });
  const [open, setOpen] = useState<AssignmentRow | null>(null);

  const columns = useMemo(
    () => [
      helper.accessor('personName', {
        header: t('cols.person'),
        cell: (c) => (
          <span className="flex items-baseline gap-2">
            <span className="font-medium">{c.getValue()}</span>
            <span className="text-caption text-text-2">
              {[c.row.original.employeeCode, c.row.original.title].filter(Boolean).join(' · ')}
            </span>
          </span>
        ),
        meta: { label: t('cols.person') },
      }),
      helper.accessor('gradeCode', {
        header: t('cols.grade'),
        filterFn: 'inSet',
        cell: (c) => <GradePill grade={c.getValue()} />,
        meta: {
          label: t('cols.grade'),
          filter: {
            options: [...new Set((list.data ?? []).map((r) => r.gradeCode))].map((g) => ({
              value: g,
              label: g,
            })),
          },
        },
      }),
      helper.accessor((r) => (r.current ? 'assigned' : r.pending ? 'pending' : 'none'), {
        id: 'status',
        header: t('cols.status'),
        filterFn: 'inSet',
        cell: (c) => {
          const r = c.row.original;
          return r.current ? (
            <Badge tone="positive">{t('assigned')}</Badge>
          ) : r.pending ? (
            <Badge tone="warning">{t('pending')}</Badge>
          ) : (
            <Badge>{t('none')}</Badge>
          );
        },
        meta: {
          label: t('cols.status'),
          filter: {
            options: (['assigned', 'pending', 'none'] as const).map((s) => ({
              value: s,
              label: t(s),
            })),
          },
        },
      }),
      helper.accessor((r) => r.current?.structureCode ?? '', {
        id: 'structure',
        header: t('cols.structure'),
        cell: (c) => c.getValue() || <span className="text-text-2">—</span>,
        meta: { label: t('cols.structure') },
      }),
      helper.accessor((r) => r.current?.effectiveFrom ?? '', {
        id: 'effective',
        header: t('cols.effective'),
        cell: (c) => (c.getValue() ? <span className="num">{formatDate(c.getValue())}</span> : '—'),
        meta: { label: t('cols.effective'), align: 'right' },
      }),
      helper.accessor((r) => r.current?.place?.fifth ?? 0, {
        id: 'band',
        header: t('cols.band'),
        enableSorting: true,
        cell: (c) =>
          c.row.original.current ? (
            <div className="w-40">
              <BandPlaceView place={c.row.original.current.place} />
            </div>
          ) : (
            <span className="text-text-2">—</span>
          ),
        meta: {
          label: t('cols.band'),
          exportValue: (r) => {
            const p = (r as AssignmentRow).current?.place;
            return p ? (p.fifth ? `${p.state} ${p.fifth}/5` : p.state) : '';
          },
        },
      }),
    ],
    [t, list.data],
  );

  if (list.isError && list.error.data?.code === 'FORBIDDEN') return <NoAccess />;
  const rows = list.data ?? [];
  const failedRefresh = list.isError && !list.isLoadingError;
  const unassigned = rows.filter((r) => !r.current && !r.pending).length;
  return (
    <>
      <CollectionPage
        header={{
          title: t('title'),
          subtitle: t('subtitle'),
          tabs: <CompensationSectionNav inHeader />,
        }}
        above={
          failedRefresh || unassigned > 0 ? (
            <div className="flex flex-col gap-4">
              {/* A refresh that failed leaves the list on screen with the error above it. */}
              {failedRefresh && <LoadError query={list} />}
              {unassigned > 0 && (
                <Banner tone="warning" title={t('unassignedTitle', { count: unassigned })}>
                  {t('unassignedBody')}
                </Banner>
              )}
            </div>
          ) : undefined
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
              getRowId={(r) => r.employmentId}
              loading={list.isLoading}
              searchPlaceholder={t('search')}
              exportFileName="pay-assignments"
              selectable={false}
              onRowOpen={(r) => setOpen(r)}
              renderMobileRow={(r) => (
                <span className="flex items-center gap-3">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body font-medium">{r.personName}</span>
                    <span className="block truncate text-callout text-text-2">
                      {r.current
                        ? `${r.current.structureCode} · ${formatDate(r.current.effectiveFrom)}`
                        : t('none')}
                    </span>
                  </span>
                  <GradePill grade={r.gradeCode} />
                </span>
              )}
            />
          )
        }
      />
      <Sheet open={open !== null} onOpenChange={(o) => !o && setOpen(null)}>
        <SheetContent
          width="lg"
          title={open?.personName ?? ''}
          description={open ? [open.employeeCode, open.title].filter(Boolean).join(' · ') : ''}
          actions={
            open && (
              <Link
                className="text-callout text-accent-ink hover:underline"
                href={`/staff/people/${open.personId}`}
              >
                {t('openRecord')}
              </Link>
            )
          }
        >
          {open && (
            <PayPanel
              key={open.employmentId}
              employmentId={open.employmentId}
              personName={open.personName}
            />
          )}
        </SheetContent>
      </Sheet>
    </>
  );
}
