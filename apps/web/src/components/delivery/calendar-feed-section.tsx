'use client';

import {
  Banner,
  Button,
  Card,
  ConfirmDialog,
  Field,
  Input,
  SectionHeader,
  Skeleton,
  toast,
} from '@solarhr/ui';
import { useFormatter, useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';

/** A person's own calendar subscription: on, off, and a new address. */
export function CalendarFeedSection() {
  const t = useTranslations('delivery.feed');
  const format = useFormatter();
  const utils = trpc.useUtils();
  const status = trpc.calendarFeed.status.useQuery(undefined, { retry: false });
  const newAddress = trpc.calendarFeed.newAddress.useMutation();
  const turnOff = trpc.calendarFeed.turnOff.useMutation();
  const [url, setUrl] = useState<string | null>(null);
  const [asking, setAsking] = useState<'renew' | 'off' | null>(null);

  const failed = (error: { message: string }) =>
    toast({
      title: error.message === 'errors.calendar.notOffered' ? t('notOffered') : t('failed'),
      tone: 'negative',
    });
  const make = () =>
    newAddress.mutate(undefined, {
      onSuccess: (made) => {
        setUrl(made.url);
        setAsking(null);
        void utils.calendarFeed.status.invalidate();
      },
      onError: failed,
    });
  const stop = () =>
    turnOff.mutate(undefined, {
      onSuccess: () => {
        setUrl(null);
        setAsking(null);
        toast({ title: t('turnedOff'), tone: 'positive' });
        void utils.calendarFeed.status.invalidate();
      },
      onError: failed,
    });
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url!);
      toast({ title: t('copied'), tone: 'positive' });
    } catch {
      toast({ title: t('copyFailed'), tone: 'negative' });
    }
  };
  const since = status.data?.issuedAt;
  // A company that does not offer calendar addresses has no section here at all. Nothing is shown
  // until the answer is in, so it never appears and then goes.
  const notOffered = status.error?.message === 'errors.calendar.notOffered';
  if (status.isLoading || notOffered) return null;

  return (
    <section aria-labelledby="calendar-feed-heading" className="mb-10">
      <SectionHeader
        title={<span id="calendar-feed-heading">{t('title')}</span>}
        description={t('body')}
      />
      {status.isError ? (
        <LoadError query={{ refetch: status.refetch }} title={t('loadFailed')} />
      ) : !status.data ? (
        <Skeleton className="h-24" />
      ) : (
        <Card className="flex flex-col gap-4">
          <p className="text-body" data-testid="calendar-feed-state">
            {since
              ? t('on', { date: format.dateTime(new Date(since), { dateStyle: 'medium' }) })
              : t('off')}
          </p>
          {status.data.ended && (
            <Banner
              tone="warning"
              title={t(`ended.${status.data.ended.by}`, {
                date: format.dateTime(new Date(status.data.ended.at), { dateStyle: 'medium' }),
              })}
            />
          )}
          <Banner tone="warning" title={t('warning')} />
          {url && (
            <div className="flex flex-col gap-2">
              <Field label={t('address')} hint={t('onceOnly')}>
                <Input readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
              </Field>
              <div>
                <Button variant="secondary" onClick={() => void copy()}>
                  {t('copy')}
                </Button>
              </div>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            {since ? (
              <>
                <Button variant="secondary" onClick={() => setAsking('renew')}>
                  {t('renew')}
                </Button>
                <Button variant="destructive-quiet" onClick={() => setAsking('off')}>
                  {t('turnOff')}
                </Button>
              </>
            ) : (
              <Button variant="primary" onClick={make} loading={newAddress.isPending}>
                {status.data.ended ? t('turnOnAgain') : t('turnOn')}
              </Button>
            )}
          </div>
        </Card>
      )}
      <ConfirmDialog
        open={asking !== null}
        onOpenChange={(open) => !open && setAsking(null)}
        title={asking === 'off' ? t('offTitle') : t('renewTitle')}
        description={asking === 'off' ? t('offBody') : t('renewBody')}
        confirmLabel={asking === 'off' ? t('turnOff') : t('renew')}
        cancelLabel={t('cancel')}
        destructive={asking === 'off'}
        confirmLoading={newAddress.isPending || turnOff.isPending}
        onConfirm={asking === 'off' ? stop : make}
      />
    </section>
  );
}
