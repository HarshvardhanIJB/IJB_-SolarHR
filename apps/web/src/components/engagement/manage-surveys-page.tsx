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
import { BarChart3, Plus } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useAccess, useErrorText } from './hooks';

const TONES = {
  draft: 'neutral',
  scheduled: 'accent',
  open: 'positive',
  closed: 'neutral',
} as const;

export function ManageSurveysPage() {
  const canRead = useAccess()?.canReadResults ?? false;
  const t = useTranslations('engagement.manage');
  const ts = useTranslations('engagement.surveys');
  const tc = useTranslations('engagement.common');
  const errorText = useErrorText();
  const list = trpc.engagement.surveys.list.useQuery(undefined, { retry: false });
  return (
    <Page width="reading">
      <PageHeader
        title={t('title')}
        actions={
          <>
            {canRead && (
              <Button asChild variant="secondary" leading={<BarChart3 aria-hidden="true" />}>
                <Link href="/staff/surveys/manage/trend">{t('trend')}</Link>
              </Button>
            )}
            <Button asChild variant="primary" leading={<Plus aria-hidden="true" />}>
              <Link href="/staff/surveys/manage/new">{t('new')}</Link>
            </Button>
          </>
        }
      />
      {list.isError && (
        <div className="mb-4">
          <LoadError query={list} title={tc('loadFailed')}>
            {errorText(list.error)}
          </LoadError>
        </div>
      )}
      {!list.data ? (
        list.isLoadingError ? null : (
          <PageSkeleton kind="record" label={tc('loading')} />
        )
      ) : list.data.length === 0 ? (
        <EmptyState illustration="chart" title={t('empty')} description={t('emptyBody')} />
      ) : (
        <ul className="flex flex-col gap-3">
          {list.data.map((s) => (
            <Card as="li" key={s.id} data-testid="survey-row" data-status={s.status}>
              <div className="flex flex-wrap items-center gap-3">
                <div className="min-w-0 flex-1">
                  <h2 className="text-headline">{s.title}</h2>
                  <p className="text-callout text-text-2">
                    {formatDate(s.opensOn, 'en-IN', 'short')} –{' '}
                    {formatDate(s.closesOn, 'en-IN', 'short')}
                    {s.occurrence > 1 && ` · ${t('run', { number: s.occurrence })}`}
                  </p>
                  {s.status !== 'draft' && (
                    <p className="text-callout text-text-2">
                      {s.answered === null
                        ? t('countedNightly')
                        : t('answered', { answered: s.answered, invited: s.invited })}
                    </p>
                  )}
                </div>
                <Badge tone={s.anonymous ? 'accent' : 'warning'} icon={false}>
                  {s.anonymous ? ts('anonymous') : ts('named')}
                </Badge>
                <Badge tone={TONES[s.status as keyof typeof TONES]}>
                  {t(`status.${s.status as keyof typeof TONES}`)}
                </Badge>
                <Button asChild size="sm" variant="secondary">
                  <Link href={`/staff/surveys/manage/${s.id}`}>{t('open')}</Link>
                </Button>
              </div>
            </Card>
          ))}
        </ul>
      )}
    </Page>
  );
}
