'use client';

import { Card, CardHeader, Page, PageHeader, Skeleton } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { NoAccess } from '../hiring/no-access';
import { HiringSectionNav } from '../hiring/section-nav';
import { LoadError } from '../load-error';
import { AnalyticsFilters } from './filters';
import {
  useAnalyticsErrorText,
  useReport,
  type AnalyticsInput,
  type HiringSummary,
  type Measure,
} from './hooks';

/** What every analytics screen shares: the heading, the filters, loading and how it is counted. */
export function AnalyticsFrame({
  title,
  actions,
  filter,
  onChange,
  how,
  children,
}: {
  title: string;
  actions?: ReactNode;
  filter: AnalyticsInput;
  onChange: (next: Record<string, string | undefined>) => void;
  /** The measure explained on this screen; all of them on the overview. */
  how: readonly Measure[];
  children: (report: HiringSummary) => ReactNode;
}) {
  const t = useTranslations('analytics');
  const errorText = useAnalyticsErrorText();
  const query = useReport(filter);
  if (query.isError && query.error.data?.code === 'FORBIDDEN') {
    return (
      <Page>
        <HiringSectionNav />
        <NoAccess />
      </Page>
    );
  }
  return (
    <Page>
      <PageHeader title={title} subtitle={t('subtitle')} actions={actions} />
      <HiringSectionNav />
      <AnalyticsFilters filter={filter} onChange={onChange} />
      {query.isError && <LoadError query={query}>{errorText(query.error)}</LoadError>}
      {query.isLoadingError ? null : !query.data ? (
        <Skeleton className="h-96 w-full" rounded="card" />
      ) : (
        <div className="flex min-w-0 flex-col gap-6" data-testid="hiring-analytics">
          {children(query.data)}
        </div>
      )}
      <Card className="mt-6">
        <CardHeader title={t('howTitle')} />
        <p className="text-callout text-text-2">{t('how.scope')}</p>
        <dl className="mt-3 flex flex-col gap-3">
          {how.map((measure) => (
            <div key={measure}>
              <dt className="text-callout font-medium">{t(`measures.${measure}`)}</dt>
              <dd className="text-callout text-text-2">{t(`how.${measure}`)}</dd>
            </div>
          ))}
        </dl>
      </Card>
    </Page>
  );
}
