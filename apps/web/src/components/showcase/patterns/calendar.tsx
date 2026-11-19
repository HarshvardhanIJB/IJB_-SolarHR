'use client';

import { Badge, CalendarPage, toast, type CalendarEvent } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { TODAY } from '../data/org';

export function CalendarPattern() {
  const t = useTranslations('showcase.pat.calendar');
  const [view, setView] = useState<'month' | 'week'>('month');
  const [date, setDate] = useState(TODAY);
  const [events, setEvents] = useState<CalendarEvent[]>([
    {
      id: 'e1',
      title: 'Kavya Iyer · ' + t('leave'),
      start: '2026-11-09',
      end: '2026-11-11',
      tint: 2,
    },
    {
      id: 'e2',
      title: 'Manav Gill · ' + t('leave'),
      start: '2026-11-19',
      end: '2026-11-20',
      tint: 4,
      tentative: true,
    },
    {
      id: 'e3',
      title: 'Farah Khan · ' + t('wfh'),
      start: '2026-11-17',
      end: '2026-11-17',
      tint: 3,
    },
    {
      id: 'e4',
      title: t('panel'),
      start: '2026-11-19',
      end: '2026-11-19',
      startMinute: 11 * 60,
      endMinute: 12 * 60,
      tint: 7,
    },
    {
      id: 'e5',
      title: t('review'),
      start: '2026-11-18',
      end: '2026-11-18',
      startMinute: 15 * 60,
      endMinute: 16 * 60 + 30,
      tint: 1,
    },
    {
      id: 'e6',
      title: 'Divya Sharma · ' + t('leave'),
      start: '2026-11-26',
      end: '2026-11-28',
      tint: 8,
    },
  ]);
  return (
    <CalendarPage
      header={{ title: t('title'), subtitle: t('subtitle') }}
      view={view}
      onViewChange={setView}
      date={date}
      onDateChange={setDate}
      today={TODAY}
      holidays={{ '2026-11-24': t('holiday') }}
      events={events}
      aside={<Badge tone="warning">{t('pending', { count: 2 })}</Badge>}
      onCreate={(s) => {
        setEvents((e) => [
          ...e,
          {
            id: `n${e.length}`,
            title: t('newLeave'),
            start: s.from,
            end: s.to,
            tint: 6,
            tentative: true,
            ...(s.startMinute !== undefined
              ? { startMinute: s.startMinute, endMinute: s.endMinute ?? s.startMinute + 30 }
              : {}),
          },
        ]);
        toast({
          title: t('created'),
          action: { label: t('undo'), onClick: () => setEvents((e) => e.slice(0, -1)) },
        });
      }}
      onEventOpen={(e) => toast({ title: e.title, tone: 'info' })}
    />
  );
}
