'use client';

import { Button, DatePicker, Field, Input, MoneyInput, Select } from '@solarhr/ui';
import { PAYMENT_MODES } from '@solarhr/module-travel/client';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useMoney } from './hooks';

export interface PaymentDraft {
  amountPaise: string;
  paidOn: string;
  mode: (typeof PAYMENT_MODES)[number];
  reference: string;
}

/**
 * Money moving on a trip, as recorded by finance: how much (never more than `maxPaise`), when, how and
 * under which reference. Used for the advance, the balance paid to the traveller and a repayment.
 */
export function PaymentForm({
  today,
  earliest,
  maxPaise,
  submitLabel,
  busy,
  testId,
  onSubmit,
}: {
  today: string;
  /** The first day this money can have moved (an advance: the day the trip was asked for). */
  earliest?: string | undefined;
  maxPaise: bigint;
  submitLabel: string;
  busy: boolean;
  testId: string;
  onSubmit: (draft: PaymentDraft) => void;
}) {
  const t = useTranslations('travel.payment');
  const mode = useTranslations('travel.payMode');
  const money = useMoney();
  const [amount, setAmount] = useState<bigint | null>(maxPaise);
  const [paidOn, setPaidOn] = useState(today);
  const [how, setHow] = useState<(typeof PAYMENT_MODES)[number]>('bank_transfer');
  const [reference, setReference] = useState('');
  const tooMuch = amount !== null && amount > maxPaise;
  const ready = amount !== null && amount > 0n && !tooMuch && reference.trim().length >= 3;
  return (
    <form
      className="grid gap-4 sm:grid-cols-2"
      data-testid={testId}
      onSubmit={(event) => {
        event.preventDefault();
        if (ready && amount !== null)
          onSubmit({
            amountPaise: amount.toString(),
            paidOn,
            mode: how,
            reference: reference.trim(),
          });
      }}
    >
      <Field
        label={t('amount')}
        required
        hint={t('upTo', { amount: money(maxPaise) })}
        error={tooMuch ? t('tooMuch', { amount: money(maxPaise) }) : undefined}
      >
        <MoneyInput
          aria-label={t('amount')}
          value={amount}
          invalid={tooMuch}
          onValueChange={setAmount}
        />
      </Field>
      <Field label={t('paidOn')} required>
        <DatePicker
          value={paidOn}
          {...(earliest ? { min: earliest } : {})}
          max={today}
          today={today}
          clearable={false}
          onValueChange={(d) => d && setPaidOn(d)}
        />
      </Field>
      <Field label={t('mode')} required>
        <Select
          aria-label={t('mode')}
          options={PAYMENT_MODES.map((m) => ({ value: m, label: mode(m as never) }))}
          value={how}
          onValueChange={(v) => setHow(v as (typeof PAYMENT_MODES)[number])}
        />
      </Field>
      <Field label={t('reference')} required hint={t('referenceHint')}>
        <Input
          value={reference}
          maxLength={60}
          onChange={(e) => setReference(e.target.value)}
          data-testid="payment-reference"
        />
      </Field>
      <div className="sm:col-span-2">
        <Button type="submit" variant="primary" disabled={!ready} loading={busy}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
