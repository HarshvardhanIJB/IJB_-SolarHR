'use client';

import {
  Banner,
  Button,
  DatePicker,
  Field,
  Input,
  Select,
  Sheet,
  SheetContent,
  Textarea,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { MAX_PAUSE_MONTHS, type ChangeKind } from '@solarhr/module-loans/client';
import { trpc } from '../../trpc/client';
import { useOrgToday } from '../org-today';
import { useLoanError } from './hooks';

/** Record that an approved loan was paid out: the reference of the transfer and the day. */
export function PayoutSheet({
  loanId,
  open,
  onClose,
}: {
  loanId: string;
  open: boolean;
  onClose: () => void;
}) {
  const t = useTranslations('loans.payout');
  const tc = useTranslations('loans.common');
  const errorText = useLoanError();
  const utils = trpc.useUtils();
  const today = useOrgToday();
  const [reference, setReference] = useState('');
  const [paidOn, setPaidOn] = useState<string | null>(today);
  const [error, setError] = useState<string | null>(null);
  const disburse = trpc.loans.disburse.useMutation({
    onSuccess: () => {
      toast({ title: t('done'), tone: 'positive' });
      void utils.loans.get.invalidate({ loanId });
      void utils.loans.list.invalidate();
      onClose();
    },
    onError: (e) => setError(errorText(e)),
  });
  const submit = () => {
    setError(null);
    if (reference.trim().length < 3 || !paidOn) {
      setError(t('incomplete'));
      return;
    }
    disburse.mutate({ loanId, reference: reference.trim(), paidOn });
  };
  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        title={t('title')}
        description={t('body')}
        footer={
          <>
            <Button onClick={onClose}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              loading={disburse.isPending}
              onClick={submit}
              data-testid="payout-submit"
            >
              {t('submit')}
            </Button>
          </>
        }
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <Field label={t('reference')} hint={t('referenceHint')} required>
            <Input
              value={reference}
              maxLength={120}
              onChange={(e) => setReference(e.target.value)}
              aria-label={t('reference')}
              data-testid="payout-reference"
            />
          </Field>
          <Field label={t('paidOn')} required>
            <DatePicker value={paidOn} onValueChange={setPaidOn} max={today} />
          </Field>
          {error && <Banner tone="negative" title={error} />}
        </form>
      </SheetContent>
    </Sheet>
  );
}

/** Ask to pause the schedule, close the loan early or write the balance off: each needs a second person. */
export function ChangeSheet({
  loanId,
  open,
  onClose,
}: {
  loanId: string;
  open: boolean;
  onClose: () => void;
}) {
  const t = useTranslations('loans.change');
  const tc = useTranslations('loans.common');
  const errorText = useLoanError();
  const utils = trpc.useUtils();
  const [kind, setKind] = useState<ChangeKind>('pause');
  const [months, setMonths] = useState('1');
  const [reason, setReason] = useState('');
  const [reference, setReference] = useState('');
  const [error, setError] = useState<string | null>(null);
  const request = trpc.loans.requestChange.useMutation({
    onSuccess: () => {
      toast({ title: t('done'), tone: 'positive' });
      setReason('');
      setReference('');
      void utils.loans.get.invalidate({ loanId });
      void utils.approvals.invalidate();
      onClose();
    },
    onError: (e) => setError(errorText(e)),
  });
  const submit = () => {
    setError(null);
    const n = Number(months);
    if (
      reason.trim().length < 5 ||
      (kind === 'pause' && !(Number.isInteger(n) && n >= 1 && n <= MAX_PAUSE_MONTHS)) ||
      (kind === 'early_closure' && reference.trim().length < 3)
    ) {
      setError(t('incomplete'));
      return;
    }
    request.mutate({
      loanId,
      change: {
        kind,
        reason: reason.trim(),
        ...(kind === 'pause' ? { months: n } : {}),
        ...(kind === 'early_closure' ? { reference: reference.trim() } : {}),
      },
    });
  };
  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        title={t('title')}
        description={t('body')}
        footer={
          <>
            <Button onClick={onClose}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              loading={request.isPending}
              onClick={submit}
              data-testid="change-submit"
            >
              {t('submit')}
            </Button>
          </>
        }
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <Field label={t('kind')} required>
            <Select
              value={kind}
              onValueChange={(v) => setKind(v as ChangeKind)}
              options={[
                { value: 'pause', label: t('kinds.pause') },
                { value: 'early_closure', label: t('kinds.early_closure') },
                { value: 'write_off', label: t('kinds.write_off') },
              ]}
              aria-label={t('kind')}
            />
          </Field>
          <p className="text-callout text-text-2">{t(`explain.${kind}` as never)}</p>
          {kind === 'pause' && (
            <Field label={t('months')} hint={t('monthsHint', { max: MAX_PAUSE_MONTHS })} required>
              <Input
                inputMode="numeric"
                value={months}
                onChange={(e) => setMonths(e.target.value.replace(/\D/g, '').slice(0, 2))}
                aria-label={t('months')}
              />
            </Field>
          )}
          {kind === 'early_closure' && (
            <Field label={t('reference')} hint={t('referenceHint')} required>
              <Input
                value={reference}
                maxLength={120}
                onChange={(e) => setReference(e.target.value)}
                aria-label={t('reference')}
              />
            </Field>
          )}
          <Field label={t('reason')} required>
            <Textarea
              rows={3}
              value={reason}
              maxLength={300}
              onChange={(e) => setReason(e.target.value)}
              aria-label={t('reason')}
              data-testid="change-reason"
            />
          </Field>
          {error && <Banner tone="negative" title={error} />}
        </form>
      </SheetContent>
    </Sheet>
  );
}
