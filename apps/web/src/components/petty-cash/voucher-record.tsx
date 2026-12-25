'use client';

import { Banner, Button, Card, Field, Input, toast } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { useDay, useFail, useMoney } from './hooks';
import { PlaceNote, ReadingNote } from '../expenses/bill-photo';
import { BillButton, Fact, Facts } from './parts';
import { RecordShell } from './record-shell';

/** One posted voucher. It is never edited; it can only be cancelled by another one. */
export function VoucherRecord({ voucherId }: { voucherId: string }) {
  const t = useTranslations('pettyCash.voucher');
  const c = useTranslations('pettyCash.common');
  const types = useTranslations('pettyCash.types');
  const flags = useTranslations('pettyCash.payment');
  const money = useMoney();
  const day = useDay();
  const fail = useFail();
  const utils = trpc.useUtils();
  const voucher = trpc.pettyCash.vouchers.get.useQuery({ id: voucherId }, { retry: false });
  const [reason, setReason] = useState('');
  const cancel = trpc.pettyCash.vouchers.cancel.useMutation({
    onSuccess: () => {
      toast({ title: t('cancelSent'), tone: 'positive' });
      setReason('');
      void utils.pettyCash.vouchers.get.invalidate({ id: voucherId });
    },
    onError: fail,
  });
  return (
    <RecordShell
      query={voucher}
      title={voucher.data ? t('title', { label: voucher.data.label }) : c('back')}
      subtitle={(v) => `${v.floatName} · ${types(v.type as never)}`}
      back={(v) => ({ href: `/staff/petty-cash/${v.floatId}`, label: c('backFloat') })}
    >
      {(v) => (
        <>
          {v.reversedBy && (
            <Banner tone="warning" title={t('cancelledBy', { label: v.reversedBy })} />
          )}
          {v.reverses && (
            <Banner
              tone="info"
              title={t('cancels', { label: v.reverses, reason: v.reason ?? '' })}
            />
          )}
          {v.cancelPending && <Banner tone="info" title={t('cancelPending')} />}
          {v.flags.map((flag) => (
            <Banner key={`${flag.source}:${flag.ref}`} tone="warning" title={flags('flagTitle')}>
              {flags(`flag_${flag.source}_${flag.match}` as 'flag_expense_file', { ref: flag.ref })}
            </Banner>
          ))}
          <Card padding="md">
            <Facts>
              <Fact label={c('amount')} value={money(v.amountPaise)} testId="amount" />
              <Fact label={t('balanceAfter')} value={money(v.balanceAfterPaise)} />
              <Fact label={t('posted')} value={day(v.postingDate)} />
              <Fact label={t('dated')} value={day(v.txnDate)} />
              <Fact label={t('party')} value={v.party} />
              <Fact label={t('purpose')} value={v.purpose} />
              {v.category && <Fact label={t('category')} value={v.category} />}
              {v.billNumber && <Fact label={t('billNumber')} value={v.billNumber} />}
            </Facts>
            <ReadingNote photo={v.photo} />
            <PlaceNote place={v.photo?.location} />
            <div className="mt-4">
              {v.hasBill ? (
                <BillButton voucherId={v.id} />
              ) : (
                <p className="text-caption text-text-2">{c('noBill')}</p>
              )}
            </div>
          </Card>
          {v.canCancel && (
            <Card padding="md">
              <h2 className="text-headline">{t('cancel')}</h2>
              <p className="mt-1 text-callout text-text-2">{t('cancelText')}</p>
              <form
                className="mt-3 flex flex-col gap-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  cancel.mutate({ voucherId, reason });
                }}
              >
                <Field label={t('cancelReason')} required>
                  <Input
                    value={reason}
                    maxLength={300}
                    onChange={(e) => setReason(e.target.value)}
                  />
                </Field>
                <div>
                  <Button
                    type="submit"
                    variant="destructive"
                    disabled={reason.trim().length < 5}
                    loading={cancel.isPending}
                  >
                    {t('cancelSend')}
                  </Button>
                </div>
              </form>
            </Card>
          )}
        </>
      )}
    </RecordShell>
  );
}
