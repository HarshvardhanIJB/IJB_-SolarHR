'use client';

import {
  Badge,
  Banner,
  Button,
  Calendar,
  Card,
  EmptyState,
  Page,
  PageHeader,
  SegmentedControl,
  Select,
  Skeleton,
  StatTile,
  cn,
  toast,
  type CalendarEvent,
} from '@solarhr/ui';
import { addMonths, financialYear } from '@solarhr/module-statutory/client';
import { CalendarDays, ChevronLeft, ChevronRight, List } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import {
  STATE_NAMES,
  STATUS_TONE,
  useDayLabel,
  useErrorText,
  useMonthLabel,
  type CalendarRow,
} from './hooks';
import { LoadError } from '../load-error';
import { ComplianceNav } from './section-nav';

const TINT = { overdue: 1, due_soon: 5, upcoming: 7, filed: 2, paid: 3 } as const;
type Filter = 'all' | 'open' | 'done';

/** The compliance calendar: what is due, who owns it and where it stands, as a list (always) and a month view (wide screens). */
export function CompliancePage() {
  const t = useTranslations('statutory.calendar');
  const errorText = useErrorText();
  const router = useRouter();
  const day = useDayLabel();
  const monthLabelOf = useMonthLabel();
  const [entity, setEntity] = useState('');
  const [fromMonth, setFromMonth] = useState<string | undefined>(undefined);
  const [view, setView] = useState<'list' | 'calendar'>('list');
  const [filter, setFilter] = useState<Filter>('all');
  const [dueIn, setDueIn] = useState('all');
  const [shown, setShown] = useState<string | null>(null);
  const query = trpc.statutory.calendar.get.useQuery(
    {
      ...(entity ? { legalEntityId: entity } : {}),
      ...(fromMonth ? { fromMonth } : {}),
      months: 12,
    },
    { retry: false },
  );
  const open = trpc.statutory.obligation.open.useMutation({
    onSuccess: (r) => router.push(`/staff/compliance/filings/${r.obligationId}`),
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const data = query.data;
  const monthShown = shown ?? (data ? data.today.slice(0, 7) + '-01' : null);
  const rows = useMemo(
    () =>
      (data?.rows ?? [])
        .filter((r) => dueIn === 'all' || r.dueDate.slice(0, 7) === dueIn.slice(0, 7))
        .filter((r) =>
          filter === 'all'
            ? true
            : filter === 'done'
              ? r.status === 'paid' || r.status === 'filed'
              : r.status !== 'paid' && r.status !== 'filed',
        ),
    [data, filter, dueIn],
  );
  const go = (row: CalendarRow) => {
    if (row.obligationId) router.push(`/staff/compliance/filings/${row.obligationId}`);
    else
      open.mutate({
        legalEntityId: row.legalEntityId,
        kind: row.kind,
        stateCode: row.stateCode,
        periodFrom: row.periodFrom,
      });
  };
  const done = (data?.counts.paid ?? 0) + (data?.counts.filed ?? 0);
  const fy = data ? financialYear(data.fromMonth) : null;
  return (
    <Page>
      <PageHeader title={t('title')} subtitle={t('subtitle')} tabs={<ComplianceNav inHeader />} />
      {query.isError && <LoadError query={query} title={errorText(query.error)} />}
      {query.isLoading && <Skeleton className="h-64" rounded="card" />}
      {data && (
        <div className="flex flex-col gap-6">
          {data.unregistered.length > 0 && (
            <Banner
              tone="info"
              title={t('unregistered', { names: data.unregistered.map((e) => e.name).join(', ') })}
            />
          )}
          {data.gaps.length > 0 && (
            <Banner
              tone="warning"
              title={t('gaps', {
                list: data.gaps
                  .map((g) =>
                    g.stateCode
                      ? t('gap', { pack: g.pack, state: STATE_NAMES[g.stateCode] ?? g.stateCode })
                      : t('gapNoState', { pack: g.pack }),
                  )
                  .join(', '),
              })}
            />
          )}
          <section
            aria-label={t('counts.overdue')}
            className="grid grid-cols-2 gap-3 md:grid-cols-4"
          >
            <StatTile label={t('counts.overdue')} value={data.counts.overdue} />
            <StatTile label={t('counts.due_soon')} value={data.counts.due_soon} />
            <StatTile label={t('counts.upcoming')} value={data.counts.upcoming} />
            <StatTile label={t('counts.done')} value={done} />
          </section>
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex items-center gap-1">
              <Button
                size="sm"
                aria-label={t('previous')}
                leading={<ChevronLeft />}
                onClick={() => setFromMonth(addMonths(data.fromMonth, -12))}
                data-testid="year-previous"
              />
              <span
                className="min-w-36 text-center text-callout font-medium"
                data-testid="year-label"
              >
                {fy ? t('years', { label: fy.label }) : ''}
              </span>
              <Button
                size="sm"
                aria-label={t('next')}
                leading={<ChevronRight />}
                onClick={() => setFromMonth(addMonths(data.fromMonth, 12))}
                data-testid="year-next"
              />
            </div>
            {data.entities.length > 1 && (
              <div className="w-64">
                <Select
                  aria-label={t('entity')}
                  value={entity || 'all'}
                  onValueChange={(v) => setEntity(v === 'all' ? '' : v)}
                  options={[
                    { value: 'all', label: t('allEntities') },
                    ...data.entities.map((e) => ({ value: e.id, label: e.name })),
                  ]}
                />
              </div>
            )}
            <div className="w-48">
              <Select
                aria-label={t('dueIn')}
                value={dueIn}
                onValueChange={setDueIn}
                options={[
                  { value: 'all', label: t('wholeYear') },
                  ...Array.from({ length: data.months }, (_, i) => {
                    const m = addMonths(data.fromMonth, i);
                    return { value: m, label: monthLabelOf(m) };
                  }),
                ]}
              />
            </div>
            <SegmentedControl
              aria-label={t('filter')}
              size="sm"
              value={filter}
              onValueChange={setFilter}
              options={[
                { value: 'all', label: t('filterAll') },
                { value: 'open', label: t('filterOpen') },
                { value: 'done', label: t('filterDone') },
              ]}
            />
            <div className="hidden md:block">
              <SegmentedControl
                aria-label={t('view')}
                size="sm"
                value={view}
                onValueChange={setView}
                options={[
                  { value: 'list', label: t('viewList'), icon: <List /> },
                  { value: 'calendar', label: t('viewCalendar'), icon: <CalendarDays /> },
                ]}
              />
            </div>
            <p className="ml-auto text-callout text-text-2" data-testid="today">
              {t('today', { date: day(data.today) })}
            </p>
          </div>
          {data.rows.length === 0 ? (
            <EmptyState
              illustration="documents"
              title={t('emptyTitle')}
              description={t('emptyText')}
            />
          ) : view === 'calendar' && monthShown ? (
            <MonthView
              rows={rows}
              today={data.today}
              month={monthShown}
              setMonth={setShown}
              onOpen={go}
            />
          ) : (
            <ObligationList rows={rows} onOpen={go} busy={open.isPending} />
          )}
        </div>
      )}
    </Page>
  );
}

const kindName = (words: (key: string) => string, row: CalendarRow) =>
  `${words(`kinds.${row.kind}`)}${row.stateCode ? ` · ${STATE_NAMES[row.stateCode] ?? row.stateCode}` : ''}`;

function ObligationList({
  rows,
  onOpen,
  busy,
}: {
  rows: CalendarRow[];
  onOpen: (row: CalendarRow) => void;
  busy: boolean;
}) {
  const t = useTranslations('statutory');
  const words = t as unknown as (key: string) => string;
  const tc = useTranslations('statutory.calendar');
  const day = useDayLabel();
  const month = useMonthLabel();
  return (
    <ul className="flex flex-col gap-3" data-testid="obligations">
      {rows.map((row) => (
        <Card key={row.key} as="li" padding="md" data-testid="obligation-row" data-kind={row.kind}>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="min-w-0 flex-1 basis-60">
              <p className="text-headline">{kindName(words, row)}</p>
              <p className="text-callout text-text-2">
                {tc('forPeriod', { month: month(row.periodFrom) })} · {row.entityName}
              </p>
              <p className="text-callout text-text-2">
                {tc('owner', {
                  name:
                    row.owner.type === 'role'
                      ? tc('ownerRole', { role: row.owner.label })
                      : row.owner.label,
                })}
              </p>
            </div>
            <div className="flex flex-col items-start gap-1 sm:items-end">
              <Badge tone={STATUS_TONE[row.status]}>{t(`status.${row.status}`)}</Badge>
              <p className="text-callout">{tc('due', { date: day(row.dueDate) })}</p>
              <p
                className={cn('text-caption', row.daysToDue < 0 ? 'text-negative' : 'text-text-2')}
              >
                {row.status === 'paid' || row.status === 'filed'
                  ? ''
                  : row.daysToDue === 0
                    ? tc('dueToday')
                    : row.daysToDue > 0
                      ? tc('daysLeft', { count: row.daysToDue })
                      : tc('daysLate', { count: -row.daysToDue })}
              </p>
            </div>
            <Button
              size="sm"
              onClick={() => onOpen(row)}
              disabled={busy}
              data-testid="open-obligation"
              aria-label={`${tc('open')}: ${kindName(words, row)} ${month(row.periodFrom)}`}
            >
              {tc('open')}
            </Button>
          </div>
          {(row.pending.filed || row.pending.paid) && (
            <p className="mt-2 text-callout text-warning-ink">
              {row.pending.filed ? tc('pendingFiled') : tc('pendingPaid')}
            </p>
          )}
        </Card>
      ))}
    </ul>
  );
}

function MonthView({
  rows,
  today,
  month,
  setMonth,
  onOpen,
}: {
  rows: CalendarRow[];
  today: string;
  month: string;
  setMonth: (m: string) => void;
  onOpen: (row: CalendarRow) => void;
}) {
  const t = useTranslations('statutory');
  const tc = useTranslations('statutory.calendar');
  const monthLabel = useMonthLabel();
  const events: CalendarEvent[] = rows.map((r) => ({
    id: r.key,
    title: `${t(`kindsShort.${r.kind}` as never)}${r.stateCode ? ` ${r.stateCode}` : ''}`,
    start: r.dueDate,
    end: r.dueDate,
    tint: TINT[r.status],
    tentative: r.status === 'upcoming',
  }));
  const here = rows.filter((r) => r.dueDate.slice(0, 7) === month.slice(0, 7));
  return (
    <div className="flex flex-col gap-4" data-testid="month-view">
      <div className="flex items-center justify-between">
        <Button
          size="sm"
          aria-label={tc('monthPrevious')}
          leading={<ChevronLeft />}
          onClick={() => setMonth(addMonths(month, -1))}
        />
        <h2 className="text-headline" aria-live="polite">
          {monthLabel(month)}
        </h2>
        <Button
          size="sm"
          aria-label={tc('monthNext')}
          leading={<ChevronRight />}
          onClick={() => setMonth(addMonths(month, 1))}
        />
      </div>
      <Calendar
        view="month"
        date={month}
        today={today}
        events={events}
        label={tc('calendarLabel')}
        onEventOpen={(e) => {
          const row = rows.find((r) => r.key === e.id);
          if (row) onOpen(row);
        }}
      />
      {here.length === 0 ? (
        <p className="text-callout text-text-2">{tc('noneThisMonth')}</p>
      ) : (
        <ObligationList rows={here} onOpen={onOpen} busy={false} />
      )}
    </div>
  );
}
