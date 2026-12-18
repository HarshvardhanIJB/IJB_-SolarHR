'use client';

import {
  Avatar,
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  CountBadge,
  EmptyState,
  Page,
  PageHeader,
  PageSkeleton,
  ProgressBar,
  Stagger,
  Tag,
  formatDate,
} from '@solarhr/ui';
import { CalendarDays, ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { usePollEvery } from '../../lib/user-activity';
import { LoadError } from '../load-error';
import { trpc } from '../../trpc/client';
import { kindKey } from '../approvals/kinds';
import { usePlainTitle } from '../approvals/use-plain-title';
import { useHomeErrorText, type TeamData } from './hooks';

type Member = TeamData['members'][number];

const PRESENCE_AVATAR: Record<Member['presence'], 'in' | 'away' | 'off' | undefined> = {
  in: 'in',
  wfh: 'in',
  on_duty: 'in',
  half_day: 'in',
  not_yet: 'away',
  absent: 'away',
  on_leave: 'off',
  off: 'off',
  unknown: undefined,
};

const PRESENCE_TONE: Record<Member['presence'], 'positive' | 'warning' | 'negative' | 'neutral'> = {
  in: 'positive',
  wfh: 'positive',
  on_duty: 'positive',
  half_day: 'positive',
  not_yet: 'warning',
  absent: 'negative',
  on_leave: 'neutral',
  off: 'neutral',
  unknown: 'neutral',
};

/** The team space (ESS-02): who is in, the coming weeks, what waits for me, verification status. */
export function TeamPage() {
  const t = useTranslations('home.team');
  const errorText = useHomeErrorText();
  const query = trpc.home.team.useQuery(undefined, {
    refetchInterval: usePollEvery(60_000),
    retry: false,
  });
  if (query.isLoadingError) {
    return (
      <Page>
        <PageHeader title={t('title')} />
        <Card>
          <EmptyState title={t('loadFailed')} description={errorText(query.error)} />
        </Card>
      </Page>
    );
  }
  if (!query.data) return <PageSkeleton kind="dashboard" label={t('loading')} />;
  const data = query.data;
  // A refresh that failed keeps the page on screen, with the error above it.
  const refreshFailed = query.isError ? (
    <div className="mb-6">
      <LoadError query={query} title={t('loadFailed')}>
        {errorText(query.error)}
      </LoadError>
    </div>
  ) : null;
  if (data.members.length === 0) {
    return (
      <Page>
        <PageHeader title={t('title')} subtitle={formatDate(data.today, 'en-IN', 'long')} />
        {refreshFailed}
        <Card>
          <EmptyState illustration="inbox" title={t('emptyTitle')} description={t('emptyBody')} />
        </Card>
      </Page>
    );
  }
  return (
    <Page>
      <PageHeader title={t('title')} subtitle={formatDate(data.today, 'en-IN', 'long')} />
      {refreshFailed}
      {!data.hasAttendance && <Banner tone="info" title={t('noAttendance')} className="mb-6" />}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-6">
          <Presence data={data} />
          <Waiting data={data} />
          <CalendarCard data={data} />
        </div>
        <div className="flex min-w-0 flex-col gap-6">
          <Verification data={data} />
        </div>
      </div>
    </Page>
  );
}

function Presence({ data }: { data: TeamData }) {
  const t = useTranslations('home.team');
  const tp = useTranslations('home.team.presence');
  const tl = useTranslations('home.team.level');
  return (
    <section aria-labelledby="team-now">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h2 id="team-now" className="text-title-2">
          {t('whoIsIn')}
        </h2>
        <Tag tint={4}>{t('counts.in', { count: data.counts.in })}</Tag>
        <Tag tint={5}>{t('counts.notYet', { count: data.counts.notYet })}</Tag>
        <Tag>{t('counts.onLeave', { count: data.counts.onLeave })}</Tag>
        {data.counts.absent > 0 && (
          <Tag tint={1}>{t('counts.absent', { count: data.counts.absent })}</Tag>
        )}
      </div>
      <Card padding="none">
        <Stagger as="ul" className="divide-y divide-border">
          {data.members.map((m) => (
            <div key={m.personId} data-testid={`team-member-${m.presence}`}>
              <Link
                href={`/staff/people/${m.personId}`}
                className="group flex min-h-16 items-center gap-3 px-5 py-3 transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
              >
                <Avatar name={m.name} size="md" status={PRESENCE_AVATAR[m.presence]} decorative />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body font-medium">{m.name}</span>
                  <span className="block truncate text-callout text-text-2">
                    {[m.title, m.leaveType].filter(Boolean).join(' · ') || tl(m.level)}
                  </span>
                </span>
                <Badge tone={PRESENCE_TONE[m.presence]}>{tp(m.presence)}</Badge>
                <ChevronRight
                  aria-hidden="true"
                  className="size-4 text-text-3 transition-transform group-hover:translate-x-0.5"
                />
              </Link>
            </div>
          ))}
        </Stagger>
      </Card>
    </section>
  );
}

function Waiting({ data }: { data: TeamData }) {
  const t = useTranslations('home.team.waiting');
  const tk = useTranslations('home.inbox.kinds');
  const plain = usePlainTitle();
  return (
    <section aria-labelledby="team-waiting">
      <div className="mb-3 flex items-center gap-2">
        <h2 id="team-waiting" className="text-title-2">
          {t('title')}
        </h2>
        {data.waiting.length > 0 && <CountBadge count={data.waiting.length} tone="accent" />}
      </div>
      <Card padding="none">
        {data.waiting.length === 0 ? (
          <EmptyState compact illustration="inbox" title={t('emptyTitle')} />
        ) : (
          <ul className="divide-y divide-border" data-testid="team-waiting">
            {data.waiting.map((w) => (
              <li key={w.requestId}>
                <Link
                  href={`/staff/approvals?request=${w.requestId}`}
                  className="flex min-h-14 items-center gap-3 px-5 py-3 transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body font-medium">{plain(w.title)}</span>
                    <span className="block truncate text-callout text-text-2">
                      {tk(`${kindKey(w.entityType)}.name` as never)}
                      {w.makerName ? ` · ${w.makerName}` : ''}
                    </span>
                  </span>
                  <ChevronRight aria-hidden="true" className="size-4 text-text-3" />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </section>
  );
}

function CalendarCard({ data }: { data: TeamData }) {
  const t = useTranslations('home.team.calendar');
  const tkind = useTranslations('home.team.calendar.kind');
  return (
    <Card>
      <CardHeader
        title={t('title')}
        subtitle={t('range', {
          from: formatDate(data.calendar.from, 'en-IN', 'short'),
          to: formatDate(data.calendar.to, 'en-IN', 'short'),
        })}
        action={
          <Button asChild size="sm" variant="ghost">
            <Link href="/staff/leave/team">{t('open')}</Link>
          </Button>
        }
      />
      {data.calendar.days.length === 0 ? (
        <p className="text-callout text-text-2">{t('none')}</p>
      ) : (
        <ul className="flex flex-col gap-3" data-testid="team-calendar">
          {data.calendar.days.map((day) => (
            <li key={day.date} className="flex gap-3">
              <span className="grid size-11 shrink-0 place-items-center rounded-card bg-surface-2 leading-none">
                <span className="num text-headline">{Number(day.date.slice(8, 10))}</span>
              </span>
              <div className="min-w-0 flex-1">
                <p className="num flex items-center gap-1 text-callout text-text-2">
                  <CalendarDays aria-hidden="true" className="size-3.5" />
                  {formatDate(day.date, 'en-IN', 'long')}
                </p>
                <ul className="mt-1 flex flex-col gap-0.5">
                  {day.entries.map((e) => (
                    <li key={e.id} className="text-body">
                      <span className="font-medium">{e.title}</span>{' '}
                      <span className="text-text-2">
                        {tkind(e.kind as never)}
                        {e.detail ? ` · ${e.detail}` : ''}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function Verification({ data }: { data: TeamData }) {
  const t = useTranslations('home.team.verification');
  const v = data.verification;
  return (
    <Card>
      <CardHeader
        title={t('title')}
        subtitle={
          v
            ? t('period', {
                from: formatDate(v.from, 'en-IN', 'short'),
                to: formatDate(v.to, 'en-IN', 'short'),
              })
            : undefined
        }
      />
      {!v ? (
        <p className="text-callout text-text-2">{t('none')}</p>
      ) : (
        <div className="flex flex-col gap-3" data-testid="team-verification">
          <p className="text-body">{t('progress', { confirmed: v.confirmed, total: v.total })}</p>
          <ProgressBar value={v.total === 0 ? 0 : v.confirmed / v.total} label={t('title')} />
          {v.stale > 0 && (
            <p className="text-callout text-text-2">{t('stale', { count: v.stale })}</p>
          )}
          <p className="text-callout text-text-2">
            {t('cutOff', { date: formatDate(v.cutOffDate, 'en-IN', 'long') })}
          </p>
          <Button asChild variant={v.blocked ? 'secondary' : 'primary'}>
            <Link href={`/staff/attendance/verification`}>{t('open')}</Link>
          </Button>
        </div>
      )}
    </Card>
  );
}
