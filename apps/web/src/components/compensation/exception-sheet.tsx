'use client';

import {
  Banner,
  Button,
  Combobox,
  DatePicker,
  Field,
  MoneyInput,
  Select,
  Sheet,
  SheetContent,
  Textarea,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { ALLOWANCE_KEYS, PER_DAY_ALLOWANCES } from '@solarhr/module-compensation/client';
import { trpc } from '../../trpc/client';
import { useCompError, useDefaultDate } from './hooks';

/**
 * Request an allowance above the grade's entitlement. With `employmentId` the person is fixed
 * (from the pay tab); without it the person is chosen from those in scope.
 */
export function ExceptionSheet({
  open,
  onClose,
  employmentId,
}: {
  open: boolean;
  onClose: () => void;
  employmentId?: string | undefined;
}) {
  const t = useTranslations('compensation.exceptions');
  const tc = useTranslations('compensation.common');
  const errorText = useCompError();
  const utils = trpc.useUtils();
  const people = trpc.compensation.pay.employees.useQuery(undefined, {
    enabled: !employmentId,
    retry: false,
  });
  const [who, setWho] = useState<string | null>(employmentId ?? null);
  const [key, setKey] = useState<string>('conveyance');
  const [amount, setAmount] = useState<bigint | null>(null);
  const [reason, setReason] = useState('');
  const [from, setFrom] = useDefaultDate();
  const [to, setTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempted, setAttempted] = useState(false);
  const target = employmentId ?? who;
  const incomplete = !target || !amount || !from || !to;
  const request = trpc.compensation.exceptions.request.useMutation({
    onSuccess: () => {
      toast({ title: t('requested'), tone: 'positive' });
      void utils.compensation.exceptions.invalidate();
      onClose();
    },
    onError: (e) => setError(errorText(e)),
  });
  const submit = () => {
    setError(null);
    setAttempted(true);
    if (!target || !amount || !from || !to) return;
    request.mutate({
      employmentId: target,
      exception: {
        allowanceKey: key as (typeof ALLOWANCE_KEYS)[number],
        amount: amount.toString(),
        reason,
        fromDate: from,
        toDate: to,
      },
    });
  };
  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        title={t('requestTitle')}
        description={t('requestBody')}
        footer={
          <>
            <Button onClick={onClose}>{tc('cancel')}</Button>
            <Button variant="primary" loading={request.isPending} onClick={submit}>
              {t('request')}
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
          {!employmentId && (
            <Field label={t('fields.person')} required>
              <Combobox
                value={who}
                onValueChange={setWho}
                options={(people.data ?? []).map((p) => ({
                  value: p.employmentId,
                  label: p.name,
                  hint: `${p.gradeCode}${p.code ? ` · ${p.code}` : ''}`,
                }))}
                placeholder={t('fields.pickPerson')}
                searchPlaceholder={t('fields.searchPerson')}
                aria-label={t('fields.person')}
              />
            </Field>
          )}
          <Field label={t('fields.allowance')} required>
            <Select
              value={key}
              onValueChange={setKey}
              options={ALLOWANCE_KEYS.map((k) => ({ value: k, label: t(`allowances.${k}`) }))}
            />
          </Field>
          <Field
            label={
              PER_DAY_ALLOWANCES.includes(key as never)
                ? t('fields.amountDay')
                : t('fields.amountMonth')
            }
            hint={t('fields.amountHint')}
            required
          >
            <MoneyInput
              value={amount}
              onValueChange={setAmount}
              aria-label={t('fields.amountMonth')}
            />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('fields.from')} required>
              <DatePicker value={from} onValueChange={setFrom} />
            </Field>
            <Field label={t('fields.to')} required>
              <DatePicker value={to} onValueChange={setTo} {...(from ? { min: from } : {})} />
            </Field>
          </div>
          <Field label={t('fields.reason')} required hint={t('fields.reasonHint')}>
            <Textarea
              rows={3}
              value={reason}
              maxLength={300}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
          {attempted && incomplete && <Banner tone="negative" title={t('incomplete')} />}
          {error && <Banner tone="negative" title={error} />}
        </form>
      </SheetContent>
    </Sheet>
  );
}
