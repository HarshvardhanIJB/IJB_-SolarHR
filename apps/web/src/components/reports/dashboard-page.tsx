'use client';

import { formatDay, formatPaise } from '@solarhr/module-reports/client';
import {
  Card,
  Page,
  PageHeader,
  SegmentedControl,
  Skeleton,
  StatTile,
  TileGrid,
} from '@solarhr/ui';
import { BarChart } from '@solarhr/ui/charts';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { reportHref, useErrorText, type Chart, type Tile } from './hooks';

/** Whole rupees, in lakh once large: for a chart's axis only. */
const rupees = (n: number) =>
  Math.abs(n) >= 100000 ? `₹${Math.round(n / 1000) / 100}L` : `₹${n.toLocaleString('en-IN')}`;

/** One page of numbers for the signed-in person's role; every number opens the list behind it. */
export function DashboardPage() {
  const t = useTranslations('reports.dashboard');
  const errorText = useErrorText();
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const mine = trpc.reports.dashboards.useQuery(undefined, { retry: false });
  const asked = search.get('view');
  const key = mine.data?.find((k) => k === asked) ?? mine.data?.[0];
  const dashboard = trpc.reports.dashboard.useQuery(
    { key: key ?? 'hr' },
    { retry: false, enabled: key !== undefined },
  );
  const data = dashboard.data;
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={data ? t('asOn', { day: formatDay(data.today) }) : undefined}
      />
      <div className="flex flex-col gap-6">
        {mine.isError && <LoadError query={mine} title={errorText(mine.error)} />}
        {mine.data && mine.data.length > 1 && (
          <SegmentedControl
            aria-label={t('which')}
            value={key!}
            onValueChange={(view) => router.replace(`${pathname}?view=${view}`, { scroll: false })}
            options={mine.data.map((k) => ({ value: k, label: t(`views.${k}`) }))}
          />
        )}
        {(mine.isLoading || (key && dashboard.isLoading)) && (
          <Skeleton className="h-64" rounded="card" />
        )}
        {dashboard.isError && <LoadError query={dashboard} title={errorText(dashboard.error)} />}
        {data && (
          <>
            <TileGrid>
              {data.tiles.map((tile) => (
                <div key={tile.id} data-testid={`tile-${tile.id}`}>
                  <NumberTile tile={tile} />
                </div>
              ))}
            </TileGrid>
            {data.charts.length > 0 && (
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {data.charts.map((chart) => (
                  <ChartCard key={chart.id} chart={chart} />
                ))}
              </div>
            )}
            {data.slots
              .filter((slot) => !slot.ready)
              .map((slot) => (
                <p key={slot.id} className="text-callout text-text-2">
                  {t(`slots.${slot.id}` as never)}
                </p>
              ))}
          </>
        )}
      </div>
    </Page>
  );
}

function NumberTile({ tile }: { tile: Tile }) {
  const t = useTranslations('reports.dashboard');
  const none = tile.value === null;
  const value = none ? 0 : tile.type === 'money' ? BigInt(tile.value!) : Number(tile.value);
  return (
    <StatTile
      label={t(`tiles.${tile.id}` as never)}
      value={value}
      format={(n) =>
        none
          ? '—'
          : tile.type === 'money'
            ? formatPaise(BigInt(n))
            : tile.type === 'percent'
              ? `${Number(n).toFixed(1)}%`
              : Math.round(Number(n)).toLocaleString('en-IN')
      }
      {...(tile.notice ? { hint: tile.notice } : {})}
      href={reportHref(tile.report, tile.filters)}
      linkComponent={Link}
      className="h-full"
    />
  );
}

function ChartCard({ chart }: { chart: Chart }) {
  const t = useTranslations('reports.dashboard');
  const title = t(`charts.${chart.id}` as never);
  const data = chart.points.map((point): Record<string, string | number> => ({
    label: point.label,
    ...Object.fromEntries(chart.series.map((name, i) => [name, point.values[i] ?? 0])),
  }));
  return (
    <Card padding="md" data-testid={`chart-${chart.id}`}>
      <BarChart
        title={title}
        data={data}
        x="label"
        series={chart.series.map((key) => ({ key, label: t(`series.${key}` as never) }))}
        format={chart.type === 'money' ? rupees : (n) => n.toLocaleString('en-IN')}
        height={220}
      />
      <p className="mt-2">
        <Link
          href={reportHref(chart.report, chart.filters)}
          className="text-callout text-accent hover:underline"
        >
          {t('openList', { title })}
        </Link>
      </p>
    </Card>
  );
}
