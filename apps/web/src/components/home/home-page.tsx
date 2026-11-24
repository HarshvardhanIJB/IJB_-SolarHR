'use client';

import {
  Avatar,
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  Page,
  PageHeader,
  PageSkeleton,
  Stagger,
  formatDate,
} from '@solarhr/ui';
import { CalendarCheck, ChevronRight, PartyPopper } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { usePollEvery } from '../../lib/user-activity';
import { trpc } from '../../trpc/client';
import { useOrgToday } from '../org-today';
import { NeedsList } from './needs-list';
import { PunchCard, PunchSkeleton } from './punch-card';
import { formatDays, useHomeErrorText, type HomeData } from './hooks';
import { RequestStatus } from '../approvals/status';
import { kindKey } from '../approvals/kinds';

/** The home (ESS-01): what needs me today, my punch, my leave, holidays and where my requests stand. */
export function HomePage() {
  const t = useTranslations('home.me');
  const errorText = useHomeErrorText();
  const today = useOrgToday();
  const query = trpc.home.get.useQuery(undefined, {
    refetchInterval: usePollEvery(60_000),
    retry: false,
  });
  if (query.isError) {
    return (
      <Page>
        <PageHeader title={t('titleFallback')} subtitle={formatDate(today, 'en-IN', 'long')} />
        <Card>
          <EmptyState title={t('loadFailed')} description={errorText(query.error)} />
        </Card>
      </Page>
    );
  }
  if (!query.data) return <PageSkeleton kind="dashboard" label={t('loading')} />;
  const data = query.data;
  return (
    <Page>
      <PageHeader
        title={data.firstName ? t('greeting', { name: data.firstName }) : t('titleFallback')}
        subtitle={formatDate(data.today, 'en-IN', 'long')}
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-6">
          {data.welcome && <WelcomeCard welcome={data.welcome} />}
          <NeedsList needs={data.needs} />
          <MyRequests requests={data.requests} />
        </div>
        <div className="flex min-w-0 flex-col gap-6">
          {data.punch ? <PunchCard punch={data.punch} timeZone={data.timeZone} /> : null}
          {data.leave && <LeaveCard leave={data.leave} />}
          <HolidaysCard holidays={data.holidays} />
        </div>
      </div>
    </Page>
  );
}

export function HomeSkeleton() {
  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
      <PunchSkeleton />
    </div>
  );
}

function WelcomeCard({ welcome }: { welcome: NonNullable<HomeData['welcome']> }) {
  const t = useTranslations('home.me.welcome');
  return (
    <Card padding="lg" className="flex items-center gap-4">
      <span className="grid size-12 shrink-0 place-items-center rounded-card bg-accent-soft text-accent [&_svg]:size-6">
        <PartyPopper />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-headline">{t('title', { role: welcome.positionTitle })}</p>
        <p className="text-callout text-text-2">
          {welcome.managerName
            ? t('bodyWithManager', { manager: welcome.managerName })
            : t('body')}
        </p>
      </div>
      <Button asChild variant="primary" trailing={<ChevronRight />}>
        <Link href="/staff/welcome">{t('open')}</Link>
      </Button>
    </Card>
  );
}

function LeaveCard({ leave }: { leave: NonNullable<HomeData['leave']> }) {
  const t = useTranslations('home.me.leave');
  return (
    <Card>
      <CardHeader
        title={t('title')}
        action={
          <Button asChild size="sm" variant="ghost">
            <Link href="/staff/leave">{t('open')}</Link>
          </Button>
        }
      />
      {leave.balances.length === 0 ? (
        <p className="text-callout text-text-2">{t('none')}</p>
      ) : (
        <ul className="flex flex-col gap-2" data-testid="home-leave-balances">
          {leave.balances.slice(0, 4).map((b) => (
            <li key={b.code} className="flex items-baseline justify-between gap-3">
              <span className="truncate text-body">{b.name}</span>
              <span className="num text-headline">
                {t('days', { count: Number(formatDays(b.availableMilli)) })}
              </span>
            </li>
          ))}
        </ul>
      )}
      {leave.next && (
        <p className="mt-4 flex items-center gap-2 rounded-card bg-surface-2 px-3 py-2 text-callout">
          <CalendarCheck aria-hidden="true" className="size-4 text-text-2" />
          <span>
            {t('next', {
              type: leave.next.typeName,
              from: formatDate(leave.next.fromDate, 'en-IN', 'short'),
              to: formatDate(leave.next.toDate, 'en-IN', 'short'),
            })}
          </span>
          {leave.next.status === 'pending' && <Badge tone="warning">{t('waiting')}</Badge>}
        </p>
      )}
    </Card>
  );
}

function HolidaysCard({ holidays }: { holidays: HomeData['holidays'] }) {
  const t = useTranslations('home.me.holidays');
  return (
    <Card>
      <CardHeader title={t('title')} />
      {holidays.length === 0 ? (
        <p className="text-callout text-text-2">{t('none')}</p>
      ) : (
        <Stagger as="ul" className="flex flex-col gap-3">
          {holidays.map((h) => (
            <li key={h.id} className="flex items-center gap-3">
              <span className="grid size-11 shrink-0 place-items-center rounded-card bg-surface-2 leading-none">
                <span className="num text-headline">{Number(h.date.slice(8, 10))}</span>
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-body font-medium">{h.label}</span>
                <span className="num block text-callout text-text-2">
                  {formatDate(h.date, 'en-IN', 'long')}
                </span>
              </span>
              {h.kind === 'optional' && <Badge>{t('optional')}</Badge>}
            </li>
          ))}
        </Stagger>
      )}
    </Card>
  );
}

function MyRequests({ requests }: { requests: HomeData['requests'] }) {
  const t = useTranslations('home.me.requests');
  const tk = useTranslations('home.inbox.kinds');
  if (requests.length === 0) return null;
  return (
    <section aria-labelledby="home-requests">
      <div className="mb-3 flex items-center justify-between">
        <h2 id="home-requests" className="text-title-2">
          {t('title')}
        </h2>
        <Button asChild size="sm" variant="ghost">
          <Link href="/staff/approvals?tab=mine">{t('all')}</Link>
        </Button>
      </div>
      <Card padding="none">
        <ul className="divide-y divide-border" data-testid="home-requests">
          {requests.map((r) => (
            <li key={r.id}>
              <Link
                href={`/staff/approvals?tab=mine&request=${r.id}`}
                className="flex min-h-14 items-center gap-3 px-5 py-3 transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
              >
                <Avatar name={tk(`${kindKey(r.entityType)}.name` as never)} size="sm" decorative />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body font-medium">{r.title}</span>
                  <span className="block truncate text-callout text-text-2">
                    {tk(`${kindKey(r.entityType)}.name` as never)} ·{' '}
                    {formatDate(r.submittedOn, 'en-IN', 'short')}
                  </span>
                </span>
                <RequestStatus status={r.status} stepName={r.stepName} />
              </Link>
            </li>
          ))}
        </ul>
      </Card>
    </section>
  );
}
