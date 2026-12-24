'use client';

import { StatTile, TileGrid, formatMoney } from '@solarhr/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { AnalyticsFrame } from './frame';
import {
  ANALYTICS_PATH,
  MEASURES,
  countUp,
  useAnalyticsFilter,
  useFormats,
  type HiringReport,
  type Measure,
} from './hooks';

/** Hiring → Analytics: the five measures, each a door to its breakdown and the rows behind it. */
export function AnalyticsOverview() {
  const t = useTranslations('analytics');
  const { filter, change, href } = useAnalyticsFilter();
  return (
    <AnalyticsFrame title={t('title')} filter={filter} onChange={change} how={MEASURES}>
      {(report) => (
        <Tiles report={report} href={(measure) => href(`${ANALYTICS_PATH}/${measure}`)} />
      )}
    </AnalyticsFrame>
  );
}

function Tiles({ report, href }: { report: HiringReport; href: (measure: Measure) => string }) {
  const t = useTranslations('analytics');
  const f = useFormats();
  const fill = report.timeToFill;
  const { acceptance, cost, toHire } = report;
  const decided =
    acceptance.accepted.length + acceptance.declined.length + acceptance.lapsed.length;
  const received = report.sources.reduce((n, s) => n + s.applications.length, 0);
  const tile = (
    measure: Measure,
    value: number | bigint | null,
    format: (value: number | bigint) => string,
    hint: string,
  ) => (
    <StatTile
      key={measure}
      label={t(`measures.${measure}`)}
      value={value ?? 0}
      // A figure with nothing to count says so rather than showing a zero.
      format={value === null ? () => t('none') : format}
      hint={hint}
      href={href(measure)}
      linkComponent={Link}
    />
  );
  const days = countUp(fill.medianDays, 10, f.days);
  const hired = countUp(toHire.rate, 1000, f.percent);
  const accepted = countUp(acceptance.rate, 1000, f.percent);
  return (
    <TileGrid>
      {tile(
        'time-to-fill',
        fill.medianDays === null ? null : days.value,
        days.format,
        `${t('overview.filled', { count: fill.rows.length })} · ${t('overview.join', {
          days: f.days(report.timeToJoin.medianDays),
        })}`,
      )}
      {tile(
        'conversion',
        toHire.rate === null ? null : hired.value,
        hired.format,
        t('overview.hired', { hired: toHire.hired.length, received: toHire.received.length }),
      )}
      {tile(
        'sources',
        received,
        (v) => String(Math.round(Number(v))),
        t('overview.sources', {
          count: report.sources.filter((s) => s.applications.length > 0).length,
        }),
      )}
      {tile(
        'acceptance',
        acceptance.rate === null ? null : accepted.value,
        accepted.format,
        t('overview.accepted', { accepted: acceptance.accepted.length, decided }),
      )}
      {tile(
        'cost',
        cost.perHirePaise === null ? null : BigInt(cost.perHirePaise),
        (v) => formatMoney(BigInt(v)),
        t('overview.cost', { total: f.money(cost.totalPaise), count: cost.rows.length }),
      )}
    </TileGrid>
  );
}
