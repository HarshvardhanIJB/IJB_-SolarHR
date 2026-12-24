'use client';

import { IconButton } from '@solarhr/ui';
import { addDays } from '@solarhr/module-timesheets/pure';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useDayLabel } from './hooks';

/** The week shown, with a step back and a step forward (never past this week). */
export function WeekNav({
  from,
  to,
  today,
  onGo,
}: {
  from: string;
  to: string;
  today: string;
  onGo: (weekOf: string) => void;
}) {
  const t = useTranslations('timesheets.week');
  const day = useDayLabel();
  return (
    <div className="flex items-center gap-2">
      <IconButton
        label={t('previous')}
        icon={<ChevronLeft />}
        onClick={() => onGo(addDays(from, -1))}
      />
      <p className="min-w-0 text-headline" data-testid="week-range" data-from={from}>
        {t('range', { from: day.date(from), to: day.date(to) })}
      </p>
      <IconButton
        label={t('next')}
        icon={<ChevronRight />}
        disabled={to >= today}
        onClick={() => onGo(addDays(to, 1))}
      />
    </div>
  );
}
