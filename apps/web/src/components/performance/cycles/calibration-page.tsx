'use client';

import { labelOf } from '@solarhr/module-performance/client';
import {
  Badge,
  Banner,
  Button,
  EmptyState,
  Page,
  PageHeader,
  PageSkeleton,
  Select,
  Skeleton,
  StatTile,
  Tile,
  TileGrid,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { trpc } from '../../../trpc/client';
import { LoadError } from '../../load-error';
import { useErrorText } from '../hooks';
import { AdjustDialog } from './adjust-dialog';
import { DistributionPanel } from './distribution-panel';
import { HistorySheet } from './history-sheet';
import { useCycleAccess, type CalibrationData, type CalibrationRow } from './model';
import { CycleStatusBadge } from './parts';
import { RowsTable, type RowColumn } from './rows-table';

/*
 * TESTIDS: calibration-page, calibration-cycle (the cycle select), calibration-notice, tile-people,
 * tile-rated, tile-changed, tile-waiting, distribution, distribution-suppressed, distribution-empty,
 * bucket, by-department, department-row, calibration-rows (table) / calibration-rows-row (data-id),
 * change-rating, rating-history, adjust-dialog (-reason, -confirm), history-sheet
 */

/**
 * Calibration (a dashboard): how ratings fall across the group and who may change one. HR sees
 * everyone in the cycle and may change a rating with a reason; a manager sees their own line.
 */
export function CalibrationPage() {
  const t = useTranslations('performanceCycles.calibration');
  const errorText = useErrorText();
  const params = useSearchParams();
  const access = useCycleAccess();
  const utils = trpc.useUtils();
  const [picked, setPicked] = useState<string | null>(null);
  const [adjusting, setAdjusting] = useState<CalibrationRow | null>(null);
  const [adjustOpen, setAdjustOpen] = useState(false);
  const [history, setHistory] = useState<CalibrationRow | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);

  // Who can read cycles lists them and chooses; a manager is given the current cycle by the team list.
  const cycles = trpc.performance.cycles.list.useQuery(undefined, {
    enabled: access.ready && access.read,
    retry: false,
  });
  const team = trpc.performance.reviews.team.useQuery(undefined, {
    enabled: access.ready && !access.read && access.reviewRead,
    retry: false,
  });
  const choices = (cycles.data ?? []).filter((cycle) => cycle.status !== 'draft');
  const fallback =
    choices.find((cycle) => cycle.status === 'calibration')?.id ??
    choices[0]?.id ??
    team.data?.cycle?.id;
  const cycleId = picked ?? params.get('cycle') ?? fallback;

  const view = trpc.performance.calibration.view.useQuery(
    { cycleId: cycleId ?? '' },
    {
      enabled: Boolean(cycleId) && access.calibrationRead,
      retry: false,
      refetchOnWindowFocus: false,
    },
  );

  const refetch = () => {
    void utils.performance.calibration.view.invalidate();
    void utils.performance.reviews.get.invalidate();
  };

  const loadingCycle =
    !access.ready || cycles.isLoading || team.isLoading || (Boolean(cycleId) && view.isLoading);
  if (loadingCycle) return <PageSkeleton kind="dashboard" label={t('loading')} />;

  const data = view.data;
  const selector =
    choices.length > 1 ? (
      <div className="w-full sm:w-64" data-testid="calibration-cycle">
        <Select
          aria-label={t('cycle')}
          options={choices.map((cycle) => ({ value: cycle.id, label: cycle.name }))}
          value={cycleId ?? ''}
          onValueChange={setPicked}
        />
      </div>
    ) : undefined;

  return (
    <div data-testid="calibration-page">
      <Page>
        <PageHeader
          title={t('title')}
          subtitle={data ? data.cycle.name : t('subtitle')}
          actions={selector}
          meta={data ? <CycleStatusBadge status={data.cycle.status} /> : undefined}
        />
        {(cycles.isError || team.isError || view.isError) && (
          <div className="mb-4 flex flex-col gap-3">
            {cycles.isError && <LoadError query={cycles} title={errorText(cycles.error)} />}
            {team.isError && <LoadError query={team} title={errorText(team.error)} />}
            {view.isError && <LoadError query={view} title={errorText(view.error)} />}
          </div>
        )}
        {!access.calibrationRead ? (
          <Banner tone="info" title={t('noRight')} />
        ) : !cycleId ? (
          // "No cycle" only after the lists answered: a failed load says so above instead.
          cycles.isLoadingError || team.isLoadingError ? null : (
            <EmptyState illustration="chart" title={t('noCycle')} description={t('noCycleText')} />
          )
        ) : view.isLoadingError ? null : data ? (
          <Body
            data={data}
            canRecord={access.read}
            onAdjust={(row) => {
              setAdjusting(row);
              setAdjustOpen(true);
            }}
            onHistory={(row) => {
              setHistory(row);
              setHistoryOpen(true);
            }}
          />
        ) : (
          <Skeleton className="h-48" rounded="card" />
        )}
      </Page>
      <AdjustDialog
        row={adjusting}
        scale={data?.scale ?? []}
        open={adjustOpen}
        onOpenChange={setAdjustOpen}
        onDone={refetch}
      />
      <HistorySheet
        row={history}
        scale={data?.scale ?? []}
        open={historyOpen}
        onOpenChange={setHistoryOpen}
      />
    </div>
  );
}

function Body({
  data,
  canRecord,
  onAdjust,
  onHistory,
}: {
  data: CalibrationData;
  canRecord: boolean;
  onAdjust: (row: CalibrationRow) => void;
  onHistory: (row: CalibrationRow) => void;
}) {
  const t = useTranslations('performanceCycles.calibration');
  const { rows, scale, cycle } = data;
  const rated = rows.filter((row) => row.rating !== null).length;
  const changed = rows.filter(
    (row) => row.calibratedRating !== null && row.calibratedRating !== row.managerRating,
  ).length;
  const waiting = rows.filter((row) => row.managerRating === null).length;
  const ratingText = (value: number | null) =>
    value === null ? '—' : (labelOf(scale, value) ?? String(value));

  const notice =
    cycle.status === 'open'
      ? t('notStarted')
      : cycle.status === 'released' || cycle.status === 'closed'
        ? t('released')
        : null;

  const person = (row: CalibrationRow) => (
    <span className="flex min-w-0 flex-col">
      <span className="text-callout font-medium">{row.name}</span>
      <span className="text-caption text-text-2">
        {[row.departmentName, row.gradeLabel].filter(Boolean).join(' · ')}
      </span>
    </span>
  );
  const calibrated = (row: CalibrationRow) =>
    row.calibratedRating !== null && row.calibratedRating !== row.managerRating ? (
      <Badge tone="warning" icon={false}>
        {ratingText(row.calibratedRating)}
      </Badge>
    ) : (
      <span>—</span>
    );
  const buttons = (row: CalibrationRow) => (
    <div className="flex flex-wrap gap-2">
      {row.canAdjust && (
        <Button size="sm" onClick={() => onAdjust(row)} data-testid="change-rating">
          {t('changeRating')}
        </Button>
      )}
      {row.changes > 0 && (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => onHistory(row)}
          data-testid="rating-history"
        >
          {t('history')}
        </Button>
      )}
    </div>
  );

  const columns: RowColumn<CalibrationRow>[] = [
    { id: 'person', header: t('colPerson'), cell: person },
    { id: 'manager', header: t('colManager'), cell: (row) => row.managerName ?? '—' },
    { id: 'self', header: t('colSelf'), cell: (row) => ratingText(row.selfRating) },
    {
      id: 'managerRating',
      header: t('colManagerRating'),
      cell: (row) => ratingText(row.managerRating),
    },
    { id: 'calibrated', header: t('colCalibrated'), cell: calibrated },
    {
      id: 'final',
      header: t('colFinal'),
      cell: (row) => (
        <span className="font-medium" data-testid="final-rating">
          {row.ratingLabel ?? '—'}
        </span>
      ),
    },
    { id: 'changes', header: t('colChanges'), align: 'right', cell: (row) => row.changes },
    { id: 'actions', header: t('colActions'), cell: buttons },
  ];

  return (
    <div className="flex flex-col gap-6">
      {notice && (
        <div data-testid="calibration-notice">
          <Banner tone="info" title={notice} />
        </div>
      )}
      {!data.hr && (
        <div data-testid="calibration-own-line">
          <Banner tone="info" title={t('ownLine')} />
        </div>
      )}

      <TileGrid>
        <Tile>
          <div data-testid="tile-people">
            <StatTile label={t('tilePeople')} value={rows.length} />
          </div>
        </Tile>
        <Tile>
          <div data-testid="tile-rated">
            <StatTile
              label={t('tileRated')}
              value={rated}
              hint={t('ofPeople', { count: rows.length })}
            />
          </div>
        </Tile>
        <Tile>
          <div data-testid="tile-changed">
            <StatTile label={t('tileChanged')} value={changed} />
          </div>
        </Tile>
        <Tile>
          <div data-testid="tile-waiting">
            <StatTile label={t('tileWaiting')} value={waiting} />
          </div>
        </Tile>
      </TileGrid>

      <DistributionPanel view={data} />

      <section className="flex flex-col gap-3" aria-labelledby="calibration-table-title">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="calibration-table-title" className="text-headline">
            {t('tableTitle')}
          </h2>
          {canRecord && (
            <Button asChild size="sm" variant="ghost">
              <Link href={`/staff/performance/cycles/${cycle.id}`}>{t('openRecord')}</Link>
            </Button>
          )}
        </div>
        <RowsTable<CalibrationRow>
          rows={rows}
          columns={columns}
          getRowId={(row) => row.reviewId}
          label={t('tableLabel')}
          text={(row) =>
            `${row.name} ${row.departmentName ?? ''} ${row.gradeLabel ?? ''} ${row.managerName ?? ''}`
          }
          searchPlaceholder={t('searchPlaceholder')}
          emptyTitle={t('noRows')}
          testId="calibration-rows"
          card={(row) => (
            <div className="flex flex-col gap-3">
              {person(row)}
              <dl className="grid grid-cols-2 gap-2 text-callout">
                <div>
                  <dt className="text-text-2">{t('colManager')}</dt>
                  <dd>{row.managerName ?? '—'}</dd>
                </div>
                <div>
                  <dt className="text-text-2">{t('colSelf')}</dt>
                  <dd>{ratingText(row.selfRating)}</dd>
                </div>
                <div>
                  <dt className="text-text-2">{t('colManagerRating')}</dt>
                  <dd>{ratingText(row.managerRating)}</dd>
                </div>
                <div>
                  <dt className="text-text-2">{t('colCalibrated')}</dt>
                  <dd>{calibrated(row)}</dd>
                </div>
                <div>
                  <dt className="text-text-2">{t('colFinal')}</dt>
                  <dd className="font-medium">{row.ratingLabel ?? '—'}</dd>
                </div>
                <div>
                  <dt className="text-text-2">{t('colChanges')}</dt>
                  <dd className="num">{row.changes}</dd>
                </div>
              </dl>
              {buttons(row)}
            </div>
          )}
        />
      </section>
    </div>
  );
}
