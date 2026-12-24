'use client';

import {
  Card,
  CardHeader,
  EmptyState,
  Page,
  PageHeader,
  PageSkeleton,
  formatDate,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useErrorText } from './hooks';

/** eNPS survey by survey, with the departments large enough to be shown. */
export function TrendPage() {
  const t = useTranslations('engagement.trend');
  const tr = useTranslations('engagement.results');
  const tc = useTranslations('engagement.common');
  const errorText = useErrorText();
  const query = trpc.engagement.surveys.trend.useQuery(undefined, { retry: false });
  return (
    <Page width="reading">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        back={{ href: '/staff/surveys/manage', label: tc('back') }}
      />
      {query.isError && (
        <div className="mb-4">
          <LoadError query={query} title={tc('loadFailed')}>
            {errorText(query.error)}
          </LoadError>
        </div>
      )}
      {!query.data ? (
        query.isLoadingError ? null : (
          <PageSkeleton kind="record" label={tc('loading')} />
        )
      ) : query.data.length === 0 ? (
        <EmptyState illustration="chart" title={t('empty')} />
      ) : (
        <ol className="flex flex-col gap-4">
          {query.data.map((point) => (
            <Card as="li" key={point.surveyId} data-testid="trend-point">
              <CardHeader
                title={point.title}
                subtitle={
                  point.total
                    ? `${formatDate(point.closesOn, 'en-IN', 'long')} · ${t('answered', {
                        count: point.answered,
                      })}`
                    : formatDate(point.closesOn, 'en-IN', 'long')
                }
              />
              {point.total ? (
                <>
                  <p className="num text-title-1">{tr('enps', { score: point.total.score })}</p>
                  <p className="text-callout text-text-2">{tr('enpsParts', { ...point.total })}</p>
                </>
              ) : (
                <p className="text-body text-negative-ink">{t('unreadable')}</p>
              )}
              {point.departments.length > 0 && (
                <>
                  <h3 className="mt-3 text-callout font-medium">{t('departments')}</h3>
                  <ul>
                    {point.departments.map((d) => (
                      <li key={d.name} className="flex justify-between gap-3 text-body">
                        <span className="min-w-0 truncate">{d.name}</span>
                        <span className="num">{tr('enps', { score: d.enps.score })}</span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </Card>
          ))}
        </ol>
      )}
    </Page>
  );
}
