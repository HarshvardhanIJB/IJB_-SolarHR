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
  formatDate,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { rupees, useCompError, useDefaultDate } from './hooks';

export const REVISION_REASONS = ['revision', 'promotion', 'correction'] as const;
type Reason = (typeof REVISION_REASONS)[number];
const NO_CORRECTION = 'none';

/**
 * Propose a pay revision. With `employmentId` the person is fixed (from the pay tab); without it the
 * person is chosen from those in scope. The server judges the date and the band as the form is
 * filled in (no amount comes back): a date in a closed tax year cannot be sent, a month already
 * paid is announced, and pay outside the band needs a stated exception.
 */
export function RevisionSheet({
  open,
  onClose,
  employmentId,
  personName,
}: {
  open: boolean;
  onClose: () => void;
  employmentId?: string | undefined;
  personName?: string | undefined;
}) {
  const t = useTranslations('compensation.revisions');
  const ts = useTranslations('compensation.revisions.sheet');
  const tc = useTranslations('compensation.common');
  const errorText = useCompError();
  const utils = trpc.useUtils();
  const people = trpc.compensation.revisions.employees.useQuery(undefined, { retry: false });
  const dates = trpc.compensation.revisions.dates.useQuery(undefined, { retry: false });
  const [who, setWho] = useState<string | null>(employmentId ?? null);
  const [amount, setAmount] = useState<bigint | null>(null);
  const [from, setFrom] = useDefaultDate();
  const [reason, setReason] = useState<Reason>('revision');
  const [note, setNote] = useState('');
  const [exceptionNote, setExceptionNote] = useState('');
  const [corrects, setCorrects] = useState<string>(NO_CORRECTION);
  const [error, setError] = useState<string | null>(null);
  const [attempted, setAttempted] = useState(false);
  const target = employmentId ?? who;
  // Not before this tax year began (a closed year is refused), nor before the person started.
  const bounds = [
    dates.data?.taxYearStart,
    people.data?.find((p) => p.employmentId === target)?.startDate,
  ].filter((d): d is string => Boolean(d));
  const earliest = bounds.sort().at(-1);

  const preview = trpc.compensation.revisions.preview.useQuery(
    {
      employmentId: target ?? '',
      annualPay: (amount ?? 0n).toString(),
      effectiveFrom: from ?? '',
    },
    { enabled: Boolean(target && amount && from), retry: false },
  );
  const earlier = trpc.compensation.revisions.list.useQuery(
    { employmentId: target ?? '' },
    { enabled: Boolean(target) && reason === 'correction', retry: false },
  );
  const verdict = preview.data;
  const outside = verdict?.bandState === 'below' || verdict?.bandState === 'above';
  const closed = verdict?.closedYear === true;
  const incomplete = !target || !amount || !from;

  const propose = trpc.compensation.revisions.propose.useMutation({
    onSuccess: () => {
      toast({ title: ts('proposed'), tone: 'positive' });
      void utils.compensation.invalidate();
      onClose();
    },
    onError: (e) => setError(errorText(e)),
  });
  const submit = () => {
    setError(null);
    setAttempted(true);
    if (!target || !amount || !from || closed) return;
    propose.mutate({
      employmentId: target,
      revision: {
        annualPay: amount.toString(),
        effectiveFrom: from,
        reason,
        note: note.trim() ? note : null,
        exceptionNote: outside ? exceptionNote : null,
        correctsRevisionId: reason === 'correction' && corrects !== NO_CORRECTION ? corrects : null,
      },
    });
  };
  const band = verdict?.band;
  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        title={personName ? ts('titleFor', { name: personName }) : ts('title')}
        description={ts('body')}
        footer={
          <>
            <Button onClick={onClose}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              loading={propose.isPending}
              disabled={closed}
              onClick={submit}
              data-testid="revision-submit"
            >
              {ts('propose')}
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
          {people.isError && <LoadError query={people} />}
          {dates.isError && <LoadError query={dates} />}
          {!employmentId && (
            <Field label={ts('fields.person')} required>
              <Combobox
                value={who}
                onValueChange={setWho}
                options={(people.data ?? []).map((p) => ({
                  value: p.employmentId,
                  label: p.name,
                  hint: `${p.gradeCode}${p.code ? ` · ${p.code}` : ''}`,
                }))}
                placeholder={ts('fields.pickPerson')}
                searchPlaceholder={ts('fields.searchPerson')}
                aria-label={ts('fields.person')}
              />
            </Field>
          )}
          <Field label={ts('fields.annualPay')} hint={ts('fields.annualPayHint')} required>
            <MoneyInput
              value={amount}
              onValueChange={setAmount}
              aria-label={ts('fields.annualPay')}
            />
          </Field>
          <Field label={ts('fields.effective')} required>
            <DatePicker
              value={from}
              onValueChange={setFrom}
              {...(earliest ? { min: earliest } : {})}
              clearable={false}
            />
          </Field>
          <Field label={ts('fields.reason')} required>
            <Select
              value={reason}
              onValueChange={(v) => setReason(v as Reason)}
              options={REVISION_REASONS.map((r) => ({ value: r, label: t(`reasons.${r}`) }))}
            />
          </Field>
          {reason === 'correction' && (
            <Field label={ts('fields.corrects')}>
              <Select
                value={corrects}
                onValueChange={setCorrects}
                options={[
                  { value: NO_CORRECTION, label: ts('fields.correctsNone') },
                  ...(earlier.data ?? [])
                    .filter((r) => r.status === 'active' || r.status === 'superseded')
                    .map((r) => ({
                      value: r.id,
                      label: `${formatDate(r.effectiveFrom)} · ${t(`reasons.${r.reason as Reason}` as never)}`,
                    })),
                ]}
              />
            </Field>
          )}
          {band && (
            <Banner
              tone="info"
              title={ts('bandHint', {
                min: rupees(band.minPaise),
                max: rupees(band.maxPaise),
              })}
            />
          )}
          {closed && (
            <Banner tone="negative" title={ts('notices.closedTitle')}>
              {ts('notices.closedBody', { date: verdict?.taxYearStart ?? '' })}
            </Banner>
          )}
          {!closed && verdict?.retroactive && (
            <Banner tone="info" title={ts('notices.retroTitle')}>
              {ts('notices.retroBody')}
            </Banner>
          )}
          {outside && (
            <>
              <Banner
                tone="warning"
                title={ts('notices.outsideTitle', {
                  side: verdict?.bandState ?? 'above',
                })}
              >
                {ts('notices.outsideBody')}
              </Banner>
              <Field label={ts('fields.exceptionNote')} hint={ts('fields.exceptionHint')} required>
                <Textarea
                  rows={2}
                  value={exceptionNote}
                  maxLength={300}
                  onChange={(e) => setExceptionNote(e.target.value)}
                />
              </Field>
            </>
          )}
          <Field label={ts('fields.note')} optionalLabel={tc('optional')}>
            <Textarea
              rows={2}
              value={note}
              maxLength={300}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
          {attempted && incomplete && <Banner tone="negative" title={ts('incomplete')} />}
          {error && <Banner tone="negative" title={error} />}
        </form>
      </SheetContent>
    </Sheet>
  );
}
