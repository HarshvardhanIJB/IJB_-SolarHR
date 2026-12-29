'use client';

import {
  Chip,
  EmptyState,
  IconButton,
  Page,
  PageHeader,
  SearchField,
  SegmentedControl,
  Select,
  Skeleton,
  StatTile,
  addDays,
  cn,
} from '@solarhr/ui';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useDeferredValue, useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { DaySheet } from './day-sheet';
import { formatDay, useAccess, useClock, useErrorText, type TeamGrid } from './hooks';
import { AttendanceSectionNav } from './section-nav';
import { WorseDays } from './worse-days';

const CELL: Record<string, string> = {
  present: 'bg-positive-wash text-positive-ink',
  work_from_home: 'bg-accent-wash text-accent-ink',
  on_duty: 'bg-accent-wash text-accent-ink',
  half_day: 'bg-warning-wash text-warning-ink',
  absent: 'bg-negative-wash text-negative-ink',
  on_leave: 'bg-accent-wash text-accent-ink',
  holiday: 'bg-surface-2 text-text-2',
  weekly_off: 'bg-surface-2 text-text-2',
};
const CODE: Record<string, string> = {
  present: 'P',
  work_from_home: 'WFH',
  on_duty: 'OD',
  half_day: 'H',
  absent: 'A',
  on_leave: 'L',
  holiday: 'HOL',
  weekly_off: 'OFF',
};

/** Monday of the week containing `date`. */
function weekStart(date: string): string {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return addDays(date, -((day + 6) % 7));
}

/** The team view: people by days with who is in today; the scope follows the reporting line on the server. */
export function TeamPage() {
  const t = useTranslations('attendance.team');
  const ts = useTranslations('attendance.day');
  const locale = useLocale();
  const clock = useClock();
  const access = useAccess();
  const errorText = useErrorText();
  const [anchor, setAnchor] = useState<string | null>(null);
  const [span, setSpan] = useState<'week' | 'month'>('week');
  const [search, setSearch] = useState('');
  const [department, setDepartment] = useState('all');
  const [issues, setIssues] = useState(false);
  const [open, setOpen] = useState<{ personId: string; date: string } | null>(null);
  const deferredSearch = useDeferredValue(search);
  const today = clock.today;
  const base = anchor ?? today;
  const range = base
    ? span === 'week'
      ? { from: weekStart(base), to: addDays(weekStart(base), 6) }
      : { from: `${base.slice(0, 7)}-01`, to: lastDay(base) }
    : null;
  const departments = trpc.org.departments.list.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });
  const grid = trpc.attendance.team.grid.useQuery(
    {
      from: range?.from ?? '2000-01-01',
      to: range?.to ?? '2000-01-07',
      ...(department !== 'all' ? { departmentId: department } : {}),
      ...(deferredSearch ? { search: deferredSearch } : {}),
      ...(issues ? { onlyIssues: true } : {}),
    },
    {
      enabled: range !== null && access.team,
      retry: false,
      placeholderData: (previous) => previous,
    },
  );
  const data: TeamGrid | undefined = grid.data;
  const noAccess = access.ready && !access.team;
  const shift = (dir: 1 | -1) => base && setAnchor(addDays(base, dir * (span === 'week' ? 7 : 31)));

  if (noAccess) {
    return (
      <Page>
        <PageHeader title={t('title')} subtitle={t('subtitle')} />
        <AttendanceSectionNav />
        <EmptyState
          illustration="people"
          title={t('noAccessTitle')}
          description={t('noAccessText')}
        />
      </Page>
    );
  }

  return (
    <Page width="full">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <AttendanceSectionNav />
      {access.deviceRead && <WorseDays className="mb-5" />}
      <div className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-4" data-testid="team-today">
        {data ? (
          <>
            <StatTile label={t('in')} value={data.now.present} />
            <StatTile label={t('notIn')} value={data.now.notIn} />
            <StatTile label={t('onLeave')} value={data.now.onLeave} />
            <StatTile label={t('off')} value={data.now.off} />
          </>
        ) : (
          Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-24 w-full" />)
        )}
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <IconButton
          size="sm"
          label={t('previous')}
          icon={<ChevronLeft />}
          onClick={() => shift(-1)}
        />
        <h2 className="text-title-3" aria-live="polite">
          {range ? `${formatDay(range.from, locale)} – ${formatDay(range.to, locale)}` : ''}
        </h2>
        <IconButton size="sm" label={t('next')} icon={<ChevronRight />} onClick={() => shift(1)} />
        <SegmentedControl
          aria-label={t('span')}
          size="sm"
          value={span}
          onValueChange={setSpan}
          options={[
            { value: 'week', label: t('week') },
            { value: 'month', label: t('month') },
          ]}
        />
      </div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <SearchField
          boxClassName="w-full sm:w-64"
          aria-label={t('search')}
          placeholder={t('search')}
          value={search}
          onValueChange={setSearch}
        />
        <Select
          className="w-full sm:w-56"
          aria-label={t('department')}
          value={department}
          onValueChange={setDepartment}
          options={[
            { value: 'all', label: t('allDepartments') },
            ...(departments.data ?? []).map((d) => ({ value: d.id, label: d.name })),
          ]}
        />
        <Chip selected={issues} onSelectedChange={setIssues}>
          {t('onlyIssues')}
        </Chip>
      </div>
      {grid.isError && <LoadError query={grid} title={errorText(grid.error)} />}
      {data && data.people.length === 0 && (
        <EmptyState illustration="people" title={t('emptyTitle')} description={t('emptyText')} />
      )}
      {data && data.people.length > 0 && (
        <div
          role="region"
          aria-label={t('gridLabel')}
          tabIndex={0}
          className="overflow-x-auto rounded-card border border-border bg-surface shadow-card outline-none focus-visible:ring-3 focus-visible:ring-accent"
        >
          <table
            className="w-max min-w-full border-collapse text-callout"
            aria-label={t('gridLabel')}
          >
            <thead>
              <tr className="bg-surface-2">
                <th
                  scope="col"
                  className="sticky left-0 z-10 min-w-40 bg-surface-2 px-3 py-2 text-left text-caption text-text-2"
                >
                  {t('person')}
                </th>
                {data.days.map((day) => (
                  <th
                    key={day}
                    scope="col"
                    className={cn(
                      'px-1 py-2 text-center text-caption',
                      day === data.today ? 'text-accent-ink' : 'text-text-2',
                    )}
                  >
                    <span className="block">{formatDay(day, locale, 'weekday')}</span>
                    <span className="num block">{Number(day.slice(8))}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.people.map((person) => (
                <tr key={person.personId} className="border-t border-border">
                  <th
                    scope="row"
                    className="sticky left-0 z-10 bg-surface px-3 py-2 text-left font-normal"
                  >
                    <span className="block font-medium">{person.fullName}</span>
                    <span className="block text-caption text-text-2">{person.title ?? ''}</span>
                  </th>
                  {data.days.map((day) => {
                    const cell = person.cells[day];
                    return (
                      <td key={day} className="px-1 py-1 text-center">
                        {cell ? (
                          <button
                            type="button"
                            onClick={() => setOpen({ personId: person.personId, date: day })}
                            aria-label={`${person.fullName}, ${formatDay(day, locale, 'long')}, ${cell.codeName ?? ts(`status.${cell.status as 'present'}`)}${cell.flags.includes('late') ? `, ${ts('flag.late')}` : ''}`}
                            className={cn(
                              'relative inline-flex h-8 min-w-9 items-center justify-center rounded-control px-1 text-caption font-medium outline-none focus-visible:ring-3 focus-visible:ring-accent',
                              cell.flags.includes('not_in_yet')
                                ? CELL.weekly_off
                                : (CELL[cell.status] ?? CELL.weekly_off),
                            )}
                          >
                            {cell.flags.includes('not_in_yet')
                              ? '–'
                              : (cell.code ?? CODE[cell.status] ?? '?')}
                            {(cell.flags.includes('late') ||
                              cell.flags.includes('missing_out')) && (
                              <span
                                aria-hidden="true"
                                className="absolute -right-0.5 -top-0.5 size-2 rounded-full bg-warning-ink"
                              />
                            )}
                          </button>
                        ) : (
                          <span aria-hidden="true" className="text-text-3">
                            ·
                          </span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open && (
        <DaySheet
          personId={open.personId}
          date={open.date}
          own={false}
          onClose={() => setOpen(null)}
        />
      )}
    </Page>
  );
}

function lastDay(date: string): string {
  const [y, m] = date.split('-').map(Number) as [number, number];
  return `${date.slice(0, 7)}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
}
