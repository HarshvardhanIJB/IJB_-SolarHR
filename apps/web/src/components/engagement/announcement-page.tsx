'use client';

import { Button, Card, Page, PageHeader, PageSkeleton, formatDate, toast } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useEffect, useRef } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useErrorText } from './hooks';

/** One announcement. Opening it records the reading; "I have read this" records the rest. */
export function AnnouncementPage({ announcementId }: { announcementId: string }) {
  const t = useTranslations('engagement.announcement');
  const tl = useTranslations('engagement.announcements');
  const tc = useTranslations('engagement.common');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const open = trpc.engagement.announcements.open.useMutation({
    onSuccess: () => {
      void utils.engagement.announcements.mine.invalidate();
    },
  });
  const acknowledge = trpc.engagement.announcements.acknowledge.useMutation({
    onSuccess: () => {
      toast({ title: t('ackDone'), tone: 'positive' });
      open.mutate({ id: announcementId });
      void utils.engagement.home.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const opened = useRef<string | null>(null);
  const { mutate } = open;
  useEffect(() => {
    if (opened.current === announcementId) return;
    opened.current = announcementId;
    mutate({ id: announcementId });
  }, [announcementId, mutate]);

  const back = { href: '/staff/announcements', label: t('back') };
  const data = open.data;
  if (!data) {
    if (!open.error) return <PageSkeleton kind="record" label={tc('loading')} />;
    return (
      <Page width="reading">
        <PageHeader title={tl('title')} back={back} />
        <LoadError
          query={{ error: open.error, refetch: () => mutate({ id: announcementId }) }}
          title={tc('loadFailed')}
        >
          {errorText(open.error)}
        </LoadError>
      </Page>
    );
  }
  return (
    <Page width="reading">
      <PageHeader
        title={data.title}
        subtitle={t('published', { date: formatDate(data.publishOn, 'en-IN', 'long') })}
        back={back}
      />
      <Card>
        <p className="whitespace-pre-wrap break-words text-body" data-testid="announcement-body">
          {data.body}
        </p>
      </Card>
      {data.mustAcknowledge && (
        <Card className="mt-4 flex flex-wrap items-center justify-between gap-3">
          {data.acknowledgedOn ? (
            <p className="text-body" data-testid="announcement-acknowledged">
              {tl('acknowledged', { date: formatDate(data.acknowledgedOn, 'en-IN', 'long') })}
            </p>
          ) : (
            <>
              <p className="text-body">{t('ackHint')}</p>
              <Button
                variant="primary"
                loading={acknowledge.isPending}
                onClick={() => acknowledge.mutate({ id: announcementId })}
              >
                {t('ack')}
              </Button>
            </>
          )}
        </Card>
      )}
    </Page>
  );
}
