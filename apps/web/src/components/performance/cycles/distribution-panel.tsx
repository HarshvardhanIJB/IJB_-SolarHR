'use client';

import { labelOf, shares } from '@solarhr/module-performance/client';
import { Card } from '@solarhr/ui';
import { BarChart, seriesColor } from '@solarhr/ui/charts';
import { useTranslations } from 'next-intl';
import type { CalibrationData } from './model';

/**
 * How ratings fall across the group: a bar chart with the scale's own names, each bucket with its
 * count and share (HR opens a bucket to read the names), and for HR the same by department. A group
 * of fewer than five people is not shown to anyone but HR, and the screen says so instead of drawing
 * an empty chart.
 */
export function DistributionPanel({ view }: { view: CalibrationData }) {
  const t = useTranslations('performanceCycles.calibration');
  const { distribution, scale, hr } = view;
  const percent = shares(distribution);
  const nameOf = (rating: number | null) =>
    rating === null ? t('unrated') : (labelOf(scale, rating) ?? String(rating));

  if (distribution.suppressed) {
    return (
      <Card padding="md" data-testid="distribution-suppressed">
        <h2 className="text-headline">{t('distributionTitle')}</h2>
        <p className="mt-2 text-body text-text-2">{t('suppressed')}</p>
      </Card>
    );
  }

  const chartData = distribution.buckets
    .filter((bucket) => bucket.rating !== null || bucket.count > 0)
    .map((bucket) => ({ label: nameOf(bucket.rating), count: bucket.count }));

  return (
    <div className="flex flex-col gap-6" data-testid="distribution">
      <Card padding="md">
        {distribution.rated === 0 ? (
          <>
            <h2 className="text-headline">{t('distributionTitle')}</h2>
            <p className="mt-2 text-body text-text-2" data-testid="distribution-empty">
              {t('nothingRated')}
            </p>
          </>
        ) : (
          <BarChart
            title={t('distributionTitle')}
            description={t('distributionDescription')}
            data={chartData}
            x="label"
            series={[{ key: 'count', label: t('people') }]}
            format={(n) => String(Math.round(n))}
            height={260}
          />
        )}
        <ul
          className="mt-4 flex flex-col divide-y divide-border"
          aria-label={t('bucketsLabel')}
          data-testid="distribution-buckets"
        >
          {distribution.buckets
            .filter((bucket) => bucket.rating !== null || bucket.count > 0)
            .map((bucket) => {
              const line =
                bucket.rating === null
                  ? t('bucketLineUnrated', { label: nameOf(null), count: bucket.count })
                  : t('bucketLine', {
                      label: nameOf(bucket.rating),
                      count: bucket.count,
                      percent: percent.get(bucket.rating) ?? 0,
                    });
              return (
                <li key={bucket.rating ?? 'none'} className="py-2" data-testid="bucket">
                  {hr && bucket.people.length > 0 ? (
                    <details>
                      <summary className="cursor-pointer text-body">{line}</summary>
                      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-callout text-text-2">
                        {bucket.people.map((person) => (
                          <li key={person.personId}>{person.name}</li>
                        ))}
                      </ul>
                    </details>
                  ) : (
                    <span className="text-body">{line}</span>
                  )}
                </li>
              );
            })}
        </ul>
        {!hr && <p className="mt-3 text-callout text-text-2">{t('namesHrOnly')}</p>}
      </Card>

      {hr && view.byDepartment.length > 0 && (
        <Card padding="md" data-testid="by-department">
          <h2 className="text-headline">{t('byDepartment')}</h2>
          <p className="mt-1 text-callout text-text-2">{t('byDepartmentHint')}</p>
          <ul
            className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-caption text-text-2"
            aria-label={t('scaleLegend')}
          >
            {scale.map((step, index) => (
              <li key={step.value} className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="size-2.5 rounded-full"
                  style={{ background: seriesColor(index) }}
                />
                {step.label}
              </li>
            ))}
          </ul>
          <ul className="mt-4 flex flex-col gap-4">
            {view.byDepartment.map((entry) => {
              const group = entry.distribution;
              const counted = group.buckets.filter((b) => b.rating !== null && b.count > 0);
              return (
                <li key={entry.departmentName} data-testid="department-row">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="min-w-0 truncate text-callout font-medium">
                      {entry.departmentName || t('noDepartment')}
                    </span>
                    <span className="num shrink-0 text-callout text-text-2">
                      {t('departmentCount', { count: group.total })}
                    </span>
                  </div>
                  {counted.length === 0 ? (
                    <p className="mt-1 text-caption text-text-2">{t('unrated')}</p>
                  ) : (
                    <>
                      <span
                        className="mt-1 flex h-3 overflow-hidden rounded-full bg-surface-2"
                        aria-hidden="true"
                      >
                        {counted.map((bucket) => (
                          <span
                            key={bucket.rating}
                            style={{
                              width: `${(bucket.count / Math.max(1, group.rated)) * 100}%`,
                              background: seriesColor(
                                scale.findIndex((step) => step.value === bucket.rating),
                              ),
                            }}
                          />
                        ))}
                      </span>
                      <p className="mt-1 text-caption text-text-2">
                        {counted.map((b) => `${nameOf(b.rating)} ${b.count}`).join(' · ')}
                      </p>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        </Card>
      )}
    </div>
  );
}
