'use client';

import type { BuiltFormat } from '@solarhr/module-reports/client';
import { Badge, Button, Card, Field, Input, Select, Skeleton, toast } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../../trpc/client';
import { LoadError } from '../../load-error';
import { saveLink } from '../../payroll-outputs/hooks';
import { useErrorText } from '../hooks';
import type { ScheduleView } from './types';

type Frequency = 'daily' | 'weekly' | 'monthly';
const WEEK_DAYS = [1, 2, 3, 4, 5, 6, 7] as const;
const MONTH_DAYS = Array.from({ length: 31 }, (_, i) => i + 1);

const when = (iso: string) =>
  new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' }).format(
    new Date(iso),
  );

/**
 * Your own timetables and what they have sent you: for one report, or without one, everything, so
 * that a paused schedule or a file is never out of reach because its report is.
 */
export function SchedulePanel({
  reportId,
  canAdd = false,
}: {
  reportId?: string;
  /** Offer a new schedule for this report. */
  canAdd?: boolean;
}) {
  const t = useTranslations('reports.builder');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const of = reportId ? { reportId } : {};
  const schedules = trpc.reports.schedules.list.useQuery(of, { retry: false });
  const deliveries = trpc.reports.schedules.deliveries.useQuery(of, { retry: false });
  const named = (name: string) => name || t('removedReport');
  const [frequency, setFrequency] = useState<Frequency>('weekly');
  const [at, setAt] = useState('09:00');
  const [weekDay, setWeekDay] = useState(1);
  const [monthDay, setMonthDay] = useState(1);
  const [format, setFormat] = useState<BuiltFormat>('xlsx');

  const changed = () => void utils.reports.schedules.list.invalidate();
  const failed = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const create = trpc.reports.schedules.create.useMutation({
    onSuccess: () => {
      changed();
      toast({ title: t('scheduled'), tone: 'positive' });
    },
    onError: failed,
  });
  const status = trpc.reports.schedules.setStatus.useMutation({
    onSuccess: changed,
    onError: failed,
  });
  const remove = trpc.reports.schedules.remove.useMutation({
    onSuccess: changed,
    onError: failed,
  });
  const download = trpc.reports.schedules.download.useMutation({
    onSuccess: (link) => saveLink(link.url, link.fileName),
    onError: failed,
  });

  const words = (s: ScheduleView) =>
    s.frequency === 'daily'
      ? t('everyDay', { at: s.at })
      : s.frequency === 'weekly'
        ? t('everyWeek', { day: t(`weekDay.${s.weekDay as 1}`), at: s.at })
        : t('everyMonth', { day: s.monthDay ?? 1, at: s.at });

  return (
    <Card padding="md" data-testid="schedule-panel">
      <h2 className="text-headline">{t(reportId ? 'schedule' : 'mySchedules')}</h2>
      <p className="mb-3 text-callout text-text-2">{t('scheduleHint')}</p>
      {reportId && canAdd && (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate({
              reportId: reportId!,
              rule: {
                frequency,
                at,
                format,
                ...(frequency === 'weekly' ? { weekDay } : {}),
                ...(frequency === 'monthly' ? { monthDay } : {}),
              },
            });
          }}
        >
          <Field label={t('frequency')}>
            <Select
              aria-label={t('frequency')}
              className="w-36"
              value={frequency}
              onValueChange={(v) => setFrequency(v as Frequency)}
              options={(['daily', 'weekly', 'monthly'] as const).map((v) => ({
                value: v,
                label: t(`frequencies.${v}`),
              }))}
            />
          </Field>
          {frequency === 'weekly' && (
            <Field label={t('day')}>
              <Select
                aria-label={t('day')}
                className="w-36"
                value={String(weekDay)}
                onValueChange={(v) => setWeekDay(Number(v))}
                options={WEEK_DAYS.map((d) => ({ value: String(d), label: t(`weekDay.${d}`) }))}
              />
            </Field>
          )}
          {frequency === 'monthly' && (
            <Field label={t('dayOfMonth')}>
              <Select
                aria-label={t('dayOfMonth')}
                className="w-28"
                value={String(monthDay)}
                onValueChange={(v) => setMonthDay(Number(v))}
                options={MONTH_DAYS.map((d) => ({ value: String(d), label: String(d) }))}
              />
            </Field>
          )}
          <Field label={t('time')}>
            <Input type="time" required value={at} onChange={(e) => setAt(e.target.value)} />
          </Field>
          <Field label={t('fileType')}>
            <Select
              aria-label={t('fileType')}
              className="w-32"
              value={format}
              onValueChange={(v) => setFormat(v as BuiltFormat)}
              options={[
                { value: 'xlsx', label: t('excel') },
                { value: 'csv', label: t('csv') },
              ]}
            />
          </Field>
          <Button type="submit" loading={create.isPending} data-testid="schedule-add">
            {t('addSchedule')}
          </Button>
        </form>
      )}

      {schedules.isLoading && <Skeleton className="mt-4 h-16" />}
      {schedules.isError && <LoadError query={schedules} title={errorText(schedules.error)} />}
      {schedules.data && schedules.data.length === 0 && (
        <p className="mt-4 text-callout text-text-2">{t('noSchedules')}</p>
      )}
      {schedules.data && schedules.data.length > 0 && (
        <ul className="mt-4 divide-y divide-border" data-testid="schedule-list">
          {schedules.data.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-3 py-2">
              <span className="min-w-0 flex-1">
                {!reportId && (
                  <span className="block text-body font-medium">{named(s.reportName)}</span>
                )}
                <span className="block text-body">{words(s)}</span>
                <span className="block text-callout text-text-2">
                  {s.status === 'active'
                    ? t('nextRun', { when: when(s.nextRunAt!) })
                    : s.pausedReason
                      ? t(`paused.${s.pausedReason}`)
                      : t('pausedByYou')}
                </span>
              </span>
              {s.status === 'paused' && <Badge tone="warning">{t('pausedBadge')}</Badge>}
              <Button
                variant="secondary"
                size="sm"
                loading={status.isPending && status.variables?.id === s.id}
                onClick={() =>
                  status.mutate({ id: s.id, status: s.status === 'active' ? 'paused' : 'active' })
                }
              >
                {t(s.status === 'active' ? 'pause' : 'resume')}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => remove.mutate({ id: s.id })}>
                {t('remove')}
              </Button>
            </li>
          ))}
        </ul>
      )}

      {deliveries.isError && <LoadError query={deliveries} title={errorText(deliveries.error)} />}
      {deliveries.data && deliveries.data.length > 0 && (
        <>
          <h3 className="mt-4 text-headline">{t('delivered')}</h3>
          <ul className="divide-y divide-border" data-testid="delivery-list">
            {deliveries.data.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center gap-3 py-2">
                <span className="min-w-0 flex-1">
                  <span className="block text-body">
                    {reportId ? when(d.ranAt) : `${named(d.reportName)} · ${when(d.ranAt)}`}
                  </span>
                  <span className="block text-callout text-text-2">
                    {d.errorCode
                      ? t(`deliveryError.${d.errorCode}`, { count: d.rows ?? 0 })
                      : d.status === 'expired'
                        ? t('expiredFile')
                        : d.outOfReach
                          ? t('fileOutOfReach')
                          : t(d.truncated ? 'deliveredShort' : 'deliveredRows', {
                              count: d.rows ?? 0,
                            })}
                  </span>
                </span>
                {d.hasFile && (
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={download.isPending && download.variables?.id === d.id}
                    onClick={() => download.mutate({ id: d.id })}
                    data-testid="delivery-download"
                  >
                    {t('download')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}
