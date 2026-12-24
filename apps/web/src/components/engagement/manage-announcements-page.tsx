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
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useAccess, useErrorText } from './hooks';

/** HR's list with counts; a manager sees what reaches their line, counted over their line. */
export function ManageAnnouncementsPage() {
  const canWrite = useAccess()?.canWriteAnnouncements ?? false;
  const t = useTranslations('engagement.manageAnnouncements');
  const tc = useTranslations('engagement.common');
  const errorText = useErrorText();
  const list = trpc.engagement.announcements.list.useQuery(undefined, { retry: false });
  return (
    <Page width="reading">
      <PageHeader
        title={canWrite ? t('title') : t('lineTitle')}
        actions={
          canWrite && (
            <Button asChild variant="primary" leading={<Plus aria-hidden="true" />}>
              <Link href="/staff/announcements/manage/new">{t('new')}</Link>
            </Button>
          )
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
        <EmptyState
          illustration="documents"
          title={t('empty')}
          {...(canWrite ? { description: t('emptyBody') } : {})}
        />
      ) : (
        <ul className="flex flex-col gap-3">
          {list.data.map((a) => (
            <Card as="li" key={a.id} data-testid="managed-announcement" data-status={a.status}>
              <div className="flex flex-wrap items-center gap-3">
                <div className="min-w-0 flex-1">
                  <Link
                    href={`/staff/announcements/manage/${a.id}`}
                    className="rounded-xs text-headline hover:underline focus-visible:outline-2 focus-visible:outline-accent"
                  >
                    {a.title}
                  </Link>
                  <p className="text-callout text-text-2">
                    {formatDate(a.publishOn, 'en-IN', 'short')}
                    {a.status !== 'draft' &&
                      ` · ${
                        a.mustAcknowledge
                          ? t('ackCounts', { acknowledged: a.acknowledged, audience: a.audience })
                          : t('counts', { read: a.read, audience: a.audience })
                      }`}
                  </p>
                </div>
                <Badge tone={a.status === 'published' ? 'positive' : 'neutral'}>
                  {t(`status.${a.status as 'draft' | 'published' | 'withdrawn'}`)}
                </Badge>
              </div>
            </Card>
          ))}
        </ul>
      )}
    </Page>
  );
}
