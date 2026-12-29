'use client';

import {
  Badge,
  Banner,
  Button,
  LoadingRegion,
  Page,
  PageHeader,
  Skeleton,
  TabPanel,
  Tabs,
  Timeline,
  cn,
  formatDate,
} from '@solarhr/ui';
import { CheckCircle2, Clock, Lock } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback } from 'react';
import { trpc } from '../../trpc/client';
import { AdjustmentsPanel } from './adjustments-panel';
import { ChecksPanel } from './checks-panel';
import {
  STATUS_TONE,
  useDayLabel,
  useErrorText,
  useMoney,
  usePeriodLabel,
  useRunAccess,
  useRunTitle,
  type RunDetail,
} from './hooks';
import { FormerPanel } from './former-panel';
import { PeoplePanel } from './people-panel';
import { RunActions } from './run-actions';
import { StageRail } from './stage-rail';
import { RunOutputsNav } from '../payroll-outputs/run-outputs-nav';
import { UnverifiedRulesBanner } from './unverified-banner';
import { VariancePanel } from './variance-panel';
import { useUserActive } from '../../lib/user-activity';
import { LoadError } from '../load-error';

const TABS = ['overview', 'people', 'variance', 'adjustments'] as const;
type Tab = (typeof TABS)[number];

/** One pay run: where it stands on the trail of stages, what stops it, what to do next, the people, the change from last month. */
export function RunPage({ runId }: { runId: string }) {
  const t = useTranslations('payrollRun.run');
  const ts = useTranslations('payrollRun.status');
  const tr = useTranslations('payrollRun.runs');
  const errorText = useErrorText();
  const title = useRunTitle();
  const day = useDayLabel();
  const access = useRunAccess();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const active = useUserActive();
  const run = trpc.payrollRun.runs.get.useQuery(
    { runId },
    {
      retry: false,
      refetchInterval: (query) => {
        const state = query.state.data?.compute.state;
        return active && (state === 'queued' || state === 'running') ? 1500 : false;
      },
    },
  );
  const checks = trpc.payrollRun.runs.checks.useQuery({ runId }, { retry: false });
  const variance = trpc.payrollRun.runs.variance.useQuery(
    { runId },
    { retry: false, enabled: access.results && run.data?.kind === 'regular' },
  );
  const wanted = params.get('tab') as Tab | null;
  const data = run.data;
  const showVariance = access.results && data?.kind === 'regular';
  const showAdjustments = access.adjustmentRead || access.holdRead;
  const tabs = TABS.filter((x) =>
    x === 'variance' ? showVariance : x === 'adjustments' ? showAdjustments : true,
  );
  const tab: Tab = wanted && tabs.includes(wanted) ? wanted : 'overview';
  const choose = useCallback(
    (value: string) =>
      router.replace(value === 'overview' ? pathname : `${pathname}?tab=${value}`, {
        scroll: false,
      }),
    [router, pathname],
  );
  return (
    <Page>
      <PageHeader
        back={{ href: '/staff/payroll', label: t('back') }}
        title={data ? title(data) : t('back')}
        subtitle={data ? t('subtitle', { date: day(data.payDate) }) : undefined}
        meta={
          data ? (
            <>
              <span data-testid="run-status">
                <Badge tone={STATUS_TONE[data.status]}>{ts(data.status)}</Badge>
              </span>
              <span className="text-callout text-text-2">{tr(`kind.${data.kind}`)}</span>
            </>
          ) : undefined
        }
        tabs={
          data && (data.status === 'locked' || data.status === 'paid') ? (
            <RunOutputsNav runId={runId} inHeader />
          ) : undefined
        }
      />
      {run.isLoading && <RunLoading />}
      {run.isError && <LoadError query={run} title={errorText(run.error)} />}
      {data && (
        <div className="flex flex-col gap-5">
          <StageRail run={data} />
          <Tabs
            aria-label={t('tabs.label')}
            variant="segmented"
            items={tabs.map((value) => ({ value, label: t(`tabs.${value}`) }))}
            value={tab}
            onValueChange={choose}
          >
            <TabPanel value="overview">
              <Overview
                run={data}
                blocking={checks.data?.blocking ?? 0}
                unreviewed={variance.data?.unreviewed ?? 0}
                flagged={variance.data?.flagged ?? 0}
                onTab={choose}
              />
            </TabPanel>
            <TabPanel value="people">
              <div className="flex flex-col gap-6">
                {access.prepare && data.kind === 'supplementary' && data.status === 'draft' && (
                  <FormerPanel run={data} />
                )}
                <PeoplePanel run={data} />
              </div>
            </TabPanel>
            {showVariance && (
              <TabPanel value="variance">
                <VariancePanel run={data} />
              </TabPanel>
            )}
            {showAdjustments && (
              <TabPanel value="adjustments">
                <AdjustmentsPanel run={data} />
              </TabPanel>
            )}
          </Tabs>
        </div>
      )}
    </Page>
  );
}

/** The run's own shape while it is read: the trail, the view switch, the figures. */
function RunLoading() {
  const t = useTranslations('app');
  return (
    <LoadingRegion label={t('loading')} className="flex flex-col gap-5">
      <Skeleton className="h-[20px] w-full max-w-[720px]" rounded="xs" />
      <Skeleton className="h-(--sh-control-md) w-full max-w-[420px]" rounded="card" />
      <Skeleton className="h-[20px] w-full max-w-[640px]" rounded="xs" />
      <Skeleton className="h-40" rounded="card" />
    </LoadingRegion>
  );
}

function Overview({
  run,
  blocking,
  unreviewed,
  flagged,
  onTab,
}: {
  run: RunDetail;
  blocking: number;
  unreviewed: number;
  flagged: number;
  onTab: (tab: string) => void;
}) {
  const t = useTranslations('payrollRun.run');
  const label = usePeriodLabel();
  const access = useRunAccess();
  const staleNames = (people: { name: string }[]) => people.map((p) => p.name).join(', ');
  const ts = useTranslations('payrollRun.run.stale.reason');
  return (
    <div className="flex flex-col gap-6">
      {run.attendance && (
        <p
          className="flex flex-wrap items-center gap-2 text-callout text-text-2"
          data-testid="attendance-line"
        >
          <Clock aria-hidden="true" className="size-4" />
          {t('attendance', {
            from: label(run.attendance.from, run.attendance.from).split(' – ')[0] ?? '',
            to: label(run.attendance.to, run.attendance.to).split(' – ')[0] ?? '',
          })}
          <Link
            href={`/staff/attendance/periods/${run.attendance.id}`}
            className="text-accent-ink hover:underline"
          >
            {t('attendanceLink')}
          </Link>
        </p>
      )}
      {run.stale.length > 0 && (
        <Banner tone="warning" title={t('stale.title')}>
          <p>{t('stale.text')}</p>
          <ul className="mt-1 list-disc pl-5" data-testid="stale-reasons">
            {run.stale.map((s) => (
              <li key={s.reason}>{ts(s.reason, { names: staleNames(s.people) })}</li>
            ))}
          </ul>
        </Banner>
      )}
      {run.sentBack && run.status === 'draft' && (
        <Banner tone="warning" title={t('sentBack.title')}>
          <span data-testid="sent-back-comment">
            {t('sentBack.text', { comment: run.sentBack })}
          </span>
        </Banner>
      )}
      <ComputeState run={run} />
      {run.totals && <Totals run={run} />}
      {run.compute.state === 'done' && <UnverifiedRulesBanner runId={run.id} />}
      {!access.results && run.compute.state === 'done' && (
        <Banner tone="info" title={t('noFigures')} />
      )}
      <RunActions
        run={run}
        stale={run.stale.length > 0}
        blocking={blocking}
        unreviewed={unreviewed}
        flagged={flagged}
        onTab={onTab}
      />
      {run.status === 'locked' && (
        <Banner tone="positive" title={t('locked.title')}>
          {t('locked.text')}
        </Banner>
      )}
      {run.status === 'draft' ||
      run.status === 'verifying' ||
      run.status === 'approving' ||
      run.status === 'approved' ? (
        <ChecksPanel runId={run.id} onTab={onTab} />
      ) : null}
      <History run={run} />
    </div>
  );
}

function ComputeState({ run }: { run: RunDetail }) {
  const t = useTranslations('payrollRun.run');
  const c = run.compute;
  if (run.status !== 'draft') return null;
  if (c.state === 'queued' || c.state === 'running')
    return (
      <Banner tone="info" title={t('computing.title')}>
        <span data-testid="computing">
          {c.state === 'queued'
            ? t('computing.queued')
            : t('computing.text', { done: c.done, total: c.total })}
        </span>
      </Banner>
    );
  if (c.state === 'failed')
    return (
      <Banner tone="negative" title={t('computeFailed.title')}>
        {t(
          c.error === 'errors.payrollRun.computeStopped'
            ? 'computeFailed.stopped'
            : 'computeFailed.text',
        )}
      </Banner>
    );
  if (c.state === 'idle')
    return (
      <Banner tone="info" title={t('notComputed.title')}>
        {t('notComputed.text')}
      </Banner>
    );
  return null;
}

/** The run's figures as the server worked them out, on one line in one format. */
function Totals({ run }: { run: RunDetail }) {
  const t = useTranslations('payrollRun.run.tiles');
  const money = useMoney();
  const totals = run.totals!;
  const held = BigInt(totals.heldNet) > 0n;
  const released = BigInt(totals.releasedNet) > 0n;
  const figures: { key: string; value: string; strong?: boolean }[] = [
    { key: 'gross', value: money(totals.gross) },
    { key: 'deductions', value: money(totals.deductions) },
    { key: 'net', value: money(totals.net), strong: true },
    { key: 'employerCost', value: money(totals.employerCost) },
    ...(held ? [{ key: 'heldNet', value: money(totals.heldNet) }] : []),
    ...(released ? [{ key: 'released', value: money(totals.releasedNet) }] : []),
    ...(held || released ? [{ key: 'payNet', value: money(totals.payNet) }] : []),
    { key: 'people', value: String(totals.people) },
    ...(totals.blocked > 0 ? [{ key: 'blocked', value: String(totals.blocked) }] : []),
  ];
  return (
    <section aria-label={t('label')} data-testid="totals">
      <dl className="flex flex-col gap-y-1 text-body sm:flex-row sm:flex-wrap sm:gap-x-6">
        {figures.map((x) => (
          <div
            key={x.key}
            className="flex items-baseline justify-between gap-2 sm:justify-start"
            data-testid={`tile-${x.key}`}
          >
            <dt className="text-text-2">{t(x.key as never)}</dt>
            <dd className={cn('num', x.strong && 'font-semibold')}>{x.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function History({ run }: { run: RunDetail }) {
  const t = useTranslations('payrollRun.run.history');
  const locale = useLocale();
  const events = [...run.events].reverse();
  if (events.length === 0) return null;
  // The date day first (the one date rule); the time of day as the app locale writes it ("2:30 PM").
  const when = (iso: string) =>
    `${formatDate(iso, locale)}, ${new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(new Date(iso))}`;
  return (
    <section aria-labelledby="history-heading" className="flex flex-col gap-3">
      <h2 id="history-heading" className="text-title-2">
        {t('title')}
      </h2>
      <div data-testid="history">
        <Timeline
          items={events.map((e, i) => ({
            id: `${e.action}-${e.at}-${i}`,
            title: t(e.action as never),
            time: when(e.at),
            dateTime: e.at,
            ...(e.by ? { actor: e.by } : {}),
            ...(e.comment ? { body: e.comment } : {}),
            tone:
              e.action === 'sent_back'
                ? 'negative'
                : e.action === 'locked' || e.action === 'paid'
                  ? 'positive'
                  : 'neutral',
            icon:
              e.action === 'locked' ? (
                <Lock aria-hidden="true" />
              ) : e.action === 'paid' || e.action === 'approved' || e.action === 'verified' ? (
                <CheckCircle2 aria-hidden="true" />
              ) : undefined,
          }))}
        />
      </div>
    </section>
  );
}

export { Button };
