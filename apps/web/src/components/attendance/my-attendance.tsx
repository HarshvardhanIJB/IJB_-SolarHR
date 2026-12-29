'use client';

import {
  Button,
  Calendar,
  EmptyState,
  IconButton,
  Page,
  PageHeader,
  Skeleton,
  StatTile,
  addMonths,
  monthLabel,
  useIsPhone,
  type CalendarEvent,
} from '@solarhr/ui';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { CheckInCard } from './check-in-card';
import { DaySheet } from './day-sheet';
import { STATUS_TINT, monthOf, useAccess, useClock, useErrorText } from './hooks';
import { PunchCard } from './punch-card';
import { AttendanceSectionNav } from './section-nav';

/**
 * "My attendance" (Calendar pattern): the punch action beside the month's statuses, a summary and
 * the day sheet with punches and the explanation. Someone without a linked person gets a plain message.
 */
export function MyAttendance() {
  const t = useTranslations('attendance.me');
  const ts = useTranslations('attendance.day');
  const locale = useLocale();
  const access = useAccess();
  const phone = useIsPhone();
  const clock = useClock();
  const errorText = useErrorText();
  const [picked, setPicked] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const today = clock.today;
  const date = picked ?? today;
  const month = date ? monthOf(date) : null;
  const data = trpc.attendance.me.month.useQuery(
    { month: month ?? '2000-01' },
    { enabled: month !== null, retry: false },
  );
  const status = trpc.attendance.me.status.useQuery(undefined, {
    enabled: access.punch,
    retry: false,
  });

  const events: CalendarEvent[] = useMemo(
    () =>
      (data.data?.records ?? []).map((r) => ({
        id: r.workDate,
        title: (() => {
          const key = r.flags.includes('not_in_yet')
            ? 'not_in_yet'
            : r.flags.includes('in_progress')
              ? 'in_progress'
              : (r.status as 'present');
          // The company's own code and name, once it has saved codes; a day still running keeps its mark.
          const own = key === r.status ? data.data?.codes?.byDate[r.workDate] : undefined;
          if (own) return phone ? own.code : own.name;
          return phone ? ts(`code.${key}`) : ts(`short.${key}`);
        })(),
        start: r.workDate,
        end: r.workDate,
        tint: STATUS_TINT[r.status] ?? 1,
        tentative: r.flags.includes('in_progress'),
      })),
    [data.data, ts, phone],
  );
  const holidays = useMemo(() => {
    const out: Record<string, string> = {};
    for (const r of data.data?.records ?? []) if (r.holidayLabel) out[r.workDate] = r.holidayLabel;
    return out;
  }, [data.data]);

  const counts = data.data?.summary.counts ?? {};
  const present = (counts.present ?? 0) + (counts.work_from_home ?? 0) + (counts.on_duty ?? 0);
  const personId = data.data?.summary.personId ?? status.data?.personId ?? null;
  const noPerson =
    data.isError && /noPerson/.test(String((data.error as { message?: string }).message));

  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        tabs={<AttendanceSectionNav inHeader />}
      />
      {noPerson ? (
        <EmptyState
          illustration="people"
          title={t('noPersonTitle')}
          description={t('noPersonText')}
        />
      ) : (
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,380px)_minmax(0,1fr)]">
          {access.punch && (
            <div className="flex min-w-0 flex-col gap-6">
              <PunchCard />
              <CheckInCard />
            </div>
          )}
          <div className="flex min-w-0 flex-col gap-5">
            {data.isError && <LoadError query={data} title={errorText(data.error)} />}
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              {data.isLoading ? (
                Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-24 w-full" />)
              ) : (
                <>
                  <StatTile label={t('present')} value={present} />
                  <StatTile label={t('halfDays')} value={counts.half_day ?? 0} />
                  <StatTile label={t('absent')} value={counts.absent ?? 0} />
                  <StatTile label={t('lateDays')} value={data.data?.summary.lateDays ?? 0} />
                </>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="mr-2 text-title-2" aria-live="polite">
                {date ? monthLabel(date, locale) : ''}
              </h2>
              <IconButton
                size="sm"
                label={t('previousMonth')}
                icon={<ChevronLeft />}
                onClick={() => date && setPicked(addMonths(date, -1))}
              />
              <Button size="sm" onClick={() => today && setPicked(today)}>
                {t('today')}
              </Button>
              <IconButton
                size="sm"
                label={t('nextMonth')}
                icon={<ChevronRight />}
                onClick={() => date && setPicked(addMonths(date, 1))}
              />
            </div>
            {date ? (
              <Calendar
                view="month"
                date={date}
                label={monthLabel(date, locale)}
                {...(today ? { today } : {})}
                events={events}
                holidays={holidays}
                onEventOpen={(event) => setOpen(event.start)}
                onCreate={(selection) => setOpen(selection.from)}
              />
            ) : (
              <Skeleton className="h-96 w-full" />
            )}
            {phone && data.data?.codes && (
              <dl
                className="flex flex-wrap gap-x-4 gap-y-1 text-caption text-text-2"
                aria-label={t('legend')}
              >
                {data.data.codes.legend.map((entry) => (
                  <div key={entry.code} className="flex gap-1">
                    <dt className="font-medium text-text">{entry.code}</dt>
                    <dd>{entry.name}</dd>
                  </div>
                ))}
              </dl>
            )}
            {phone && data.data && !data.data.codes && (
              <dl
                className="flex flex-wrap gap-x-4 gap-y-1 text-caption text-text-2"
                aria-label={t('legend')}
              >
                {(
                  [
                    'present',
                    'half_day',
                    'absent',
                    'weekly_off',
                    'holiday',
                    'on_leave',
                    'work_from_home',
                    'on_duty',
                  ] as const
                ).map((key) => (
                  <div key={key} className="flex gap-1">
                    <dt className="font-medium text-text">{ts(`code.${key}`)}</dt>
                    <dd>{ts(`short.${key}`)}</dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
        </div>
      )}
      {open && personId && (
        <DaySheet personId={personId} date={open} own onClose={() => setOpen(null)} />
      )}
    </Page>
  );
}
