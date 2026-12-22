'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  DescriptionList,
  PageSkeleton,
  RecordPage,
  TabPanel,
} from '@solarhr/ui';
import { ArrowRightLeft, Banknote } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { ApprovalPanel } from '../org/approval-panel';
import { dayText, monthText, useMoney } from './hooks';
import { ChangeSheet, PayoutSheet } from './record-sheets';
import { ScheduleTable } from './schedule-table';
import { LoanStatusBadge } from './status';

/**
 * One loan or advance: the figures, the schedule with what payroll took each month, everything
 * recovered, and the requests to pause, close early or write off. `base` is where the list lives.
 */
export function LoanRecord({ loanId, base }: { loanId: string; base: 'me' | 'staff' }) {
  const t = useTranslations('loans.record');
  const say = t as unknown as (key: string, values?: Record<string, string | number>) => string;
  const money = useMoney();
  const loan = trpc.loans.get.useQuery({ loanId }, { retry: false, refetchOnWindowFocus: false });
  const utils = trpc.useUtils();
  const reload = () => void utils.loans.invalidate();
  const [paying, setPaying] = useState(false);
  const [changing, setChanging] = useState(false);

  if (loan.isLoadingError) {
    return (
      <div className="p-6">
        <LoadError query={loan} />
      </div>
    );
  }
  if (!loan.data) return <PageSkeleton kind="record" label={t('loading')} />;
  const l = loan.data;
  const carried = BigInt(l.carriedPaise);
  const listHref = base === 'me' ? '/staff/me/loans' : '/staff/loans';

  const details = [
    { label: t('person'), value: l.personName + (l.employeeCode ? ` (${l.employeeCode})` : '') },
    { label: t('kindLabel'), value: t(`kind.${l.kind}` as never) },
    { label: t('purpose'), value: l.purpose },
    {
      label: t('principal'),
      value: (
        <span className="num" data-testid="principal">
          {money(l.principalPaise)}
        </span>
      ),
    },
    {
      label: t('outstanding'),
      value: (
        <span className="num" data-testid="outstanding">
          {money(l.outstandingPaise)}
        </span>
      ),
    },
    { label: t('instalments'), value: String(l.instalmentCount) },
    { label: t('start'), value: monthText(l.startMonth) },
    ...(l.plannedEndMonth && l.status !== 'closed'
      ? [
          {
            label: t('ends'),
            value: (
              <span data-testid="end-month">
                {l.expectedEndMonth === null
                  ? t('endsLater', { planned: monthText(l.plannedEndMonth) })
                  : l.expectedEndMonth === l.plannedEndMonth
                    ? monthText(l.plannedEndMonth)
                    : t('endsMoved', {
                        month: monthText(l.expectedEndMonth),
                        planned: monthText(l.plannedEndMonth),
                      })}
              </span>
            ),
          },
        ]
      : []),
    ...(l.disbursedOn
      ? [
          {
            label: t('paidOut'),
            value: `${dayText(l.disbursedOn)}${l.disbursementReference ? ` · ${l.disbursementReference}` : ''}`,
          },
        ]
      : []),
    ...(l.closedOn
      ? [
          {
            label: t('closed'),
            value: `${dayText(l.closedOn)}${l.closeReason ? ` · ${t(`closeReason.${l.closeReason}` as never)}` : ''}`,
          },
        ]
      : []),
  ];

  return (
    <>
      <RecordPage
        notice={loan.isError ? <LoadError query={loan} /> : undefined}
        header={{
          title: l.serial,
          subtitle: l.personName,
          back: { href: listHref, label: t('back') },
          meta: <LoanStatusBadge status={l.status} />,
          actions: (
            <>
              {l.can.disburse && (
                <Button
                  variant="primary"
                  leading={<Banknote />}
                  onClick={() => setPaying(true)}
                  data-testid="record-payout"
                >
                  {t('recordPayout')}
                </Button>
              )}
              {l.can.requestChange && (
                <Button
                  leading={<ArrowRightLeft />}
                  onClick={() => setChanging(true)}
                  data-testid="request-change"
                >
                  {t('requestChange')}
                </Button>
              )}
            </>
          ),
        }}
        tabs={[
          { value: 'schedule', label: t('tabSchedule'), count: l.instalments.length },
          { value: 'recoveries', label: t('tabRecoveries'), count: l.recoveries.length },
          { value: 'changes', label: t('tabChanges'), count: l.changes.length },
        ]}
        aside={
          <Card padding="md">
            <h2 className="mb-3 text-headline">{t('details')}</h2>
            <DescriptionList items={details} columns={1} />
          </Card>
        }
      >
        <TabPanel value="schedule">
          <div className="flex flex-col gap-4">
            {l.status === 'requested' && (
              <Banner tone="info" title={t('waitingTitle')}>
                {t('waitingText')}
              </Banner>
            )}
            {/* Decided here: the inbox sends the approver to this record. */}
            {l.status === 'requested' && l.approvalRequestId && (
              <ApprovalPanel requestId={l.approvalRequestId} onDecided={reload} />
            )}
            {l.changes
              .filter((c) => c.status === 'pending' && c.approvalRequestId)
              .map((c) => (
                <div key={c.id} className="flex flex-col gap-2">
                  <Banner
                    tone="info"
                    title={say(`changeKind.${c.kind}`, { months: c.months ?? 0 })}
                  >
                    {c.reason}
                  </Banner>
                  <ApprovalPanel requestId={c.approvalRequestId!} onDecided={reload} />
                </div>
              ))}
            {l.status === 'approved' && (
              <Banner tone="info" title={t('approvedTitle')}>
                {t('approvedText')}
              </Banner>
            )}
            {carried > 0n && (
              <Banner tone="warning" title={t('carriedTitle', { amount: money(carried) })}>
                {t('carriedText')}
              </Banner>
            )}
            <ScheduleTable rows={l.instalments} />
          </div>
        </TabPanel>
        <TabPanel value="recoveries">
          {l.recoveries.length === 0 ? (
            <p className="text-callout text-text-2" data-testid="no-recoveries">
              {t('noRecoveries')}
            </p>
          ) : (
            <div className="flex flex-col gap-2" data-testid="recoveries">
              {l.recoveries.map((r) => (
                <Card key={r.id} padding="md" data-testid="recovery-row">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-headline">{t(`recoveryKind.${r.kind}` as never)}</p>
                      <p className="text-callout text-text-2">{dayText(r.onDate)}</p>
                    </div>
                    <p className="num shrink-0 text-headline">{money(r.amountPaise)}</p>
                  </div>
                </Card>
              ))}
            </div>
          )}
        </TabPanel>
        <TabPanel value="changes">
          {l.changes.length === 0 ? (
            <p className="text-callout text-text-2" data-testid="no-changes">
              {t('noChanges')}
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              {l.changes.map((c) => (
                <Card key={c.id} padding="md" data-testid="change-row">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-headline">
                      {say(`changeKind.${c.kind}`, { months: c.months ?? 0 })}
                    </p>
                    <Badge
                      tone={
                        c.status === 'approved'
                          ? 'positive'
                          : c.status === 'rejected'
                            ? 'negative'
                            : c.status === 'pending'
                              ? 'warning'
                              : 'neutral'
                      }
                      icon={false}
                    >
                      {t(`changeStatus.${c.status}` as never)}
                    </Badge>
                  </div>
                  <p className="mt-1 text-callout text-text-2">{c.reason}</p>
                  {c.reference && (
                    <p className="text-caption text-text-2">
                      {t('reference', { text: c.reference })}
                    </p>
                  )}
                  {c.settledPaise && (
                    <p className="num text-callout">
                      {t('settled', { amount: money(c.settledPaise) })}
                    </p>
                  )}
                </Card>
              ))}
            </div>
          )}
        </TabPanel>
      </RecordPage>
      {l.can.disburse && (
        <PayoutSheet loanId={loanId} open={paying} onClose={() => setPaying(false)} />
      )}
      {l.can.requestChange && (
        <ChangeSheet loanId={loanId} open={changing} onClose={() => setChanging(false)} />
      )}
    </>
  );
}
