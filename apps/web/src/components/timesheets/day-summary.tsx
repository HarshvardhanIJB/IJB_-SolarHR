'use client';

import { Badge } from '@solarhr/ui';
import { formatHours } from '@solarhr/module-timesheets/pure';
import { useTranslations } from 'next-intl';
import type { WeekDay } from './hooks';

/** What kind of day it is, when it is not an ordinary working day. */
export function DayKind({ day }: { day: WeekDay }) {
  const t = useTranslations('timesheets.kind');
  const w = useTranslations('timesheets.week');
  if (day.locked) return <Badge tone="neutral">{w('locked')}</Badge>;
  if (day.kind === 'working') return null;
  const label =
    day.kind === 'holiday' && day.holiday
      ? day.holiday
      : day.kind === 'leave' && day.leave
        ? day.leave.label
        : day.kind === 'half_leave' && day.leave
          ? w('leaveHalf', { label: day.leave.label })
          : t(day.kind);
  return <span className="text-caption text-text-2">{label}</span>;
}

/** Attendance beside the logged hours: a flag, never a refusal. */
export function DayCheck({ day }: { day: WeekDay }) {
  const t = useTranslations('timesheets.check');
  if (day.check !== 'more' && day.check !== 'less') return null;
  return (
    <Badge tone="warning">
      <span data-testid="attendance-flag">{t(day.check)}</span>
    </Badge>
  );
}

export const hoursOrDash = (minutes: number | null) =>
  minutes === null ? '—' : formatHours(minutes);
