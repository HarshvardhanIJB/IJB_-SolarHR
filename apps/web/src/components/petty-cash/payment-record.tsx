'use client';

import { Banner, Button, Card, Field, Input, toast } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { PlaceNote, ReadingNote } from '../expenses/bill-photo';
import { useDay, useFail, useMoney } from './hooks';
import { ApprovalPanel, BillButton, Fact, Facts, StatusBadge } from './parts';
import { RecordShell } from './record-shell';

/** A payment waiting to be posted: what its approver reads, and where its custodian posts it. */
export function PaymentRecord({ draftId }: { draftId: string }) {
  const t = useTranslations('pettyCash.payment');
  const v = useTranslations('pettyCash.voucher');
  const form = useTranslations('pettyCash.voucherForm');
  const c = useTranslations('pettyCash.common');
  const money = useMoney();
  const day = useDay();
  const fail = useFail();
  const router = useRouter();
  const utils = trpc.useUtils();
  /** Set when posting found the bill already paid: it goes on only with a reason. */
  const [found, setFound] = useState<{ source: string; match: string; ref: string }[]>([]);
  const [reason, setReason] = useState('');
  const draft = trpc.pettyCash.vouchers.draft.useQuery({ id: draftId }, { retry: false });
  const refresh = () => void utils.pettyCash.vouchers.draft.invalidate({ id: draftId });
  const post = trpc.pettyCash.vouchers.post.useMutation({
    onSuccess: (result) => {
      if (result.status === 'posted') {
        toast({ title: form('posted', { label: result.label }), tone: 'positive' });
        router.push(`/staff/petty-cash/vouchers/${result.voucherId}`);
      } else if (result.status === 'needs_reason') {
        // Found only now (an approved payment cannot be edited): the reason is given here.
        setFound(result.flags);
      } else {
        toast({ title: form('sentForApproval'), tone: 'info' });
        refresh();
      }
    },
    onError: fail,
  });
  return (
    <RecordShell
      query={draft}
      title={t('title')}
      subtitle={(d) => `${d.float.code} · ${d.float.name}`}
      back={(d) => ({ href: `/staff/petty-cash/${d.float.id}`, label: c('backFloat') })}
      meta={(d) => <StatusBadge status={d.draft.status} />}
    >
      {(d) => (
        <>
          {BigInt(d.draft.amountPaise) > BigInt(d.voucherLimitPaise) && (
            <Banner tone="info" title={t('overLimit', { limit: money(d.voucherLimitPaise) })} />
          )}
          {d.draft.flags.map((flag) => (
            <Banner key={`${flag.source}:${flag.ref}`} tone="warning" title={t('flagTitle')}>
              {t(`flag_${flag.source}_${flag.match}` as 'flag_expense_file', { ref: flag.ref })}
            </Banner>
          ))}
          <Card padding="md">
            <Facts>
              <Fact label={c('amount')} value={money(d.draft.amountPaise)} testId="amount" />
              <Fact label={c('balance')} value={money(d.float.balancePaise)} />
              <Fact label={c('custodian')} value={d.float.custodian} />
              <Fact label={v('party')} value={d.draft.party} />
              <Fact label={v('purpose')} value={d.draft.purpose} />
              <Fact label={v('category')} value={d.draft.category} />
              <Fact label={v('dated')} value={day(d.draft.txnDate)} />
              {d.draft.billNumber && <Fact label={v('billNumber')} value={d.draft.billNumber} />}
              {d.draft.duplicateReason && (
                <Fact label={t('duplicateReason')} value={d.draft.duplicateReason} />
              )}
            </Facts>
            <ReadingNote photo={d.photo} />
            <PlaceNote place={d.photo?.location} />
            <div className="mt-4">
              {d.draft.hasBill ? (
                <BillButton draftId={d.draft.id} />
              ) : (
                <p className="text-caption text-text-2">{c('noBill')}</p>
              )}
            </div>
          </Card>
          {d.canPost && found.length > 0 && (
            <div className="flex flex-col gap-3" data-testid="petty-duplicate">
              <Banner tone="warning" title={form('duplicateTitle')}>
                <ul>
                  {found.map((flag) => (
                    <li key={`${flag.source}:${flag.ref}`}>
                      {t(`flag_${flag.source}_${flag.match}` as 'flag_expense_file', {
                        ref: flag.ref,
                      })}
                    </li>
                  ))}
                </ul>
              </Banner>
              <Field label={form('duplicateReason')} hint={form('duplicateHint')} required>
                <Input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
              </Field>
            </div>
          )}
          {d.canPost && (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="primary"
                loading={post.isPending}
                disabled={found.length > 0 && reason.trim().length < 5}
                onClick={() =>
                  post.mutate({
                    draftId,
                    ...(found.length > 0 ? { duplicateReason: reason } : {}),
                  })
                }
              >
                {t('post')}
              </Button>
              {d.draft.status === 'draft' && (
                <Button asChild>
                  <Link href={`/staff/petty-cash/${d.float.id}/new?draft=${d.draft.id}`}>
                    {t('edit')}
                  </Link>
                </Button>
              )}
            </div>
          )}
          <ApprovalPanel approval={d.approval} onDecided={refresh} />
        </>
      )}
    </RecordShell>
  );
}
