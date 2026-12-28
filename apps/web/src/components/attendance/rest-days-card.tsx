'use client';

import { Badge, Button, Card, CardHeader, DatePicker, toast } from '@solarhr/ui';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { formatDay, useErrorText } from './hooks';

/**
 * Compensatory rest days: what is owed for weekly offs worked, by when, and what has been given.
 * HR records the day given; it is never paid instead.
 */
export function RestDays({ mayRecord }: { mayRecord: boolean }) {
  const t = useTranslations('attendance.restDays');
  const locale = useLocale();
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const list = trpc.attendance.duty.restDays.useQuery(undefined, { retry: false });
  const [dates, setDates] = useState<Record<string, string | null>>({});
  const done = (title: string) => () => {
    toast({ title, tone: 'positive' });
    void utils.attendance.invalidate();
  };
  const failed = (error: unknown) => toast({ title: errorText(error as never), tone: 'negative' });
  const give = trpc.attendance.duty.giveRestDay.useMutation({
    onSuccess: done(t('saved')),
    onError: failed,
  });
  const cancel = trpc.attendance.duty.cancelRestDay.useMutation({
    onSuccess: done(t('cancelled')),
    onError: failed,
  });
  // A failed refresh is said above what is already loaded, which stays.
  const error = list.isError && <LoadError query={list} title={errorText(list.error)} />;
  const data = list.data;
  if (!data || data.owed.length + data.given.length === 0) return <>{error}</>;
  return (
    <Card className="mt-6">
      {error}
      <CardHeader title={t('title')} subtitle={t('note')} />
      <ul className="flex flex-col divide-y divide-border" data-testid="rest-days-owed">
        {data.owed.map((row) => {
          const key = `${row.personId}|${row.workedOn}`;
          const takenOn = dates[key] ?? null;
          return (
            <li key={key} className="flex flex-wrap items-center gap-2 py-3">
              <span className="min-w-0 flex-1">
                <span className="block text-body">{row.name}</span>
                <span className="block text-callout text-text-2">
                  {t('workedBy', {
                    worked: formatDay(row.workedOn, locale),
                    due: formatDay(row.dueBy, locale),
                  })}
                </span>
              </span>
              <Badge tone={row.overdue ? 'warning' : 'neutral'}>
                {t(row.overdue ? 'overdue' : 'owed')}
              </Badge>
              {mayRecord && (
                <span className="flex flex-wrap items-center gap-2">
                  <DatePicker
                    value={takenOn}
                    onValueChange={(v) => setDates({ ...dates, [key]: v })}
                    aria-label={t('takenOn', { name: row.name })}
                  />
                  <Button
                    disabled={!takenOn}
                    loading={give.isPending}
                    onClick={() =>
                      takenOn &&
                      give.mutate({ personId: row.personId, workedOn: row.workedOn, takenOn })
                    }
                  >
                    {t('give')}
                  </Button>
                </span>
              )}
            </li>
          );
        })}
        {data.given.map((row) => (
          <li key={row.id} className="flex flex-wrap items-center gap-2 py-3">
            <span className="min-w-0 flex-1">
              <span className="block text-body">{row.name}</span>
              <span className="block text-callout text-text-2">
                {t('givenFor', {
                  taken: formatDay(row.takenOn, locale),
                  worked: formatDay(row.workedOn, locale),
                })}
              </span>
            </span>
            <Badge tone="positive">{t('given')}</Badge>
            {mayRecord && (
              <Button loading={cancel.isPending} onClick={() => cancel.mutate({ id: row.id })}>
                {t('takeBack')}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}
