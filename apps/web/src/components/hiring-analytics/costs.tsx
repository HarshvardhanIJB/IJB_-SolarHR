'use client';

import {
  Button,
  Card,
  CardHeader,
  Combobox,
  DatePicker,
  Dialog,
  DialogContent,
  Field,
  Input,
  MoneyInput,
  Select,
  toast,
} from '@solarhr/ui';
import { COST_KINDS, type CostKind } from '@solarhr/module-recruitment/client';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useCan } from '../org/hooks';
import {
  FILTER_KEYS,
  useAnalyticsErrorText,
  useFormats,
  type AnalyticsInput,
  type CostEntry,
} from './hooks';

/** The cost entries of the requisitions in the filters, and recording or voiding one. */
export function RecordedCosts({ filter }: { filter: AnalyticsInput }) {
  const t = useTranslations('analytics.cost');
  const f = useFormats();
  const { can } = useCan();
  const manage = can('recruitment.cost.manage');
  // Costs are listed by requisition, whatever the period.
  const requisitionFilter = Object.fromEntries(FILTER_KEYS.map((key) => [key, filter[key]]));
  const list = trpc.hiringAnalytics.costs.list.useQuery(requisitionFilter, { retry: false });
  const [recording, setRecording] = useState(false);
  const [voiding, setVoiding] = useState<CostEntry | null>(null);
  return (
    <Card data-testid="recorded-costs">
      <CardHeader
        title={t('recorded')}
        subtitle={t('recordHint')}
        {...(manage
          ? { action: <Button onClick={() => setRecording(true)}>{t('record')}</Button> }
          : {})}
      />
      {list.isError && <LoadError query={list} />}
      {list.data?.length === 0 && <p className="text-callout text-text-2">{t('noEntries')}</p>}
      <ul className="divide-y divide-border">
        {(list.data ?? []).map((entry) => {
          const kind = t(`kinds.${entry.kind}` as never);
          const amount = f.money(entry.amountPaise);
          return (
            <li key={entry.id} className="flex items-start justify-between gap-3 py-3">
              <div className="min-w-0">
                <p className="text-body">
                  <span className="font-medium">{kind}</span>{' '}
                  <span className={entry.voided ? 'num line-through' : 'num'}>{amount}</span>
                </p>
                <p className="text-callout text-text-2">
                  {entry.requisitionNumber} · {entry.requisitionTitle} · {f.date(entry.incurredOn)}
                  {entry.note ? ` · ${entry.note}` : ''}
                </p>
                {entry.voided && (
                  <p className="text-callout text-text-2">
                    {t('voided', { reason: entry.voidReason ?? '' })}
                  </p>
                )}
              </div>
              {manage && !entry.voided && (
                <Button
                  size="sm"
                  aria-label={t('voidLabel', { kind, amount, number: entry.requisitionNumber })}
                  onClick={() => setVoiding(entry)}
                >
                  {t('void')}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {recording && <RecordCost onClose={() => setRecording(false)} />}
      {voiding && <VoidCost entry={voiding} onClose={() => setVoiding(null)} />}
    </Card>
  );
}

function useCostChanged(onClose: () => void, message: string) {
  const utils = trpc.useUtils();
  const errorText = useAnalyticsErrorText();
  return {
    onSuccess: async () => {
      await utils.hiringAnalytics.invalidate();
      toast({ title: message, tone: 'positive' });
      onClose();
    },
    onError: (error: unknown) => toast({ title: errorText(error), tone: 'negative' }),
  };
}

function RecordCost({ onClose }: { onClose: () => void }) {
  const t = useTranslations('analytics.cost');
  const options = trpc.hiringAnalytics.options.useQuery(undefined, { retry: false });
  const record = trpc.hiringAnalytics.costs.record.useMutation(useCostChanged(onClose, t('saved')));
  const [requisitionId, setRequisitionId] = useState<string | null>(null);
  const [kind, setKind] = useState<CostKind>('job_board');
  const [amount, setAmount] = useState<bigint | null>(null);
  const [incurredOn, setIncurredOn] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const ready = requisitionId && amount !== null && amount > 0n && incurredOn;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t('record')}
        description={t('recordHint')}
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              loading={record.isPending}
              disabled={!ready}
              onClick={() => {
                if (!requisitionId || amount === null || !incurredOn) return;
                record.mutate({
                  requisitionId,
                  kind,
                  amountPaise: amount.toString(),
                  incurredOn,
                  ...(note.trim() ? { note: note.trim() } : {}),
                });
              }}
            >
              {t('save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <Field label={t('requisition')} required>
            <Combobox
              aria-label={t('requisition')}
              placeholder={t('pickRequisition')}
              value={requisitionId}
              onValueChange={setRequisitionId}
              options={(options.data?.requisitions ?? []).map((r) => ({
                value: r.id,
                label: r.name,
              }))}
            />
          </Field>
          <Field label={t('kind')} required>
            <Select
              aria-label={t('kind')}
              value={kind}
              onValueChange={(v) => setKind(v as CostKind)}
              options={COST_KINDS.map((k) => ({ value: k, label: t(`kinds.${k}`) }))}
            />
          </Field>
          <Field label={t('amount')} required>
            <MoneyInput value={amount} onValueChange={setAmount} />
          </Field>
          <Field label={t('incurredOn')} required>
            <DatePicker
              aria-label={t('incurredOn')}
              value={incurredOn}
              onValueChange={setIncurredOn}
            />
          </Field>
          <Field label={t('note')}>
            <Input value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function VoidCost({ entry, onClose }: { entry: CostEntry; onClose: () => void }) {
  const t = useTranslations('analytics.cost');
  const voidCost = trpc.hiringAnalytics.costs.void.useMutation(
    useCostChanged(onClose, t('voidedDone')),
  );
  const [reason, setReason] = useState('');
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t('voidTitle')}
        description={t('voidBody')}
        size="sm"
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="destructive"
              loading={voidCost.isPending}
              disabled={reason.trim().length < 3}
              onClick={() => voidCost.mutate({ id: entry.id, reason: reason.trim() })}
            >
              {t('void')}
            </Button>
          </>
        }
      >
        <Field label={t('reason')} required>
          <Input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </DialogContent>
    </Dialog>
  );
}
