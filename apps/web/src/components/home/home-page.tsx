'use client';

import {
  Avatar,
  Badge,
  Button,
  Card,
  CardHeader,
  Page,
  PageHeader,
  PageSkeleton,
  StatTile,
  Stagger,
  formatDate,
} from '@solarhr/ui';
import { CalendarCheck, ChevronRight, FileText, PartyPopper } from 'lucide-react';
import { dayLabel, monthLabel } from '@solarhr/module-payroll-outputs/client';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { usePollEvery } from '../../lib/user-activity';
import { trpc } from '../../trpc/client';
import { BenefitsHomeCard } from '../benefits/home-card';
import { LearningHomeCard } from '../learning/home-card';
import { LoadError } from '../load-error';
import { TaxHomeCard } from '../tax-declarations/home-card';
import { NeedsList, NeedsSkeleton } from './needs-list';
import { useNeedsWithTimesheet } from '../timesheets/home-need';
import { PunchCard } from './punch-card';
import { PettyCashWaiting } from '../petty-cash/home-card';
import { formatDays, useHomeErrorText, type HomeData } from './hooks';
import { RequestStatus } from '../approvals/status';
import { RecognitionCard } from '../engagement/home-card';
import { engagementRows, groupNeeds } from '@solarhr/module-home/pure';
import { kindKey } from '../approvals/kinds';
import { usePlainTitle } from '../approvals/use-plain-title';

/** The home (ESS-01): what needs me today, my punch, my leave, holidays and where my requests stand. */
export function HomePage() {
  const t = useTranslations('home.me');
  const errorText = useHomeErrorText();
  const withTimesheet = useNeedsWithTimesheet();
  const poll = usePollEvery(60_000);
  const query = trpc.home.get.useQuery(undefined, { refetchInterval: poll, retry: false });
  // Surveys, announcements and thank-you notes come in a request of their own.
  const engagement = trpc.engagement.home.useQuery(undefined, {
    enabled: query.data !== undefined,
    refetchInterval: poll,
    retry: false,
  });
  if (query.isLoadingError) {
    return (
      <Page>
        <PageHeader title={t('titleFallback')} />
        <LoadError query={query} title={t('loadFailed')}>
          {errorText(query.error)}
        </LoadError>
      </Page>
    );
  }
  if (!query.data) return <PageSkeleton kind="dashboard" label={t('loading')} />;
  const data = query.data;
  // The same rows as the server groups, typed as they arrive from it.
  const needs = withTimesheet(
    engagement.data
      ? (groupNeeds([
          ...data.needsOrdered,
          ...engagementRows(engagement.data.work, data.today),
        ]) as HomeData['needs'])
      : data.needs,
  );
  // A login with none of the module's permissions is refused: there is nothing of it to show.
  const engagementFailed = engagement.isError && engagement.error.data?.code !== 'FORBIDDEN';
  return (
    <Page>
      <PageHeader
        title={data.firstName ? t('greeting', { name: data.firstName }) : t('titleFallback')}
        subtitle={formatDate(data.today, 'en-IN', 'long')}
      />
      {/* A refresh that failed keeps the page on screen, with the error above it. */}
      {query.isError && (
        <div className="mb-6">
          <LoadError query={query} title={t('loadFailed')}>
            {errorText(query.error)}
          </LoadError>
        </div>
      )}
      {engagementFailed && (
        <div className="mb-6">
          <LoadError query={engagement} title={t('loadFailed')}>
            {errorText(engagement.error)}
          </LoadError>
        </div>
      )}
      {/* One column on a phone, in the order a person needs it (the punch first); two columns from the
          large breakpoint, where each wrapper becomes a real column and the order is the page's own. */}
      <div className="flex flex-col gap-6 lg:grid lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="contents lg:flex lg:min-w-0 lg:flex-col lg:gap-6">
          {data.welcome && (
            <div className="order-1 lg:order-none">
              <WelcomeCard welcome={data.welcome} />
            </div>
          )}
          {data.payslip && (
            <div className="order-1 lg:order-none">
              <PayslipCard payslip={data.payslip} />
            </div>
          )}
          {/* Tax asks in a request of its own, and draws nothing when there is nothing to do. */}
          <div className="order-3 empty:hidden lg:order-none">
            <TaxHomeCard />
          </div>
          <div className="order-3 lg:order-none">
            {/* Waits for the second request, so its rows do not re-sort under a finger. Nothing
                else on the home waits for it. */}
            {engagement.isLoading ? (
              <NeedsSkeleton label={t('loading')} />
            ) : (
              <NeedsList needs={needs} />
            )}
          </div>
          <div className="order-3 empty:hidden lg:order-none">
            <PettyCashWaiting />
          </div>
          <div className="order-3 empty:hidden lg:order-none">
            <BenefitsHomeCard />
          </div>
          <div className="order-3 empty:hidden lg:order-none">
            <LearningHomeCard />
          </div>
          <div className="order-5 empty:hidden lg:order-none">
            <MyRequests requests={data.requests} />
          </div>
          {engagement.data?.recognition && (
            <div className="order-6 lg:order-none">
              <RecognitionCard recognition={engagement.data.recognition} />
            </div>
          )}
        </div>
        <div className="contents lg:flex lg:min-w-0 lg:flex-col lg:gap-6">
          {data.punch && (
            <div className="order-2 lg:order-none">
              <PunchCard punch={data.punch} timeZone={data.timeZone} />
            </div>
          )}
          {data.leave && (
            <div className="order-4 lg:order-none">
              <LeaveCard leave={data.leave} />
            </div>
          )}
          {data.organisation && (
            <div className="order-4 lg:order-none">
              <OrganisationToday organisation={data.organisation} />
            </div>
          )}
          {data.celebrations && (
            <div className="order-6 lg:order-none" data-e2e-volatile>
              <CelebrationsCard rows={data.celebrations} today={data.today} />
            </div>
          )}
          {data.hasPerson && (
            <div className="order-6 lg:order-none">
              <HolidaysCard holidays={data.holidays} />
            </div>
          )}
        </div>
      </div>
    </Page>
  );
}

function OrganisationToday({
  organisation,
}: {
  organisation: NonNullable<HomeData['organisation']>;
}) {
  const t = useTranslations('home.me.company');
  return (
    <Card data-testid="home-organisation">
      <CardHeader
        title={t('title')}
        action={
          <Button asChild size="sm" variant="ghost">
            <Link href="/staff/company">{t('open')}</Link>
          </Button>
        }
      />
      <div className="grid grid-cols-2 gap-3" data-volatile="number">
        <StatTile label={t('filled')} value={organisation.filled} />
        <StatTile label={t('vacant')} value={organisation.open} />
        <StatTile label={t('onLeave')} value={organisation.onLeaveToday} className="col-span-2" />
      </div>
    </Card>
  );
}

/** The latest payslip: the month, that it is ready and the pay date. Never the amount: the home is glanced at in the open. */
function PayslipCard({ payslip }: { payslip: NonNullable<HomeData['payslip']> }) {
  const t = useTranslations('home.me.payslip');
  return (
    <Card padding="lg" className="flex items-center gap-4" data-testid="home-payslip">
      <span className="grid size-12 shrink-0 place-items-center rounded-card bg-accent-soft text-accent [&_svg]:size-6">
        <FileText />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-headline">
          {t(payslip.afterExit ? 'readyAdvice' : 'ready', { month: monthLabel(payslip.month) })}
        </p>
        <p className="text-callout text-text-2">
          {t('paidOn', { date: dayLabel(payslip.payDate) })}
        </p>
      </div>
      <Button asChild trailing={<ChevronRight />}>
        <Link href={payslip.link}>{t('open')}</Link>
      </Button>
    </Card>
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
          {welcome.managerName ? t('bodyWithManager', { manager: welcome.managerName }) : t('body')}
        </p>
      </div>
      <Button asChild trailing={<ChevronRight />}>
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
            {leave.next.fromDate === leave.next.toDate
              ? t('nextOne', {
                  type: leave.next.typeName,
                  date: formatDate(leave.next.fromDate, 'en-IN', 'short'),
                })
              : t('next', {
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
            <div key={h.id} className="flex items-center gap-3">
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
            </div>
          ))}
        </Stagger>
      )}
    </Card>
  );
}

function MyRequests({ requests }: { requests: HomeData['requests'] }) {
  const t = useTranslations('home.me.requests');
  const tk = useTranslations('home.inbox.kinds');
  const plain = usePlainTitle();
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
                  <span className="block truncate text-body font-medium">{plain(r.title)}</span>
                  <span className="block truncate text-callout text-text-2">
                    {tk(`${kindKey(r.entityType)}.name` as never)} ·{' '}
                    {formatDate(r.submittedOn, 'en-IN', 'short')}
                    {r.status === 'pending' && r.stepName ? ` · ${r.stepName}` : ''}
                  </span>
                </span>
                <RequestStatus status={r.status} closedByHr={r.closedByHr} />
              </Link>
            </li>
          ))}
        </ul>
      </Card>
    </section>
  );
}

/** Birthdays (day and month only), work anniversaries and people who joined lately. */
function CelebrationsCard({
  rows,
  today,
}: {
  rows: NonNullable<HomeData['celebrations']>;
  today: string;
}) {
  const t = useTranslations('home.me.celebrations');
  const line = (row: (typeof rows)[number]) => {
    if (row.kind === 'joiner') return t('joiner', { date: formatDate(row.joinedOn, 'en-IN') });
    const when = row.inDays === 0 ? t('today') : upcomingDay(row, today);
    return row.kind === 'birthday'
      ? `${t('birthday')} · ${when}`
      : `${t('anniversary', { years: row.years })} · ${when}`;
  };
  return (
    <Card data-testid="home-celebrations" data-e2e-volatile>
      <CardHeader
        title={t('title')}
        action={
          <Button asChild variant="link" size="sm">
            <Link href="/staff/company/celebrations">{t('all')}</Link>
          </Button>
        }
      />
      {rows.length === 0 ? (
        <p className="text-callout text-text-2">{t('none')}</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {rows.map((row) => (
            <li key={`${row.kind}:${row.personId}`} className="flex items-center gap-3">
              <Avatar name={row.name} size="sm" />
              <div className="min-w-0">
                <p className="truncate text-body">{row.name}</p>
                <p className="truncate text-callout text-text-2">{line(row)}</p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** "12 December": a day and month, from the anniversary date or the birthday's own parts. */
function upcomingDay(
  row: { kind: 'birthday'; month: number; day: number } | { kind: 'anniversary'; on: string },
  today: string,
): string {
  const iso =
    row.kind === 'anniversary'
      ? row.on
      : `${today.slice(0, 4)}-${String(row.month).padStart(2, '0')}-${String(row.day).padStart(2, '0')}`;
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).format(new Date(`${iso}T00:00:00Z`));
}
