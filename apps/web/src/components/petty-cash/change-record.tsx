'use client';

import { Button, Card, toast, ConfirmDialog } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { useFail, useMoney, type ChangeDetail } from './hooks';
import { ApprovalPanel, Fact, Facts, StatusBadge } from './parts';
import { RecordShell } from './record-shell';
import { useAsk } from '../use-ask';

/** A change to a float or the limits: before and after, the count of a handover, the decision. */
export function ChangeRecord({ changeId }: { changeId: string }) {
  const t = useTranslations('pettyCash.change');
  const kinds = useTranslations('pettyCash.kinds');
  const c = useTranslations('pettyCash.common');
  const form = useTranslations('pettyCash.dayForm');
  const fail = useFail();
  const utils = trpc.useUtils();
  const query = trpc.pettyCash.changes.get.useQuery({ id: changeId }, { retry: false });
  const refresh = () => void utils.pettyCash.changes.get.invalidate({ id: changeId });
  const done = (title: string) => ({
    onSuccess: () => {
      toast({ title, tone: 'positive' as const });
      refresh();
    },
    onError: fail,
  });
  const sign = trpc.pettyCash.handovers.sign.useMutation(done(t('signedToast')));
  const withdraw = trpc.pettyCash.handovers.cancel.useMutation(done(t('withdrawn')));
  const receive = trpc.pettyCash.floats.receive.useMutation(done(t('receive')));
  const kind = query.data?.change.kind;
  const withdrawing = useAsk<true>();
  return (
    <RecordShell
      query={query}
      title={kind ? kinds(kind as never) : t('title')}
      subtitle={(d) =>
        d.change.floatCode ? `${d.change.floatCode} · ${d.change.floatName}` : c('back')
      }
      back={(d) =>
        d.change.floatId
          ? { href: `/staff/petty-cash/${d.change.floatId}`, label: c('backFloat') }
          : { href: '/staff/petty-cash/settings', label: c('back') }
      }
      meta={(d) => <StatusBadge status={d.change.status} />}
    >
      {(d) => (
        <>
          <ChangeFacts change={d.change} />
          {d.change.count && (
            <Card padding="md">
              <h2 className="mb-3 text-headline">{t('countTitle')}</h2>
              <ChangeCount change={d.change} book={form('book')} />
              <div className="mt-4">
                <Facts>
                  <Fact
                    label={`${t('outgoing')} · ${d.change.currentCustodian ?? ''}`}
                    value={
                      d.change.outgoingAbsent
                        ? t('cannotSign')
                        : d.change.outgoingSigned
                          ? t('signed')
                          : t('notSigned')
                    }
                    testId="outgoing-signed"
                  />
                  <Fact
                    label={`${t('incoming')} · ${d.change.proposedCustodian ?? ''}`}
                    value={d.change.incomingSigned ? t('signed') : t('notSigned')}
                    testId="incoming-signed"
                  />
                </Facts>
              </div>
            </Card>
          )}
          <div className="flex flex-wrap gap-2">
            {d.canSign && (
              <Button
                variant="primary"
                loading={sign.isPending}
                onClick={() => sign.mutate({ changeId })}
              >
                {t('sign')}
              </Button>
            )}
            {d.canReceive && (
              <Button
                variant="primary"
                loading={receive.isPending}
                onClick={() => receive.mutate({ changeId })}
              >
                {t('receive')}
              </Button>
            )}
            {d.canWithdraw && (
              <Button loading={withdraw.isPending} onClick={() => withdrawing.ask(true)}>
                {t('withdraw')}
              </Button>
            )}
          </div>
          <ApprovalPanel approval={d.approval} onDecided={refresh} />
          <ConfirmDialog
            open={withdrawing.asked !== null}
            onOpenChange={withdrawing.onOpenChange}
            title={t('withdrawTitle')}
            description={t('withdrawText')}
            confirmLabel={t('withdraw')}
            destructive
            onConfirm={() => withdraw.mutate({ changeId })}
          />
        </>
      )}
    </RecordShell>
  );
}

function ChangeCount({ change, book }: { change: ChangeDetail['change']; book: string }) {
  const t = useTranslations('pettyCash.dayForm');
  const c = useTranslations('pettyCash.common');
  const money = useMoney();
  const count = change.count!;
  return (
    <>
      <Facts>
        <Fact label={book} value={money(count.bookPaise)} testId="book" />
        <Fact label={t('counted')} value={money(count.countedPaise)} testId="counted" />
        <Fact label={t('difference')} value={money(count.variancePaise)} testId="difference" />
      </Facts>
      {change.reason && (
        <p className="mt-3 text-callout">
          {c('reason')}: {change.reason}
        </p>
      )}
    </>
  );
}

function ChangeFacts({ change }: { change: ChangeDetail['change'] }) {
  const t = useTranslations('pettyCash.change');
  const c = useTranslations('pettyCash.common');
  const money = useMoney();
  const s = change.settings;
  const yes = (value: boolean) => (value ? t('yes') : t('no'));
  const arrow = (from: string, to: string) => `${from} → ${to}`;
  return (
    <Card padding="md">
      <Facts>
        <Fact label={t('requestedBy')} value={change.requestedBy} />
        {change.decidedBy && <Fact label={t('decidedBy')} value={change.decidedBy} />}
        {(change.kind === 'open' || change.kind === 'handover') && (
          <Fact label={c('custodian')} value={change.proposedCustodian ?? ''} testId="custodian" />
        )}
        {change.proposedLimitPaise && (
          <Fact
            label={c('limit')}
            testId="limit"
            value={
              change.currentLimitPaise
                ? arrow(money(change.currentLimitPaise), money(change.proposedLimitPaise))
                : money(change.proposedLimitPaise)
            }
          />
        )}
        {change.kind === 'open' && (
          <Fact label={t('opening')} value={money(change.amountPaise)} testId="amount" />
        )}
        {change.kind === 'call_off' && (
          <Fact label={t('calledOff')} value={money(change.amountPaise)} testId="amount" />
        )}
        {change.kind === 'topup' && (
          <Fact label={t('topUp')} value={money(change.amountPaise)} testId="amount" />
        )}
        {change.voucher && (
          <Fact
            label={t('voucher')}
            testId="amount"
            value={`${change.voucher.label} · ${change.voucher.party} · ${money(change.voucher.amountPaise)}`}
          />
        )}
        {s && (
          <>
            <Fact
              label={t('voucherLimit')}
              value={arrow(money(s.voucherLimitPaise.from), money(s.voucherLimitPaise.to))}
            />
            <Fact
              label={t('varianceReview')}
              value={arrow(money(s.varianceReviewPaise.from), money(s.varianceReviewPaise.to))}
            />
            <Fact
              label={t('backdate')}
              value={arrow(String(s.backdateLimitDays.from), String(s.backdateLimitDays.to))}
            />
            <Fact
              label={t('duplicate')}
              value={arrow(yes(s.duplicateNeedsApproval.from), yes(s.duplicateNeedsApproval.to))}
            />
          </>
        )}
      </Facts>
      {change.reason && !change.count && (
        <p className="mt-4 text-callout">
          {c('reason')}: {change.reason}
        </p>
      )}
    </Card>
  );
}
