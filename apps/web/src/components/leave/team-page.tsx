'use client';

import {
  Badge,
  Banner,
  Button,
  Calendar,
  Card,
  EmptyState,
  IconButton,
  Input,
  Page,
  PageHeader,
  Skeleton,
  addMonths,
  monthLabel,
  useIsPhone,
  type CalendarEvent,
} from '@solarhr/ui';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { useOrgToday } from '../org-today';
import {
  CATEGORY_TINT,
  formatDay,
  monthBounds,
  monthOf,
  useErrorText,
  useMyPersonId,
  type RequestRow,
} from './hooks';
import { RequestSheet } from './request-sheet';
import { LeaveSectionNav } from './section-nav';

/**
 * The team calendar and "who is out" (Calendar pattern): approved leave of the people the caller may
 * see (their reporting line, or everyone for HR), requests still waiting shown lighter, and the
 * holidays at the caller's own place. A day can be opened from the date field or by link (`?date=`).
 */
export function TeamPage() {
  const t = useTranslations('leave.team');
  const tp = useTranslations('leave.portions');
  const locale = useLocale();
  const phone = useIsPhone();
  const errorText = useErrorText();
  const today = useOrgToday();
  const params = useSearchParams();
  const linked = params.get('date');
  const [picked, setPicked] = useState<string | null>(
    linked && /^\d{4}-\d{2}-\d{2}$/.test(linked) ? linked : null,
  );
  const date = picked ?? today;
  const bounds = monthBounds(monthOf(date));
  const out = trpc.leave.team.whoIsOut.useQuery({ date }, { retry: false });
  const calendar = trpc.leave.team.calendar.useQuery(bounds, { retry: false });
  const rows = trpc.leave.requests.list.useQuery(
    { status: ['approved', 'pending'], from: bounds.from, to: bounds.to },
    { retry: false },
  );
  const myPerson = useMyPersonId();
  const [open, setOpen] = useState<RequestRow | null>(null);

  const events: CalendarEvent[] = useMemo(
    () =>
      (calendar.data?.entries ?? []).map((e) => ({
        id: e.requestId,
        title: phone ? e.typeCode : `${e.personName.split(' ')[0]} · ${e.typeCode}`,
        start: e.fromDate,
        end: e.toDate,
        tint: CATEGORY_TINT[e.typeCategory] ?? 3,
        tentative: e.status === 'pending',
      })),
    [calendar.data, phone],
  );
  const holidays = useMemo(() => {
    const map: Record<string, string> = {};
    for (const h of calendar.data?.holidays ?? []) map[h.date] = h.label;
    return map;
  }, [calendar.data]);
  const noAccess =
    out.isError &&
    /FORBIDDEN|accessDenied/.test(String((out.error as { message?: string }).message));

  return (
    <Page>
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <LeaveSectionNav />
      {noAccess ? (
        <EmptyState
          illustration="people"
          title={t('noAccessTitle')}
          description={t('noAccessText')}
        />
      ) : (
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,360px)_minmax(0,1fr)]">
          <section aria-labelledby="who-out" className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-3">
              <h2 id="who-out" className="text-title-2">
                {t('whoIsOut')}
              </h2>
              <Input
                type="date"
                aria-label={t('pickDay')}
                value={date}
                onChange={(e) => e.target.value && setPicked(e.target.value)}
                className="w-40"
              />
            </div>
            {out.isError && <Banner tone="negative" title={errorText(out.error)} />}
            {out.isLoading ? (
              <Skeleton className="h-24 w-full" />
            ) : (out.data?.out ?? []).length === 0 ? (
              <Card padding="md">
                <p className="text-callout text-text-2" data-testid="nobody-out">
                  {t('nobodyOut', { date: formatDay(date, locale, 'long') })}
                </p>
              </Card>
            ) : (
              <Card padding="none">
                <ul className="divide-y divide-border" data-testid="who-is-out">
                  {(out.data?.out ?? []).map((o) => (
                    <li
                      key={`${o.personId}-${o.typeName}`}
                      className="flex items-center justify-between gap-3 px-4 py-3"
                    >
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate text-body font-medium">{o.personName}</span>
                        <span className="truncate text-callout text-text-2">{o.typeName}</span>
                      </span>
                      <Badge tone={o.portion === 'full' ? 'accent' : 'warning'} icon={false}>
                        {tp(o.portion)}
                      </Badge>
                    </li>
                  ))}
                </ul>
              </Card>
            )}
            {(out.data?.waiting ?? 0) > 0 && (
              <p className="text-callout text-text-2">
                {t('waiting', { count: out.data?.waiting ?? 0 })}
              </p>
            )}
          </section>

          <section aria-labelledby="team-month" className="flex min-w-0 flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="team-month" className="mr-2 text-title-2" aria-live="polite">
                {monthLabel(date, locale)}
              </h2>
              <IconButton
                size="sm"
                label={t('previousMonth')}
                icon={<ChevronLeft />}
                onClick={() => setPicked(addMonths(date, -1))}
              />
              <Button size="sm" onClick={() => setPicked(today)}>
                {t('today')}
              </Button>
              <IconButton
                size="sm"
                label={t('nextMonth')}
                icon={<ChevronRight />}
                onClick={() => setPicked(addMonths(date, 1))}
              />
            </div>
            {calendar.isError && <Banner tone="negative" title={errorText(calendar.error)} />}
            <Calendar
              view="month"
              date={date}
              label={monthLabel(date, locale)}
              today={today}
              events={events}
              holidays={holidays}
              onEventOpen={(event) => {
                const row = (rows.data ?? []).find((r) => r.id === event.id);
                if (row) setOpen(row);
              }}
            />
            <p className="text-caption text-text-2">{t('legend')}</p>
          </section>
        </div>
      )}
      {open && (
        <RequestSheet
          request={open}
          own={open.personId === myPerson}
          onClose={() => setOpen(null)}
        />
      )}
    </Page>
  );
}
