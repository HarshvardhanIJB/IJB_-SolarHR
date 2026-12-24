'use client';

import {
  Banner,
  Button,
  Card,
  Dialog,
  DialogContent,
  EmptyState,
  Field,
  Input,
  MoneyInput,
  PageSkeleton,
  RecordPage,
  TabPanel,
  toast,
} from '@solarhr/ui';
import {
  ArrowRightLeft,
  Banknote,
  Calculator,
  Download,
  Plus,
  RefreshCw,
  SlidersHorizontal,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { saveWorkbook, useDay, useErrorText, useFail, useMoney, type FloatDetail } from './hooks';
import { Fact, Facts, StatusBadge, VoucherList } from './parts';

/** One float: today's cash book, what waits on it and the days already closed. */
export function FloatRecord({ floatId }: { floatId: string }) {
  const t = useTranslations('pettyCash.record');
  const c = useTranslations('pettyCash.common');
  const money = useMoney();
  const day = useDay();
  const errorText = useErrorText();
  const fail = useFail();
  const utils = trpc.useUtils();
  const detail = trpc.pettyCash.floats.get.useQuery({ id: floatId }, { retry: false });
  const [dialog, setDialog] = useState<'topup' | 'limit' | null>(null);
  const [calling, setCalling] = useState<CallOffTarget | null>(null);
  const refresh = () => {
    void utils.pettyCash.floats.get.invalidate({ id: floatId });
    void utils.pettyCash.floats.list.invalidate();
  };
  const replenish = trpc.pettyCash.replenishments.request.useMutation({
    onSuccess: () => {
      toast({ title: t('sent'), tone: 'positive' });
      refresh();
    },
    onError: fail,
  });
  const receiveCash = trpc.pettyCash.floats.receive.useMutation({
    onSuccess: (result) => {
      toast({ title: t('received', { label: result.label }), tone: 'positive' });
      refresh();
    },
    onError: fail,
  });
  const receiveReplenishment = trpc.pettyCash.replenishments.receive.useMutation({
    onSuccess: (result) => {
      toast({ title: t('received', { label: result.label }), tone: 'positive' });
      refresh();
    },
    onError: fail,
  });
  const cashBook = trpc.pettyCash.export.cashBook.useMutation({
    onSuccess: (file) => saveWorkbook(file.base64, file.fileName),
    onError: fail,
  });

  if (detail.isLoading) return <PageSkeleton kind="record" label={c('back')} />;
  if (!detail.data) {
    return <LoadError query={detail} title={errorText(detail.error)} />;
  }
  const data = detail.data;
  const float = data.float;
  const active = float.status === 'active';

  return (
    <RecordPage
      notice={detail.isError ? <LoadError query={detail} /> : undefined}
      header={{
        title: float.name,
        subtitle: `${float.code} · ${float.entity} · ${float.location}`,
        back: { href: '/staff/petty-cash', label: c('back') },
        meta: <StatusBadge status={float.status} prefix="float_" />,
        actions: (
          <>
            {data.canRecord && (
              <Button asChild variant="primary" leading={<Plus />}>
                <Link href={`/staff/petty-cash/${float.id}/new`}>{t('newVoucher')}</Link>
              </Button>
            )}
            {data.canRecord && data.day && (
              <Button asChild leading={<Calculator />}>
                <Link href={`/staff/petty-cash/${float.id}/close`}>{t('closeDay')}</Link>
              </Button>
            )}
            {active &&
              (data.canRecord || data.canManage) &&
              !data.replenishment &&
              data.unclaimed.amountPaise !== '0' && (
                <Button
                  leading={<RefreshCw />}
                  loading={replenish.isPending}
                  onClick={() => replenish.mutate({ floatId })}
                >
                  {t('replenish')}
                </Button>
              )}
            {active && (data.canRecord || data.canManage) && (
              <Button asChild leading={<ArrowRightLeft />}>
                <Link href={`/staff/petty-cash/${float.id}/handover`}>{t('handover')}</Link>
              </Button>
            )}
            {active && data.canManage && (
              <>
                <Button leading={<Banknote />} onClick={() => setDialog('topup')}>
                  {t('topUp')}
                </Button>
                <Button leading={<SlidersHorizontal />} onClick={() => setDialog('limit')}>
                  {t('changeLimit')}
                </Button>
              </>
            )}
          </>
        ),
      }}
      tabs={[
        { value: 'today', label: t('tabToday') },
        {
          value: 'waiting',
          label: t('tabWaiting'),
          count: data.changes.length + data.drafts.length + (data.replenishment ? 1 : 0),
        },
        { value: 'days', label: t('tabDays') },
      ]}
      aside={
        <Card padding="md">
          <Facts>
            <Fact label={c('balance')} value={money(float.balancePaise)} testId="balance" />
            <Fact label={c('limit')} value={money(float.limitPaise)} />
            <Fact label={c('custodian')} value={float.custodian} />
          </Facts>
          {data.canExport && (
            <div className="mt-4">
              <Button
                leading={<Download />}
                loading={cashBook.isPending}
                onClick={() => cashBook.mutate({ floatId, from: data.yearStart, to: data.today })}
              >
                {t('export')}
              </Button>
            </div>
          )}
        </Card>
      }
    >
      <TabPanel value="today">
        <div className="flex flex-col gap-4">
          {data.canRecord && data.earlierOpenDay && (
            <Banner tone="warning" title={t('earlierOpen', { day: day(data.earlierOpenDay) })} />
          )}
          {data.canRecord && data.lastClosedDay === data.today && (
            <Banner tone="info" title={t('dayDone')} />
          )}
          <h2 className="text-title-3">{t('bookTitle', { day: day(data.bookDay) })}</h2>
          {data.day && (
            <Facts>
              <Fact label={t('opening')} value={money(data.day.openingPaise)} testId="opening" />
              <Fact label={t('receipts')} value={money(data.day.receiptsPaise)} testId="receipts" />
              <Fact label={t('payments')} value={money(data.day.paymentsPaise)} testId="payments" />
              <Fact label={t('closing')} value={money(data.day.closingPaise)} testId="closing" />
            </Facts>
          )}
          {data.vouchers.length === 0 ? (
            <EmptyState compact title={t('noVouchers')} />
          ) : (
            <Card padding="md">
              <VoucherList
                vouchers={data.vouchers}
                label={t('bookTitle', { day: day(data.bookDay) })}
              />
            </Card>
          )}
        </div>
      </TabPanel>
      <TabPanel value="waiting">
        <Waiting
          data={data}
          onReceiveCash={(changeId) => receiveCash.mutate({ changeId })}
          onReceiveReplenishment={(id) => receiveReplenishment.mutate({ id })}
          onCallOff={setCalling}
          busy={receiveCash.isPending || receiveReplenishment.isPending}
        />
      </TabPanel>
      <TabPanel value="days">
        {data.closes.length === 0 ? (
          <EmptyState compact title={t('noCloses')} />
        ) : (
          <Card padding="md">
            <ul aria-label={t('tabDays')} className="flex flex-col divide-y divide-border">
              {data.closes.map((close) => (
                <li key={close.id} data-testid="close-row">
                  <Link
                    href={`/staff/petty-cash/days/${close.id}`}
                    className="flex items-center justify-between gap-3 py-3 focus-visible:outline-2"
                  >
                    <span className="flex flex-col">
                      <span className="text-callout">{day(close.day)}</span>
                      <span className="num text-caption text-text-2">
                        {t('counted')} {money(close.countedPaise)} · {t('difference')}{' '}
                        {money(close.variancePaise)}
                      </span>
                    </span>
                    {close.reviewStatus !== 'none' && (
                      <StatusBadge status={close.reviewStatus} prefix="review_" />
                    )}
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </TabPanel>
      <CallOffDialog
        floatId={floatId}
        target={calling}
        onClose={() => setCalling(null)}
        onSent={refresh}
      />
      <ChangeDialog
        kind={dialog}
        floatId={floatId}
        onClose={() => setDialog(null)}
        onSent={refresh}
      />
    </RecordPage>
  );
}

function Waiting({
  data,
  onReceiveCash,
  onReceiveReplenishment,
  onCallOff,
  busy,
}: {
  data: FloatDetail;
  onReceiveCash: (changeId: string) => void;
  onReceiveReplenishment: (id: string) => void;
  onCallOff: (target: CallOffTarget) => void;
  busy: boolean;
}) {
  const t = useTranslations('pettyCash.record');
  const kinds = useTranslations('pettyCash.kinds');
  const money = useMoney();
  const rep = data.replenishment;
  const nothing = data.changes.length === 0 && data.drafts.length === 0 && !rep;
  if (nothing) return <EmptyState compact title={t('nothingWaiting')} />;
  const row = 'flex flex-wrap items-center justify-between gap-3 py-3';
  return (
    <Card padding="md">
      <ul aria-label={t('waitingTitle')} className="flex flex-col divide-y divide-border">
        {data.changes.map((change) => (
          <li key={change.id} className={row} data-testid="waiting-change">
            <span className="flex flex-col">
              <span className="text-callout">{kinds(change.kind as never)}</span>
              <span className="num text-caption text-text-2">
                {change.amountPaise ? money(change.amountPaise) : ''}
              </span>
            </span>
            <span className="flex flex-wrap items-center gap-2">
              <StatusBadge status={change.status} />
              {change.status === 'approved' && data.canRecord ? (
                <Button variant="primary" loading={busy} onClick={() => onReceiveCash(change.id)}>
                  {t('receive')}
                </Button>
              ) : (
                <Button asChild>
                  <Link href={`/staff/petty-cash/changes/${change.id}`}>{t('view')}</Link>
                </Button>
              )}
              {data.callOffChanges.includes(change.id) && (
                <Button onClick={() => onCallOff({ changeId: change.id })}>{t('callOff')}</Button>
              )}
            </span>
          </li>
        ))}
        {data.drafts.map((draft) => (
          <li key={draft.id} className={row} data-testid="waiting-draft">
            <span className="flex flex-col">
              <span className="text-callout">{draft.party}</span>
              <span className="num text-caption text-text-2">
                {money(draft.amountPaise)} · {draft.purpose}
              </span>
            </span>
            <span className="flex flex-wrap items-center gap-2">
              <StatusBadge status={draft.status} />
              <Button asChild>
                <Link
                  href={
                    draft.status === 'draft' && data.canRecord
                      ? `/staff/petty-cash/${data.float.id}/new?draft=${draft.id}`
                      : `/staff/petty-cash/payments/${draft.id}`
                  }
                >
                  {draft.status === 'draft' && data.canRecord ? t('continue') : t('view')}
                </Link>
              </Button>
            </span>
          </li>
        ))}
        {rep && (
          <li className={row} data-testid="waiting-replenishment">
            <span className="flex flex-col">
              <span className="text-callout">{t('replenishmentTitle')}</span>
              <span className="num text-caption text-text-2">{money(rep.amountPaise)}</span>
            </span>
            <span className="flex flex-wrap items-center gap-2">
              <StatusBadge status={rep.status} />
              {rep.status === 'approved' && data.canRecord && (
                <Button
                  variant="primary"
                  loading={busy}
                  onClick={() => onReceiveReplenishment(rep.id)}
                >
                  {t('receive')}
                </Button>
              )}
              <Button asChild>
                <Link href={`/staff/petty-cash/replenishments/${rep.id}`}>{t('view')}</Link>
              </Button>
              {data.callOffReplenishment && (
                <Button onClick={() => onCallOff({ replenishmentId: rep.id })}>
                  {t('callOff')}
                </Button>
              )}
            </span>
          </li>
        )}
      </ul>
    </Card>
  );
}

type CallOffTarget = { changeId: string } | { replenishmentId: string };

function CallOffDialog({
  floatId,
  target,
  onClose,
  onSent,
}: {
  floatId: string;
  target: CallOffTarget | null;
  onClose: () => void;
  onSent: () => void;
}) {
  const t = useTranslations('pettyCash.record');
  const c = useTranslations('pettyCash.common');
  const fail = useFail();
  const [reason, setReason] = useState('');
  const callOff = trpc.pettyCash.floats.callOff.useMutation({
    onSuccess: () => {
      toast({ title: t('sent'), tone: 'positive' });
      setReason('');
      onClose();
      onSent();
    },
    onError: fail,
  });
  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t('callOff')}
        description={t('callOffText')}
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              {c('cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={reason.trim().length < 5}
              loading={callOff.isPending}
              onClick={() => target && callOff.mutate({ floatId, ...target, reason })}
            >
              {t('send')}
            </Button>
          </>
        }
      >
        <Field label={c('reason')} required>
          <Input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </DialogContent>
    </Dialog>
  );
}

function ChangeDialog({
  kind,
  floatId,
  onClose,
  onSent,
}: {
  kind: 'topup' | 'limit' | null;
  floatId: string;
  onClose: () => void;
  onSent: () => void;
}) {
  const t = useTranslations('pettyCash.record');
  const c = useTranslations('pettyCash.common');
  const fail = useFail();
  const [amount, setAmount] = useState<bigint | null>(null);
  const [reason, setReason] = useState('');
  const done = {
    onSuccess: () => {
      toast({ title: t('sent'), tone: 'positive' });
      setAmount(null);
      setReason('');
      onClose();
      onSent();
    },
    onError: fail,
  };
  const topUp = trpc.pettyCash.floats.proposeTopUp.useMutation(done);
  const limit = trpc.pettyCash.floats.proposeLimit.useMutation(done);
  const topping = kind === 'topup';
  return (
    <Dialog open={kind !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={topping ? t('topUp') : t('changeLimit')}
        description={topping ? t('topUpText') : t('limitText')}
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              {c('cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={amount === null || reason.trim().length < 5}
              loading={topUp.isPending || limit.isPending}
              onClick={() =>
                topping
                  ? topUp.mutate({ floatId, amountPaise: String(amount), reason })
                  : limit.mutate({ floatId, limitPaise: String(amount), reason })
              }
            >
              {t('send')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={topping ? t('topUpAmount') : t('newLimit')} required>
            <MoneyInput value={amount} onValueChange={setAmount} />
          </Field>
          <Field label={c('reason')} required>
            <Input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}
