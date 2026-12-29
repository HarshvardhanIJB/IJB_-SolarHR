'use client';

import { emptyOvertimeReason } from '@solarhr/module-period-close/client';
import {
  Avatar,
  Badge,
  Banner,
  Button,
  Card,
  EmptyState,
  Page,
  PageHeader,
  Sheet,
  SheetContent,
  Skeleton,
  Stagger,
  toast,
} from '@solarhr/ui';
import { AlertTriangle, Clock, Gauge } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { useAccess as useAttendanceAccess } from '../attendance/hooks';
import { AttendanceSectionNav } from '../attendance/section-nav';
import { ApprovalCard, ApprovalDecisionBar, type ApprovalTexts } from '../hiring/approval-card';
import {
  formatDay,
  formatMinutes,
  useCloseAccess,
  useErrorText,
  usePeriodChoice,
  usePeriodLabel,
  type OvertimeRow,
  type OvertimeStatus,
} from './hooks';
import { LoadError } from '../load-error';
import { useRunAccess } from '../payroll-run/hooks';
import { OvertimeComparison } from './overtime-comparison';
import { OvertimeRegister } from './overtime-register';
import { PeriodPicker, PeriodStatusBadge } from './period-picker';

const STATUS_TONE = {
  pending: 'accent',
  approved: 'positive',
  rejected: 'negative',
  withdrawn: 'neutral',
} as const;

/** Overtime (ATT-07): what the company policy counts from the daily records, approved by the reporting manager. */
export function OvertimePage() {
  const t = useTranslations('periodClose.overtime');
  const access = useCloseAccess();
  const choice = usePeriodChoice();
  const label = usePeriodLabel();
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const period = choice.period;
  const locale = useLocale();
  const [open, setOpen] = useState<OvertimeRow | null>(null);
  const rows = trpc.periodClose.overtime.list.useQuery(
    { periodId: period?.id ?? '00000000-0000-4000-8000-000000000000' },
    { enabled: period !== null && access.overtime, retry: false },
  );
  const status = trpc.periodClose.overtime.status.useQuery(
    { periodId: period?.id ?? '00000000-0000-4000-8000-000000000000' },
    { enabled: period !== null && access.overtime, retry: false },
  );
  const uncounted = trpc.periodClose.overtime.uncounted.useQuery(
    { periodId: period?.id ?? '00000000-0000-4000-8000-000000000000' },
    { enabled: period !== null && access.overtimeCompute, retry: false },
  );
  const attendance = useAttendanceAccess();
  const payroll = useRunAccess();
  const compute = trpc.periodClose.overtime.compute.useMutation({
    onSuccess: (r) => {
      toast({ title: t('computedToast', { submitted: r.submitted }), tone: 'positive' });
      void utils.periodClose.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const noAccess = access.ready && !access.overtime;
  const closed = period?.status === 'closed';
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={
          period
            ? [label(period.from, period.to), choice.company].filter(Boolean).join(' · ')
            : t('subtitle')
        }
        meta={period ? <PeriodStatusBadge status={period.status} /> : undefined}
        actions={
          <>
            {choice.periods.length > 0 && (
              <PeriodPicker
                periods={choice.periods}
                value={period?.id ?? null}
                onChange={choice.choose}
              />
            )}
            {access.overtimeCompute && period && !closed && (
              <Button
                variant="primary"
                leading={<Gauge />}
                loading={compute.isPending}
                onClick={() => compute.mutate({ periodId: period.id })}
                data-testid="compute-overtime"
              >
                {t('compute')}
              </Button>
            )}
          </>
        }
        tabs={<AttendanceSectionNav inHeader />}
      />
      {noAccess && (
        <EmptyState
          illustration="chart"
          title={t('noAccessTitle')}
          description={t('noAccessText')}
        />
      )}
      {!noAccess && choice.isError && <LoadError query={choice} title={errorText(choice.error)} />}
      {rows.isError && <LoadError query={rows} title={errorText(rows.error)} />}
      {(choice.loading || rows.isLoading) && !noAccess && (
        <Skeleton className="h-48" rounded="card" />
      )}
      {status.data && status.data.noShiftPeople !== null && status.data.noShiftPeople > 0 && (
        <div className="mb-4" data-testid="no-shift">
          <Banner tone="warning" title={t('noShiftTitle', { count: status.data.noShiftPeople })}>
            {t('noShiftText')}{' '}
            {attendance.rosterRead && (
              <Link
                href="/staff/attendance/rosters"
                className="text-accent-ink underline underline-offset-4"
              >
                {t('noShiftLink')}
              </Link>
            )}
          </Banner>
        </div>
      )}
      {uncounted.isError && <LoadError query={uncounted} title={errorText(uncounted.error)} />}
      {uncounted.data && uncounted.data.length > 0 && (
        <div className="mb-4" data-testid="approved-uncounted">
          <Banner tone="warning" title={t('uncountedTitle')}>
            <ul className="list-disc pl-5">
              {uncounted.data.map((u) => (
                <li key={`${u.personId}:${u.date}:${u.kind}`}>
                  {u.name}, {formatDay(u.date, locale)}: {t(`uncounted.${u.reason}`)}
                </li>
              ))}
            </ul>
          </Banner>
        </div>
      )}
      {rows.data && rows.data.length === 0 && status.data && (
        <NoOvertime status={status.data} closed={closed} />
      )}
      {rows.data && rows.data.length > 0 && (
        <>
          <p className="mb-3 text-callout text-text-2">{t('explain')}</p>
          <Stagger as="ul" className="flex flex-col gap-3" itemClassName="list-none">
            {rows.data.map((row) => (
              <OvertimeCard key={row.id} row={row} onOpen={() => setOpen(row)} />
            ))}
          </Stagger>
        </>
      )}
      {period && access.overtime && <OvertimeRegister periodId={period.id} />}
      {period && payroll.results && <OvertimeComparison periodId={period.id} />}
      {open && <OvertimeSheet row={open} onClose={() => setOpen(null)} />}
    </Page>
  );
}

/** Why the list is empty: not worked out, closed without it, or worked out and nobody had any. */
function NoOvertime({ status, closed }: { status: OvertimeStatus; closed: boolean }) {
  const t = useTranslations('periodClose.overtime');
  const locale = useLocale();
  const reason = emptyOvertimeReason({ ...status, closed });
  const ranOn = status.ranOn ? formatDay(status.ranOn, locale) : '';
  const messages = {
    computedNothing: { title: t('emptyTitle'), text: t('emptyText', { date: ranOn }) },
    closedNotComputed: { title: t('closedNotComputedTitle'), text: t('closedNotComputedText') },
    notComputed: { title: t('notComputedTitle'), text: t('notComputedText') },
    notComputedOthers: { title: t('notComputedOthersTitle'), text: t('notComputedOthersText') },
  };
  const { title, text } = messages[reason];
  return (
    <div data-testid={status.computed ? 'computed-nothing' : 'not-computed'}>
      <EmptyState illustration="chart" title={title} description={text} />
    </div>
  );
}

function OvertimeCard({ row, onOpen }: { row: OvertimeRow; onOpen: () => void }) {
  const t = useTranslations('periodClose.overtime');
  const stat = row.statutory;
  return (
    <Card
      padding="md"
      data-testid="overtime-row"
      data-name={row.personName}
      data-status={row.status}
    >
      <div className="flex flex-wrap items-center gap-3">
        <Avatar name={row.personName} size="lg" decorative />
        <div className="min-w-0 flex-1">
          <p className="text-headline">{row.personName}</p>
          <p className="num text-callout text-text-2">
            {t('counted', { time: formatMinutes(row.countedMinutes) })}
            {row.rawMinutes !== row.countedMinutes && (
              <span> · {t('beyond', { time: formatMinutes(row.rawMinutes) })}</span>
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {stat?.over && (
            <Badge tone="warning" icon={<AlertTriangle />}>
              {t('overLimit')}
            </Badge>
          )}
          <Badge tone={STATUS_TONE[row.status as keyof typeof STATUS_TONE]}>
            {t(`status.${row.status as keyof typeof STATUS_TONE}`)}
          </Badge>
          <Button size="sm" leading={<Clock />} onClick={onOpen}>
            {t('details')}
          </Button>
        </div>
      </div>
    </Card>
  );
}

function OvertimeSheet({ row, onClose }: { row: OvertimeRow; onClose: () => void }) {
  const t = useTranslations('periodClose.overtime');
  const locale = useLocale();
  const utils = trpc.useUtils();
  const stat = row.statutory;
  const texts: ApprovalTexts = {
    makerCannotApprove: t('approval.makerCannotApprove'),
    rejectTitle: t('approval.rejectTitle'),
    rejectBody: t('approval.rejectBody'),
    sendBackTitle: t('approval.sendBackTitle'),
    sendBackBody: t('approval.sendBackBody'),
  };
  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        title={row.personName}
        description={t('sheetText', { time: formatMinutes(row.countedMinutes) })}
        footer={
          row.approvalRequestId && row.status === 'pending' ? (
            <ApprovalDecisionBar
              requestId={row.approvalRequestId}
              onDecided={() => {
                void utils.periodClose.invalidate();
                onClose();
              }}
              texts={texts}
            />
          ) : undefined
        }
      >
        <div className="flex flex-col gap-5">
          <ul
            className="divide-y divide-border rounded-card border border-border bg-surface"
            data-testid="overtime-days"
          >
            {row.days.map((d) => (
              <li
                key={d.date}
                className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-callout"
              >
                <span className="num w-24 text-text-2">{formatDay(d.date, locale)}</span>
                <span className="num">
                  {t('workedOf', {
                    worked: formatMinutes(d.workedMinutes),
                    expected: formatMinutes(d.expectedMinutes),
                  })}
                </span>
                <span className="num ml-auto font-medium">
                  {d.countedMinutes > 0 ? formatMinutes(d.countedMinutes) : t('notCounted')}
                </span>
              </li>
            ))}
          </ul>
          {stat && stat.limitMinutes !== null && stat.window && stat.window !== 'not_seeded' && (
            <Banner
              tone={stat.over ? 'warning' : 'info'}
              title={stat.over ? t('limitOverTitle') : t('limitTitle')}
            >
              {t('limitText', {
                used: formatMinutes(stat.usedMinutes),
                limit: formatMinutes(stat.limitMinutes),
                window: t(`window.${stat.window}`),
              })}
            </Banner>
          )}
          {row.status === 'pending' && (
            <p className="text-callout text-text-2" data-testid="pay-effect">
              {t(`effect.${row.payRule}`)}
            </p>
          )}
          {row.approvalRequestId && (
            <ApprovalCard requestId={row.approvalRequestId} texts={texts} />
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
