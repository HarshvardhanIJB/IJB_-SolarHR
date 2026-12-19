'use client';

import {
  Banner,
  Button,
  Combobox,
  Field,
  Input,
  MoneyInput,
  MonthPicker,
  Select,
  Sheet,
  SheetContent,
  Textarea,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { MAX_INSTALMENTS, addMonths, buildSchedule } from '@solarhr/module-loans/client';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useOrgToday } from '../org-today';
import { useLoanError } from './hooks';
import { PreviewTable } from './schedule-table';

/**
 * Ask for a loan or a salary advance: for yourself (`self`), or for someone in scope (`raise`, HR). The
 * schedule is worked out here as the form is filled, with the same function the server uses, so the
 * instalments shown add up to the principal exactly (the last one takes the remainder).
 */
export function AskSheet({
  open,
  onClose,
  mode,
}: {
  open: boolean;
  onClose: () => void;
  mode: 'self' | 'raise';
}) {
  const t = useTranslations('loans.ask');
  const tc = useTranslations('loans.common');
  const errorText = useLoanError();
  const utils = trpc.useUtils();
  const today = useOrgToday();
  const people = trpc.loans.people.useQuery(undefined, { enabled: mode === 'raise', retry: false });
  const [who, setWho] = useState<string | null>(null);
  const [kind, setKind] = useState<'loan' | 'advance'>('loan');
  const [principal, setPrincipal] = useState<bigint | null>(null);
  const [count, setCount] = useState('6');
  const [start, setStart] = useState(addMonths(`${today.slice(0, 7)}-01`, 1));
  const [purpose, setPurpose] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [attempted, setAttempted] = useState(false);

  // This month onwards, a year ahead: a first instalment cannot lie in a month already gone.
  const thisMonth = `${today.slice(0, 7)}-01`;
  const instalments = /^\d{1,3}$/.test(count) ? Number(count) : 0;
  const lines = useMemo(() => {
    if (!principal || principal <= 0n || instalments < 1 || instalments > MAX_INSTALMENTS)
      return null;
    try {
      return buildSchedule(principal, instalments, start);
    } catch {
      return null;
    }
  }, [principal, instalments, start]);

  const done = {
    onSuccess: (r: { serial: string }) => {
      toast({ title: t('asked', { serial: r.serial }), tone: 'positive' });
      // Both lists: HR reads `list`, the person's own screen reads `mine`.
      void utils.loans.invalidate();
      void utils.approvals.invalidate();
      setPrincipal(null);
      setPurpose('');
      setWho(null);
      onClose();
    },
    onError: (e: unknown) => setError(errorText(e)),
  };
  const request = trpc.loans.request.useMutation(done);
  const raise = trpc.loans.raise.useMutation(done);
  const pending = request.isPending || raise.isPending;

  const incomplete =
    !lines || purpose.trim().length < 5 || (mode === 'raise' && !who) || instalments < 1;
  const submit = () => {
    setError(null);
    setAttempted(true);
    if (incomplete || !principal) return;
    const loan = {
      kind,
      principal: principal.toString(),
      instalments,
      startMonth: start,
      purpose: purpose.trim(),
    };
    if (mode === 'raise') raise.mutate({ loan: { ...loan, personId: who! } });
    else request.mutate({ loan });
  };

  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        title={mode === 'raise' ? t('titleRaise') : t('title')}
        description={t('body')}
        footer={
          <>
            <Button onClick={onClose}>{tc('cancel')}</Button>
            <Button variant="primary" loading={pending} onClick={submit} data-testid="ask-submit">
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
          {mode === 'raise' && people.isError && <LoadError query={people} />}
          {mode === 'raise' && (
            <Field label={t('person')} required>
              <Combobox
                value={who}
                onValueChange={setWho}
                options={(people.data ?? []).map((p) => ({
                  value: p.personId,
                  label: p.fullName,
                  ...(p.employeeCode ? { hint: p.employeeCode } : {}),
                }))}
                placeholder={t('pickPerson')}
                searchPlaceholder={t('searchPerson')}
                aria-label={t('person')}
              />
            </Field>
          )}
          <Field label={t('kind')} required>
            <Select
              value={kind}
              onValueChange={(v) => setKind(v as 'loan' | 'advance')}
              options={[
                { value: 'loan', label: t('kindLoan') },
                { value: 'advance', label: t('kindAdvance') },
              ]}
              aria-label={t('kind')}
            />
          </Field>
          <Field label={t('principal')} hint={t('principalHint')} required>
            <MoneyInput
              value={principal}
              onValueChange={setPrincipal}
              aria-label={t('principal')}
              data-testid="ask-principal"
            />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field
              label={t('instalments')}
              hint={t('instalmentsHint', { max: MAX_INSTALMENTS })}
              required
            >
              <Input
                inputMode="numeric"
                value={count}
                onChange={(e) => setCount(e.target.value.replace(/\D/g, '').slice(0, 3))}
                aria-label={t('instalments')}
                data-testid="ask-count"
              />
            </Field>
            <Field label={t('start')} required>
              <MonthPicker
                value={start.slice(0, 7)}
                onValueChange={(m) => m && setStart(`${m}-01`)}
                min={thisMonth.slice(0, 7)}
                max={addMonths(thisMonth, 11).slice(0, 7)}
                clearable={false}
                aria-label={t('start')}
              />
            </Field>
          </div>
          <Field label={t('purpose')} hint={t('purposeHint')} required>
            <Textarea
              rows={3}
              value={purpose}
              maxLength={200}
              onChange={(e) => setPurpose(e.target.value)}
              aria-label={t('purpose')}
              data-testid="ask-purpose"
            />
          </Field>
          {lines && principal ? (
            <PreviewTable lines={lines} principal={principal} />
          ) : (
            <p className="text-callout text-text-2">{t('previewWaiting')}</p>
          )}
          {attempted && incomplete && <Banner tone="negative" title={t('incomplete')} />}
          {error && <Banner tone="negative" title={error} />}
        </form>
      </SheetContent>
    </Sheet>
  );
}
