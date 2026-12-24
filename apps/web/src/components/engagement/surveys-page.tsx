'use client';

import {
  Badge,
  Button,
  Card,
  EmptyState,
  Page,
  PageHeader,
  PageSkeleton,
  formatDate,
} from '@solarhr/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useErrorText } from './hooks';

/** The surveys that ask me. */
export function SurveysPage() {
  const t = useTranslations('engagement.surveys');
  const tc = useTranslations('engagement.common');
  const errorText = useErrorText();
  const mine = trpc.engagement.surveys.mine.useQuery(undefined, { retry: false });
  return (
    <Page width="reading">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      {mine.isError && (
        <div className="mb-4">
          <LoadError query={mine} title={tc('loadFailed')}>
            {errorText(mine.error)}
          </LoadError>
        </div>
      )}
      {!mine.data ? (
        mine.isLoadingError ? null : (
          <PageSkeleton kind="record" label={tc('loading')} />
        )
      ) : mine.data.length === 0 ? (
        <EmptyState illustration="done" title={t('empty')} description={t('emptyBody')} />
      ) : (
        <ul className="flex flex-col gap-3">
          {mine.data.map((s) => (
            <Card as="li" key={s.id} data-testid="my-survey">
              <div className="flex flex-wrap items-center gap-3">
                <div className="min-w-0 flex-1">
                  <h2 className="text-headline">{s.title}</h2>
                  <p className="text-callout text-text-2">
                    {t('closes', { date: formatDate(s.closesOn, 'en-IN', 'short') })} ·{' '}
                    {t('questions', { count: s.questions })}
                  </p>
                </div>
                <Badge tone={s.anonymous ? 'accent' : 'warning'} icon={false}>
                  {s.anonymous ? t('anonymous') : t('named')}
                </Badge>
                {s.answered ? (
                  <Badge tone="positive">{t('answered')}</Badge>
                ) : (
                  <Button asChild variant="primary" size="sm">
                    <Link href={`/staff/surveys/${s.id}`}>{t('answer')}</Link>
                  </Button>
                )}
              </div>
            </Card>
          ))}
        </ul>
      )}
    </Page>
  );
}
