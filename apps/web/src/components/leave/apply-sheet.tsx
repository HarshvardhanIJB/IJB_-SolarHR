'use client';

import {
  Badge,
  Banner,
  Button,
  DatePicker,
  Field,
  SegmentedControl,
  Select,
  Sheet,
  SheetContent,
  SkeletonText,
  Textarea,
  toast,
} from '@solarhr/ui';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { NO_RULE_VALUES, Refusals, RuleFields, ruleInput } from './rule-fields';
import {
  formatDay,
  formatDayRow,
  useErrorText,
  useFocusReturn,
  toDays,
  type BalanceView,
} from './hooks';

type Portion = 'full' | 'first_half' | 'second_half';

export interface ApplyPreset {
  leaveTypeId?: string;
  date?: string;
}

/**
 * The apply form (LVE-04), phone first: type, dates, which part of the first and last day, and a live
 * count of what the request would use: weekly offs and holidays are shown as skipped, the balance
 * and the policy's refusals appear before anything is sent. Optional holidays are picked from the
 * calendar instead of typing a date.
 */
export function ApplySheet({
  types,
  today,
  preset,
  onClose,
}: {
  types: BalanceView[];
  today: string;
  preset?: ApplyPreset;
  onClose: () => void;
}) {
  const t = useTranslations('leave.apply');
  const tp = useTranslations('leave.portions');
  const tc = useTranslations('leave.categories');
  const locale = useLocale();
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const returnFocus = useFocusReturn();
  const eligible = useMemo(() => types.filter((x) => x.eligible), [types]);
  const [typeId, setTypeId] = useState(preset?.leaveTypeId ?? eligible[0]?.leaveTypeId ?? '');
  const [from, setFrom] = useState(preset?.date ?? '');
  const [to, setTo] = useState(preset?.date ?? '');
  const [start, setStart] = useState<Portion>('full');
  const [end, setEnd] = useState<Portion>('full');
  const [reason, setReason] = useState('');
  const [failure, setFailure] = useState<string | null>(null);
  const [extra, setExtra] = useState(NO_RULE_VALUES);
  const type = eligible.find((x) => x.leaveTypeId === typeId);
  const optional = type?.category === 'optional_holiday';
  const halves = type?.halfDaysAllowed ?? false;
  const single = from !== '' && from === to;
  const holidays = trpc.leave.me.holidays.useQuery(
    { year: Number((from || today).slice(0, 4)) },
    { enabled: optional, retry: false },
  );
  const optionalDays = (holidays.data ?? []).filter((h) => h.kind === 'optional');

  // Portions that cannot apply fall back to a whole day.
  useEffect(() => {
    if (!halves) {
      setStart('full');
      setEnd('full');
    } else if (from && to && from !== to) {
      if (start === 'first_half') setStart('full');
      if (end === 'second_half') setEnd('full');
    } else if (from && to && from === to && start !== end) {
      setEnd(start);
    }
  }, [halves, from, to, start, end]);

  const ready =
    typeId !== '' &&
    /^\d{4}-\d{2}-\d{2}$/.test(from) &&
    /^\d{4}-\d{2}-\d{2}$/.test(to) &&
    to >= from;
  const input = {
    leaveTypeId: typeId,
    fromDate: from,
    toDate: to,
    startPortion: start,
    endPortion: single ? start : end,
    ...ruleInput(extra),
  };
  const preview = trpc.leave.me.preview.useQuery(input, {
    enabled: ready,
    retry: false,
    staleTime: 0,
  });
  const submit = trpc.leave.me.submit.useMutation();
  const close = () => {
    onClose();
    returnFocus();
  };

  const portionOptions = (allowed: Portion[]) =>
    allowed.map((value) => ({ value, label: tp(value) }));

  const send = async () => {
    setFailure(null);
    try {
      await submit.mutateAsync({ ...input, reason });
      await Promise.all([utils.leave.invalidate(), utils.approvals.invalidate()]);
      toast({ tone: 'positive', title: t('sent') });
      close();
    } catch (error) {
      setFailure(errorText(error));
    }
  };

  const data = preview.data;
  const problems = data?.problems ?? [];
  const canSend = ready && data?.ok === true && reason.trim().length >= 3;

  return (
    <Sheet open onOpenChange={(open) => !open && close()}>
      <SheetContent
        title={t('title')}
        description={t('subtitle')}
        width="lg"
        footer={
          <div className="flex w-full justify-end gap-2">
            <Button onClick={close}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={!canSend}
              loading={submit.isPending}
              onClick={send}
              data-testid="send-leave"
            >
              {t('send')}
            </Button>
          </div>
        }
      >
        <form
          className="flex flex-col gap-5"
          aria-label={t('title')}
          onSubmit={(event) => {
            event.preventDefault();
            if (canSend) void send();
          }}
        >
          {failure && <Banner tone="negative" title={failure} />}
          <Field label={t('type')}>
            <Select
              aria-label={t('type')}
              value={typeId}
              onValueChange={(v) => {
                setTypeId(v);
                setFrom('');
                setTo('');
              }}
              options={eligible.map((x) => ({
                value: x.leaveTypeId,
                label: x.tracked
                  ? t('typeWithBalance', { name: x.name, days: toDays(x.availableMilli) })
                  : x.name,
              }))}
            />
          </Field>
          {type && (
            <p className="-mt-3 text-callout text-text-2">
              {tc(`${type.category as 'earned'}Hint`)}
            </p>
          )}

          {optional ? (
            <Field label={t('optionalDay')} hint={t('optionalHint')}>
              <Select
                aria-label={t('optionalDay')}
                value={from}
                onValueChange={(v) => {
                  setFrom(v);
                  setTo(v);
                }}
                placeholder={t('pickOptional')}
                options={optionalDays.map((h) => ({
                  value: h.date,
                  label: `${formatDay(h.date, locale, 'full')} · ${h.label}`,
                }))}
              />
            </Field>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              <Field label={t('from')}>
                <DatePicker
                  value={from || null}
                  onValueChange={(d) => {
                    const next = d ?? '';
                    setFrom(next);
                    if (to === '' || to < next) setTo(next);
                  }}
                  today={today}
                />
              </Field>
              <Field label={t('to')}>
                <DatePicker
                  value={to || null}
                  onValueChange={(d) => setTo(d ?? '')}
                  {...(from ? { min: from } : {})}
                  today={today}
                />
              </Field>
            </div>
          )}

          {halves && ready && (
            <div className="flex flex-col gap-3">
              {single ? (
                <Field label={t('dayPart')}>
                  <SegmentedControl
                    aria-label={t('dayPart')}
                    fullWidth
                    value={start}
                    onValueChange={(v) => {
                      setStart(v);
                      setEnd(v);
                    }}
                    options={portionOptions(['full', 'first_half', 'second_half'])}
                  />
                </Field>
              ) : (
                <>
                  <Field label={t('startPart')}>
                    <SegmentedControl
                      aria-label={t('startPart')}
                      fullWidth
                      value={start}
                      onValueChange={setStart}
                      options={portionOptions(['full', 'second_half'])}
                    />
                  </Field>
                  <Field label={t('endPart')}>
                    <SegmentedControl
                      aria-label={t('endPart')}
                      fullWidth
                      value={end}
                      onValueChange={setEnd}
                      options={portionOptions(['full', 'first_half'])}
                    />
                  </Field>
                </>
              )}
            </div>
          )}

          {ready && (
            <section
              aria-labelledby="leave-count"
              aria-live="polite"
              className="rounded-card border border-border bg-surface-2 p-4"
            >
              <h3 id="leave-count" className="mb-3 text-headline">
                {t('countTitle')}
              </h3>
              {preview.isLoading && <SkeletonText lines={3} />}
              {data && data.days.length > 0 && (
                <ol className="flex flex-col divide-y divide-border" data-testid="leave-days">
                  {data.days.map((day) => (
                    <li
                      key={day.date}
                      className="flex items-center justify-between gap-3 py-2 text-callout"
                    >
                      <span className="num">{formatDayRow(day.date, locale)}</span>
                      {day.sandwiched ? (
                        <Badge tone="warning" icon={false}>
                          {t('sandwiched')}
                        </Badge>
                      ) : day.skipped ? (
                        <Badge tone="neutral" icon={false}>
                          {day.skipped === 'holiday'
                            ? t('skippedHoliday', { name: day.label ?? '' })
                            : t('skippedWeeklyOff')}
                        </Badge>
                      ) : (
                        <span className="text-text-2">
                          {t('counted', { days: toDays(day.milliDays) })}
                        </span>
                      )}
                    </li>
                  ))}
                </ol>
              )}
              {data && (
                <p className="mt-3 text-body font-medium" data-testid="leave-total">
                  {t('total', { days: toDays(data.totalMilli) })}
                </p>
              )}
              {data && data.availableMilli !== null && type?.tracked && (
                <p className="mt-1 text-callout text-text-2">
                  {t('balanceAfter', {
                    days: toDays(data.availableMilli - (data.pendingMilli ?? 0) - data.totalMilli),
                  })}
                </p>
              )}
              {data?.documentRequired && (
                <div className="mt-2 text-callout text-text-2" data-testid="leave-certificates">
                  <p>
                    {(data.asks.medicalWithinDays ?? 0) > 0
                      ? t('documentWithin', { days: data.asks.medicalWithinDays ?? 0 })
                      : t('documentNeeded')}
                  </p>
                  {data.asks.fitnessWithinDays !== null && (
                    <p>{t('fitnessLater', { days: data.asks.fitnessWithinDays })}</p>
                  )}
                </div>
              )}
              {data?.days.some((d) => d.sandwiched) && (
                <p className="mt-2 text-callout text-text-2">{t('sandwichWhy')}</p>
              )}
              <Refusals problems={problems} />
              {preview.isError && <LoadError query={preview} title={errorText(preview.error)} />}
            </section>
          )}

          {data && <RuleFields asks={data.asks} values={extra} today={today} onChange={setExtra} />}

          <Field label={t('reason')} required hint={t('reasonHint')}>
            <Textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
              maxLength={500}
            />
          </Field>
        </form>
      </SheetContent>
    </Sheet>
  );
}
