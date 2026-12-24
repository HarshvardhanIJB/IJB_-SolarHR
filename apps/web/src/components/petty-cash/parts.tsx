'use client';

import { ApprovalTrail, Badge, Button, Card, Input, toast } from '@solarhr/ui';
import { Check, FileText, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import {
  STATUS_TONE,
  useDay,
  useFail,
  useMoney,
  type ApprovalView,
  type VoucherView,
} from './hooks';

export function StatusBadge({ status, prefix = '' }: { status: string; prefix?: string }) {
  const t = useTranslations('pettyCash.status');
  return <Badge tone={STATUS_TONE[status] ?? 'neutral'}>{t(`${prefix}${status}` as never)}</Badge>;
}

/** A labelled figure; `testId` lets a browser test read the amount. */
export function Fact({
  label,
  value,
  testId,
}: {
  label: string;
  value: React.ReactNode;
  testId?: string;
}) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-caption text-text-2">{label}</dt>
      <dd className="num text-headline" data-testid={testId}>
        {value}
      </dd>
    </div>
  );
}

export function Facts({ children }: { children: React.ReactNode }) {
  return <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">{children}</dl>;
}

/**
 * The approval of a record, on the record: who decides, and approve or reject for the person asked.
 * Nothing shows when the reader may not see the request.
 */
export function ApprovalPanel({
  approval,
  onDecided,
}: {
  approval: ApprovalView | null;
  onDecided: () => void;
}) {
  const t = useTranslations('pettyCash.approval');
  const fail = useFail();
  const [comment, setComment] = useState('');
  const approve = trpc.approvals.request.approve.useMutation({
    onSuccess: () => {
      toast({ title: t('approved'), tone: 'positive' });
      onDecided();
    },
    onError: fail,
  });
  const reject = trpc.approvals.request.reject.useMutation({
    onSuccess: () => {
      toast({ title: t('rejected'), tone: 'positive' });
      onDecided();
    },
    onError: fail,
  });
  if (!approval) return null;
  return (
    <Card padding="md" data-testid="approval">
      <h2 className="mb-3 text-headline">{t('title')}</h2>
      <ApprovalTrail
        label={t('trail')}
        steps={approval.steps.map((step, i) => ({
          id: String(i),
          approver: step.approvers.join(', ') || t('approverTbd'),
          role: step.name,
          state:
            step.status === 'approved'
              ? ('approved' as const)
              : step.status === 'rejected'
                ? ('rejected' as const)
                : step.status === 'active'
                  ? ('pending' as const)
                  : ('waiting' as const),
          stateLabel: t(`step.${step.status}` as never),
        }))}
      />
      {approval.canDecide && (
        <div className="mt-4 flex flex-col gap-2">
          <Input
            aria-label={t('comment')}
            placeholder={t('commentPlaceholder')}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            <Button
              variant="primary"
              leading={<Check />}
              loading={approve.isPending}
              onClick={() => approve.mutate({ id: approval.id, ...(comment ? { comment } : {}) })}
            >
              {t('approve')}
            </Button>
            <Button
              variant="destructive"
              leading={<X />}
              disabled={comment.trim().length < 3}
              loading={reject.isPending}
              onClick={() => reject.mutate({ id: approval.id, comment })}
            >
              {t('reject')}
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}

/** A bill behind a voucher or draft: opened with a short-lived link. */
export function BillButton({ voucherId, draftId }: { voucherId?: string; draftId?: string }) {
  const t = useTranslations('pettyCash.common');
  const fail = useFail();
  const download = trpc.pettyCash.vouchers.download.useMutation({
    onSuccess: (ticket) => {
      window.open(ticket.url, '_blank', 'noopener');
    },
    onError: fail,
  });
  return (
    <Button
      leading={<FileText />}
      loading={download.isPending}
      onClick={() => download.mutate({ voucherId, draftId })}
    >
      {t('openBill')}
    </Button>
  );
}

/** Vouchers as a list that reads at 360 px: number, who, what, in or out, and the balance after. */
export function VoucherList({ vouchers, label }: { vouchers: VoucherView[]; label: string }) {
  const t = useTranslations('pettyCash.record');
  const sources = useTranslations('pettyCash.sources');
  const money = useMoney();
  const day = useDay();
  return (
    <ul aria-label={label} className="flex flex-col divide-y divide-border">
      {vouchers.map((v) => (
        <li key={v.id} data-testid="voucher-row" data-label={v.label}>
          <Link
            href={`/staff/petty-cash/vouchers/${v.id}`}
            className="flex items-start justify-between gap-3 py-3 focus-visible:outline-2"
          >
            <span className="flex min-w-0 flex-col">
              <span className="truncate text-callout">{v.party}</span>
              <span className="text-caption text-text-2">{v.purpose}</span>
              <span className="num text-caption text-text-2">
                {v.label}
                {v.source !== 'manual' ? ` · ${sources(v.source as never)}` : ''}
                {v.txnDate !== v.postingDate ? ` · ${t('dated', { day: day(v.txnDate) })}` : ''}
              </span>
              {v.reversedBy && (
                <span className="text-caption text-text-2">
                  {t('cancelled', { label: v.reversedBy })}
                </span>
              )}
              {v.reverses && (
                <span className="text-caption text-text-2">
                  {t('cancels', { label: v.reverses })}
                </span>
              )}
            </span>
            <span className="num flex shrink-0 flex-col items-end">
              <span className="text-callout" data-testid="voucher-amount">
                {v.type === 'receipt' ? '+' : '−'}
                {money(v.amountPaise)}
              </span>
              <span className="text-caption text-text-2">{money(v.balanceAfterPaise)}</span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
