'use client';

import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useLocale } from 'next-intl';
import type { ReactNode } from 'react';
import { addDays, addMonths, monthLabel, type ISODate } from '../lib/dates';
import { useUiT } from '../i18n/use-ui-t';
import { Button, IconButton } from '../components/button';
import { Calendar, type CalendarProps } from '../components/calendar';
import { SegmentedControl } from '../components/segmented-control';
import { Page, PageHeader, type PageHeaderProps } from './page';

export interface CalendarPageProps extends Omit<CalendarProps, 'view' | 'date' | 'label'> {
  header: PageHeaderProps;
  view: 'month' | 'week';
  onViewChange: (v: 'month' | 'week') => void;
  date: ISODate;
  onDateChange: (d: ISODate) => void;
  /** Legend or filters beside the navigation. */
  aside?: ReactNode;
}

/** Calendar pattern: month/week switch, prev/today/next, drag to create. */
export function CalendarPage({
  header,
  view,
  onViewChange,
  date,
  onDateChange,
  aside,
  today,
  ...cal
}: CalendarPageProps) {
  const t = useUiT();
  const locale = useLocale();
  const shift = (dir: 1 | -1) =>
    onDateChange(view === 'month' ? addMonths(date, dir) : addDays(date, dir * 7));
  return (
    <Page>
      <PageHeader {...header} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <h2 className="mr-2 text-title-2" aria-live="polite">
          {monthLabel(date, locale)}
        </h2>
        <IconButton
          size="sm"
          label={view === 'month' ? t('previousMonth') : t('calendar.previousWeek')}
          icon={<ChevronLeft />}
          onClick={() => shift(-1)}
        />
        <Button size="sm" onClick={() => today && onDateChange(today)}>
          {t('today')}
        </Button>
        <IconButton
          size="sm"
          label={view === 'month' ? t('nextMonth') : t('calendar.nextWeek')}
          icon={<ChevronRight />}
          onClick={() => shift(1)}
        />
        <div className="ml-auto flex items-center gap-3">
          {aside}
          <SegmentedControl
            aria-label={t('calendar.view')}
            size="sm"
            value={view}
            onValueChange={onViewChange}
            options={[
              { value: 'month', label: t('calendar.month') },
              { value: 'week', label: t('calendar.week') },
            ]}
          />
        </div>
      </div>
      <Calendar
        view={view}
        date={date}
        label={monthLabel(date, locale)}
        {...(today ? { today } : {})}
        {...cal}
      />
    </Page>
  );
}
