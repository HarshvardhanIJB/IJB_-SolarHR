'use client';

import { Badge, Banner, Button, Card, Field, Input, Skeleton, toast } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { ApprovalPanel } from '../org/approval-panel';
import { useErrorText } from './hooks';

/**
 * Settings › Bill photos: whether a bill's photo is read by the model provider (one person asks,
 * a second approves, and both read where the images go), and how long a bill's place is kept.
 */
export function ReaderSettings() {
  const t = useTranslations('expenses.reader');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const settings = trpc.expenses.reader.settings.useQuery(undefined, { retry: false });
  const [days, setDays] = useState<string | null>(null);
  const done = (title: string) => () => {
    toast({ title, tone: 'positive' });
    void utils.expenses.reader.invalidate();
  };
  const onError = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const ask = trpc.expenses.reader.askOn.useMutation({ onSuccess: done(t('asked')), onError });
  const off = trpc.expenses.reader.off.useMutation({ onSuccess: done(t('turnedOff')), onError });
  const keep = trpc.expenses.reader.retention.useMutation({ onSuccess: done(t('saved')), onError });

  if (settings.isLoading) return <Skeleton className="h-40" rounded="card" />;
  if (!settings.data) {
    return (
      <LoadError query={settings} title={errorText(settings.error)}>
        {null}
      </LoadError>
    );
  }
  const data = settings.data;
  const daysValue = days ?? (data.retentionDays === null ? '' : String(data.retentionDays));
  const daysNumber = daysValue.trim() === '' ? null : Number(daysValue);
  const daysValid =
    daysNumber === null || (Number.isInteger(daysNumber) && daysNumber >= 30 && daysNumber <= 3650);
  return (
    <div className="flex flex-col gap-4">
      <Card padding="md" data-testid="reader-switch">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-headline">{t('title')}</h2>
          <Badge tone={data.enabled ? 'positive' : 'neutral'} icon={false}>
            <span data-testid="reader-state">{data.enabled ? t('on') : t('off')}</span>
          </Badge>
        </div>
        <p className="mt-2 text-callout" data-testid="reader-statement">
          {t('statement')}
        </p>
        {data.problem && (
          <div className="mt-3" data-testid="reader-problem">
            <Banner tone="negative" title={t(data.problem)} />
          </div>
        )}
        {data.availability === 'not_configured' && (
          <div className="mt-3">
            <Banner tone="info" title={t('noKey')} />
          </div>
        )}
        {data.pending && (
          <p className="mt-3 text-callout text-text-2">
            {t('pendingBy', { name: data.pending.requestedByName })}
          </p>
        )}
        {data.canManage && !data.pending && (
          <div className="mt-3">
            {data.enabled ? (
              <Button variant="destructive" loading={off.isPending} onClick={() => off.mutate()}>
                {t('turnOff')}
              </Button>
            ) : (
              <Button loading={ask.isPending} onClick={() => ask.mutate()}>
                {t('askOn')}
              </Button>
            )}
          </div>
        )}
        {data.pending?.approvalRequestId && (
          <div className="mt-3">
            <ApprovalPanel
              requestId={data.pending.approvalRequestId}
              onDecided={() => void utils.expenses.reader.invalidate()}
              allowSendBack={false}
            />
          </div>
        )}
      </Card>
      <Card padding="md" data-testid="reader-retention">
        <h2 className="text-headline">{t('retentionTitle')}</h2>
        <p className="mt-2 text-callout text-text-2">{t('retentionText')}</p>
        <form
          className="mt-3 flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (daysValid) keep.mutate({ days: daysNumber });
          }}
        >
          <Field label={t('retentionDays')} hint={t('retentionHint')}>
            <Input
              inputMode="numeric"
              value={daysValue}
              invalid={!daysValid}
              disabled={!data.canManage}
              onChange={(e) => setDays(e.target.value)}
            />
          </Field>
          {data.canManage && (
            <Button type="submit" loading={keep.isPending} disabled={!daysValid}>
              {t('save')}
            </Button>
          )}
        </form>
      </Card>
    </div>
  );
}
